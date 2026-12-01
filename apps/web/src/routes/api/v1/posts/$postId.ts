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
import { InternalError } from '@/lib/shared/errors'
import type { Role } from '@/lib/server/policy/types'

// Input validation schema
const updatePostSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  content: z.string().max(10000).optional(),
  statusId: z.string().optional(),
  tagIds: z.array(z.string()).optional(),
  ownerPrincipalId: z.string().nullable().optional(),
  comment: z.string().trim().min(1).max(5000).optional(),
  notifySubscribers: z.boolean().optional(),
})

/** Every granular permission a posts PATCH body implies; the caller must hold all of them. */
function permissionsForPostPatch(body: z.infer<typeof updatePostSchema>): PermissionKey[] {
  const perms: PermissionKey[] = []
  if (body.title !== undefined || body.content !== undefined) perms.push(PERMISSIONS.POST_EDIT)
  if (body.statusId !== undefined) perms.push(PERMISSIONS.POST_SET_STATUS)
  if (body.tagIds !== undefined) perms.push(PERMISSIONS.POST_SET_TAGS)
  if (body.ownerPrincipalId !== undefined) perms.push(PERMISSIONS.POST_SET_OWNER)
  return perms
}

/**
 * The API key's holder as the author of a comment it posts, and as the actor
 * its access checks see, the way POST /posts/:id/comments builds them.
 */
async function apiCommentAuthor(auth: Awaited<ReturnType<typeof withApiKeyAuth>>) {
  const { db, principal, eq } = await import('@/lib/server/db')
  const { segmentIdsForPrincipal } =
    await import('@/lib/server/domains/segments/segment-membership.service')
  const [record, segmentIds] = await Promise.all([
    db.query.principal.findFirst({
      where: eq(principal.id, auth.principalId),
      columns: { id: true, displayName: true, role: true, type: true },
      with: { user: { columns: { id: true, name: true, email: true } } },
    }),
    segmentIdsForPrincipal(auth.principalId),
  ])
  if (!record) {
    throw new InternalError('PRINCIPAL_NOT_FOUND', 'Principal record missing for verified API key')
  }
  return {
    author: {
      principalId: auth.principalId,
      userId: record.user?.id,
      displayName: record.displayName ?? undefined,
      name: record.user?.name,
      email: record.user?.email ?? undefined,
      role: record.role as Role,
    },
    actor: {
      principalId: auth.principalId,
      role: auth.role as Role,
      principalType: record.type === 'service' ? ('service' as const) : ('user' as const),
      segmentIds,
      permissions: auth.permissions,
    },
  }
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

          const { updatePost, assertPostUpdateValid } =
            await import('@/lib/server/domains/posts/post.service')
          const actor = { principalId: auth.principalId, displayName: auth.apiKey.name }
          const update = {
            title: parsed.data.title,
            content: parsed.data.content,
            statusId,
            tagIds,
            ownerPrincipalId: parsed.data.ownerPrincipalId as PrincipalId | null | undefined,
          }

          // A status change with a comment posts the comment as the caller and
          // moves the status with it (one email to followers, carrying both);
          // the other fields then update as usual. Every field is checked
          // first, so a refused request writes and sends nothing.
          const comment = parsed.data.comment
          if (statusId && comment) await assertPostUpdateValid(postId, update)
          const statusChange =
            statusId && comment
              ? await (
                  await import('@/lib/server/domains/posts/post.status')
                ).changeStatus(postId, statusId, actor, {
                  notifySubscribers: parsed.data.notifySubscribers,
                  comment: { content: comment, ...(await apiCommentAuthor(auth)) },
                })
              : null
          const otherFields =
            parsed.data.title !== undefined ||
            parsed.data.content !== undefined ||
            tagIds !== undefined ||
            parsed.data.ownerPrincipalId !== undefined
          const result =
            statusChange && !otherFields
              ? statusChange
              : await updatePost(
                  postId,
                  { ...update, statusId: statusChange ? undefined : statusId },
                  actor,
                  { notifySubscribers: parsed.data.notifySubscribers }
                )

          return successResponse({
            id: result.id,
            title: result.title,
            content: contentJsonToMarkdown(result.contentJson, result.content),
            contentJson: result.contentJson,
            voteCount: result.voteCount,
            boardId: result.boardId,
            statusId: result.statusId,
            ownerPrincipalId: result.ownerPrincipalId,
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
