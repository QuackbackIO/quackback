import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { InternalError, NotFoundError, ValidationError } from '@/lib/shared/errors'
import {
  successResponse,
  createdResponse,
  badRequestResponse,
  handleDomainError,
} from '@/lib/server/domains/api/responses'
import { parseTypeId, parseOptionalTypeId } from '@/lib/server/domains/api/validation'
import { apiDateTime } from '@/lib/server/domains/api/date-input'
import type { Role } from '@/lib/shared/roles'
import type { PostId, PostCommentId, PrincipalId } from '@quackback/ids'
import { contentJsonToMarkdown } from '@/lib/server/markdown-tiptap'
import { readJsonBody } from '@/lib/server/domains/api/request'
import { ownerAttachmentsForApi } from '@/lib/server/domains/files/files.links'
import { writeAttachmentsSchema } from '../-write-validation'

// Input validation schema
const createCommentSchema = z.object({
  content: z.string().min(1, 'Content is required').max(5000),
  contentJson: z.unknown().nullable().optional(),
  parentId: z.string().optional().nullable(),
  isPrivate: z.boolean().optional(),
  createdAt: apiDateTime().optional(),
  authorPrincipalId: z.string().optional(),
  attachments: writeAttachmentsSchema.optional(),
})

export const Route = createFileRoute('/api/v1/posts/$postId/comments')({
  server: {
    handlers: {
      /**
       * GET /api/v1/posts/:postId/comments
       * List comments for a post (threaded)
       */
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.POST_VIEW_PRIVATE })

          const postId = parseTypeId<PostId>(params.postId, 'post', 'post ID')

          const { getCommentsWithReplies } = await import('@/lib/server/domains/posts/post.query')

          const comments = await getCommentsWithReplies(postId, auth.principalId, auth.permissions)

          const serializeComment = (c: (typeof comments)[0]): unknown => ({
            id: c.id,
            postId: c.postId,
            parentId: c.parentId,
            content: contentJsonToMarkdown(c.contentJson, c.content),
            contentJson: c.contentJson ?? null,
            authorName: c.authorName,
            principalId: c.principalId,
            isTeamMember: c.isTeamMember,
            isPrivate: c.isPrivate,
            createdAt: c.createdAt.toISOString(),
            deletedAt: c.deletedAt?.toISOString() ?? null,
            isRemovedByTeam:
              !!c.deletedAt && !!c.deletedByPrincipalId && c.deletedByPrincipalId !== c.principalId,
            reactions: c.reactions,
            attachments: ownerAttachmentsForApi(
              { commentId: c.id as PostCommentId },
              c.attachments
            ),
            replies: c.replies.map(serializeComment),
          })

          return successResponse(comments.map(serializeComment))
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * POST /api/v1/posts/:postId/comments
       * Create a comment on a post
       */
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.COMMENT_MODERATE })

          const postId = parseTypeId<PostId>(params.postId, 'post', 'post ID')

          const body = await readJsonBody(request)
          const parsed = createCommentSchema.safeParse(body)

          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }

          const parentId = parseOptionalTypeId<PostCommentId>(
            parsed.data.parentId,
            'post_comment',
            'parent ID'
          )

          // Admin-only override; mirrors the createdAt gate further down.
          const overridePrincipalId =
            auth.role === 'admin'
              ? parseOptionalTypeId<PrincipalId>(
                  parsed.data.authorPrincipalId,
                  'principal',
                  'authorPrincipalId'
                )
              : undefined
          const targetPrincipalId = overridePrincipalId ?? auth.principalId

          const { createComment } = await import('@/lib/server/domains/comments/comment.service')
          const { db, principal, eq } = await import('@/lib/server/db')

          const principalRecord = await db.query.principal.findFirst({
            where: eq(principal.id, targetPrincipalId),
            columns: { id: true, displayName: true, role: true, type: true },
            with: { user: { columns: { id: true, name: true, email: true } } },
          })

          if (!principalRecord) {
            if (overridePrincipalId) {
              throw new NotFoundError(
                'PRINCIPAL_NOT_FOUND',
                `Principal ${targetPrincipalId} not found`
              )
            }
            throw new InternalError(
              'PRINCIPAL_NOT_FOUND',
              'Principal record missing for verified API key'
            )
          }

          if (overridePrincipalId && principalRecord.type === 'service') {
            throw new ValidationError(
              'INVALID_AUTHOR',
              'authorPrincipalId may not reference a service principal'
            )
          }

          // Only admins can set createdAt (for imports)
          const createdAt =
            parsed.data.createdAt && auth.role === 'admin'
              ? new Date(parsed.data.createdAt)
              : undefined

          // Build the policy actor from the API-key holder (the caller).
          // On override, the author differs from the caller — policy reflects
          // who is performing the write, not who is attributed.
          // principalRecord was fetched for targetPrincipalId (the author when
          // overridden), so we need the caller's own type separately.
          const { segmentIdsForPrincipal } =
            await import('@/lib/server/domains/segments/segment-membership.service')
          const [callerSegmentIds, callerPrincipalRecord] = await Promise.all([
            segmentIdsForPrincipal(auth.principalId),
            overridePrincipalId
              ? db.query.principal.findFirst({
                  where: eq(principal.id, auth.principalId),
                  columns: { type: true },
                })
              : Promise.resolve(null),
          ])
          // When there is no override, principalRecord IS the caller's record.
          const callerType = (callerPrincipalRecord ?? principalRecord).type
          const callerActor = {
            principalId: auth.principalId,
            role: auth.role as import('@/lib/server/policy/types').Role,
            principalType: callerType === 'service' ? ('service' as const) : ('user' as const),
            segmentIds: callerSegmentIds,
            permissions: auth.permissions,
          }

          const result = await createComment(
            {
              postId,
              content: parsed.data.content,
              contentJson: (parsed.data.contentJson ?? undefined) as
                import('@/lib/shared/db-types').TiptapContent | undefined,
              parentId,
              isPrivate: parsed.data.isPrivate,
              createdAt,
              attachments: parsed.data.attachments,
            },
            {
              principalId: targetPrincipalId,
              userId: principalRecord.user?.id,
              displayName: principalRecord.displayName ?? undefined,
              name: principalRecord.user?.name,
              email: principalRecord.user?.email ?? undefined,
              role: principalRecord.role as Role,
            },
            callerActor,
            {
              skipDispatch: auth.importMode,
              // The key attaches, whoever the comment is written for. A team
              // key may attach any staged file, as a teammate's reply may.
              attachmentSender: { principalId: auth.principalId, canAttachAnyFile: true },
            }
          )

          return createdResponse({
            id: result.comment.id,
            postId: result.comment.postId,
            parentId: result.comment.parentId,
            content: result.comment.content,
            authorName: principalRecord.displayName ?? principalRecord.user?.name ?? null,
            principalId: result.comment.principalId,
            isTeamMember: result.comment.isTeamMember,
            isPrivate: result.comment.isPrivate,
            attachments: ownerAttachmentsForApi(
              { commentId: result.comment.id },
              result.comment.attachments
            ),
            createdAt: result.comment.createdAt.toISOString(),
          })
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
