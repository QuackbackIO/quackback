import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { realEmail } from '@/lib/shared/anonymous-email'
import { withApiKeyAuth, assertApiPermissions, assertApiScope } from '@/lib/server/domains/api/auth'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { scopeForPermission } from '@/lib/shared/api-key-scopes'
import {
  successResponse,
  noContentResponse,
  badRequestResponse,
  handleDomainError,
} from '@/lib/server/domains/api/responses'
import {
  parseTypeId,
  parseOptionalTypeId,
  parseTypeIdArray,
} from '@/lib/server/domains/api/validation'
import { contentJsonToMarkdown } from '@/lib/server/markdown-tiptap'
import type { PostId, PostStatusId, PostTagId, PrincipalId } from '@quackback/ids'
import type { MergedPostSummary } from '@/lib/server/domains/posts/post.types'
import { readJsonBody } from '@/lib/server/domains/api/request'
import { apiCommentAuthor } from '@/lib/server/domains/api/comment-author'
import { ownerAttachmentsForApi } from '@/lib/server/domains/files/files.links'
import { writeAttachmentsSchema } from '../-write-validation'

// Input validation schema
const updatePostSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  content: z.string().max(10000).optional(),
  statusId: z.string().optional(),
  tagIds: z.array(z.string()).optional(),
  ownerPrincipalId: z.string().nullable().optional(),
  comment: z.string().trim().min(1).max(5000).optional(),
  notifySubscribers: z.boolean().optional(),
  attachments: writeAttachmentsSchema.optional(),
})

/** Every granular permission a posts PATCH body implies; the caller must hold all of them. */
function permissionsForPostPatch(body: z.infer<typeof updatePostSchema>): PermissionKey[] {
  const perms: PermissionKey[] = []
  // A post's files are part of what it says: the content-edit gate.
  if (body.title !== undefined || body.content !== undefined || body.attachments !== undefined)
    perms.push(PERMISSIONS.POST_EDIT)
  if (body.statusId !== undefined) perms.push(PERMISSIONS.POST_SET_STATUS)
  if (body.tagIds !== undefined) perms.push(PERMISSIONS.POST_SET_TAGS)
  if (body.ownerPrincipalId !== undefined) perms.push(PERMISSIONS.POST_SET_OWNER)
  return perms
}

export const Route = createFileRoute('/api/v1/posts/$postId')({
  server: {
    handlers: {
      /**
       * GET /api/v1/posts/:postId
       * Get a single post by ID
       */
      GET: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.POST_VIEW_PRIVATE })

          const postId = parseTypeId<PostId>(params.postId, 'post', 'post ID')

          const { getPostWithDetails } = await import('@/lib/server/domains/posts/post.query')
          const { getMergedPosts } = await import('@/lib/server/domains/posts/post.merge')

          const [post, mergedPosts] = await Promise.all([
            getPostWithDetails(postId),
            getMergedPosts(postId),
          ])

          return successResponse({
            id: post.id,
            title: post.title,
            content: contentJsonToMarkdown(post.contentJson, post.content),
            contentJson: post.contentJson,
            voteCount: post.voteCount,
            commentCount: post.commentCount,
            boardId: post.boardId,
            boardSlug: post.board?.slug,
            boardName: post.board?.name,
            statusId: post.statusId,
            authorName: post.authorName ?? null,
            authorEmail: realEmail(post.authorEmail),
            ownerPrincipalId: post.ownerPrincipalId,
            tags: post.tags?.map((t) => ({ id: t.id, name: t.name, color: t.color })) ?? [],
            pinnedComment: post.pinnedComment
              ? {
                  id: post.pinnedComment.id,
                  content: contentJsonToMarkdown(
                    post.pinnedComment.contentJson,
                    post.pinnedComment.content
                  ),
                  contentJson: post.pinnedComment.contentJson ?? null,
                  authorName: post.pinnedComment.authorName,
                  createdAt: post.pinnedComment.createdAt.toISOString(),
                }
              : null,
            summaryJson: post.summaryJson ?? null,
            summaryUpdatedAt: post.summaryUpdatedAt?.toISOString() ?? null,
            canonicalPostId: post.canonicalPostId ?? null,
            mergedAt: post.mergedAt?.toISOString() ?? null,
            isCommentsLocked: post.isCommentsLocked,
            attachments: ownerAttachmentsForApi({ postId: post.id }, post.attachments),
            eta: post.eta ? new Date(post.eta).toISOString() : null,
            mergedPosts: mergedPosts.map((mp: MergedPostSummary) => ({
              id: mp.id,
              title: mp.title,
              voteCount: mp.voteCount,
              authorName: mp.authorName,
              createdAt: mp.createdAt.toISOString(),
              mergedAt: mp.mergedAt.toISOString(),
            })),
            createdAt: post.createdAt.toISOString(),
            updatedAt: post.updatedAt.toISOString(),
            deletedAt: post.deletedAt?.toISOString() ?? null,
          })
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * PATCH /api/v1/posts/:postId
       * Update a post
       */
      PATCH: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)

          const postId = parseTypeId<PostId>(params.postId, 'post', 'post ID')

          const body = await readJsonBody(request)
          const parsed = updatePostSchema.safeParse(body)

          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }

          // The PATCH body can touch several permission-scoped fields; require the
          // granular permission for each field actually present. The answer carries
          // the post, so the caller must also be able to read it, whatever the body.
          const fieldPermissions = permissionsForPostPatch(parsed.data)
          assertApiPermissions(auth, [...fieldPermissions, PERMISSIONS.POST_VIEW_PRIVATE])
          if (fieldPermissions.length === 0) {
            assertApiScope(auth, scopeForPermission(PERMISSIONS.POST_EDIT))
            return badRequestResponse('The request body has no field to update')
          }

          if (parsed.data.comment !== undefined && parsed.data.statusId === undefined) {
            return badRequestResponse('A comment is posted with a status change: send statusId')
          }

          const statusId = parseOptionalTypeId<PostStatusId>(
            parsed.data.statusId,
            'post_status',
            'status ID'
          )
          const tagIds =
            parsed.data.tagIds !== undefined
              ? parseTypeIdArray<PostTagId>(parsed.data.tagIds, 'post_tag', 'tag IDs')
              : undefined
          // null clears the owner; a field left out leaves the owner alone.
          const ownerPrincipalId =
            parsed.data.ownerPrincipalId === null
              ? null
              : parseOptionalTypeId<PrincipalId>(
                  parsed.data.ownerPrincipalId,
                  'principal',
                  'owner principal ID'
                )

          const postService = await import('@/lib/server/domains/posts/post.service')
          const { updatePost, assertPostUpdateValid } = postService
          const actor = { principalId: auth.principalId, displayName: auth.apiKey.name }
          const update = {
            title: parsed.data.title,
            content: parsed.data.content,
            statusId,
            tagIds,
            ownerPrincipalId,
          }

          // A status change with a comment posts the comment as the caller and
          // moves the status with it (one email to followers, carrying both).
          // Every field is checked first, and the other fields are written
          // first, files among them: a file can still fail to attach after
          // the check, and nothing must have been posted or emailed by then.
          const comment = parsed.data.comment
          const attachments = parsed.data.attachments
          // Files count as a field to check: a file that cannot be attached
          // refuses the request before the comment is posted and emailed.
          // The key takes files, whoever the post is written for. A team key may
          // use any staged file, as a teammate's reply may.
          const sender = { principalId: auth.principalId, canAttachAnyFile: true }
          if ((statusId && comment) || attachments || update.content !== undefined) {
            await assertPostUpdateValid(postId, update, sender)
          }
          // The status comment's body too, as the comment will check it: a file
          // it can't keep refuses the request before the other fields are written.
          if (statusId && comment) {
            const { checkInlineFiles } = await import('@/lib/server/domains/files/files.inline')
            const { markdownToTiptapJson } = await import('@/lib/server/markdown-tiptap')
            await checkInlineFiles(markdownToTiptapJson(comment), {
              contentType: 'comment',
              sender: { principalId: auth.principalId, canAttachAnyFile: false },
            })
          }
          const preparedAttachments = attachments
            ? await postService.preparePostAttachments(postId, attachments, sender)
            : undefined
          const commented = statusId && comment ? { statusId, comment } : null
          const otherFields =
            parsed.data.title !== undefined ||
            parsed.data.content !== undefined ||
            tagIds !== undefined ||
            parsed.data.ownerPrincipalId !== undefined ||
            preparedAttachments !== undefined
          const writeFields = () =>
            updatePost(postId, { ...update, statusId: commented ? undefined : statusId }, actor, {
              notifySubscribers: parsed.data.notifySubscribers,
              attachmentSender: sender,
              preparedAttachments,
            }).catch(async (err) => {
              // The copies made above belong to nothing if this write failed.
              await preparedAttachments?.discard()
              throw err
            })
          if (commented && otherFields) await writeFields()
          const result = commented
            ? await (
                await import('@/lib/server/domains/posts/post.status')
              ).changeStatus(postId, commented.statusId, actor, {
                notifySubscribers: parsed.data.notifySubscribers,
                comment: { content: commented.comment, ...(await apiCommentAuthor(auth)) },
              })
            : await writeFields()

          return successResponse({
            id: result.id,
            title: result.title,
            content: contentJsonToMarkdown(result.contentJson, result.content),
            contentJson: result.contentJson,
            voteCount: result.voteCount,
            boardId: result.boardId,
            statusId: result.statusId,
            ownerPrincipalId: result.ownerPrincipalId,
            attachments: ownerAttachmentsForApi({ postId: result.id }, result.attachments),
            createdAt: result.createdAt.toISOString(),
            updatedAt: result.updatedAt.toISOString(),
          })
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * DELETE /api/v1/posts/:postId
       * Soft delete a post
       */
      DELETE: async ({ request, params }) => {
        try {
          const { principalId, role } = await withApiKeyAuth(request, {
            permission: PERMISSIONS.POST_DELETE,
          })

          const postId = parseTypeId<PostId>(params.postId, 'post', 'post ID')

          const { softDeletePost } = await import('@/lib/server/domains/posts/post.user-actions')

          await softDeletePost(postId, { principalId, role })

          return noContentResponse()
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
