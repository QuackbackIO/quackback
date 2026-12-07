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
import {
  parseTypeId,
  parseOptionalTypeId,
  parseTypeIdArray,
} from '@/lib/server/domains/api/validation'
import { apiDateTime } from '@/lib/server/domains/api/date-input'
import { contentJsonToMarkdown } from '@/lib/server/markdown-tiptap'
import type { BoardId, PrincipalId, PostStatusId, PostTagId } from '@quackback/ids'
import { segmentIdsForPrincipal } from '@/lib/server/domains/segments/segment-membership.service'
import { parseCursor, parseLimit, readJsonBody } from '@/lib/server/domains/api/request'
import { ownerAttachmentsForApi } from '@/lib/server/domains/files/files.links'
import { writeAttachmentsSchema } from '../-write-validation'

// Input validation schemas
const createPostSchema = z.object({
  boardId: z.string().min(1, 'Board ID is required'),
  title: z.string().min(1, 'Title is required').max(200),
  content: z.string().max(10000).optional().default(''),
  statusId: z.string().optional(),
  tagIds: z.array(z.string()).optional(),
  createdAt: apiDateTime().optional(),
  authorPrincipalId: z.string().optional(),
  attachments: writeAttachmentsSchema.optional(),
})

export const Route = createFileRoute('/api/v1/posts/')({
  server: {
    handlers: {
      /**
       * GET /api/v1/posts
       * List posts with optional filtering and pagination
       */
      GET: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.POST_VIEW_PRIVATE })

          const url = new URL(request.url)

          const cursor = parseCursor(url)
          const limit = parseLimit(url)

          const boardIdParam = url.searchParams.get('boardId') ?? undefined
          const statusSlug = url.searchParams.get('status') ?? undefined
          const tagIdsParam = url.searchParams.get('tagIds') ?? undefined
          const search = url.searchParams.get('search') ?? undefined
          const dateFromParam = url.searchParams.get('dateFrom') ?? undefined
          const dateToParam = url.searchParams.get('dateTo') ?? undefined
          const sort = (url.searchParams.get('sort') as 'newest' | 'oldest' | 'votes') ?? 'newest'
          const showDeleted = url.searchParams.get('showDeleted') === 'true'

          const { isValidTypeId } = await import('@quackback/ids')
          const boardId =
            boardIdParam && isValidTypeId(boardIdParam, 'board')
              ? (boardIdParam as BoardId)
              : undefined

          const { listInboxPosts } = await import('@/lib/server/domains/posts/post.inbox')

          const tagIdArray = tagIdsParam
            ? (tagIdsParam
                .split(',')
                .filter((id) => id && isValidTypeId(id, 'post_tag')) as PostTagId[])
            : undefined

          const dateFrom = dateFromParam ? new Date(dateFromParam) : undefined
          const dateTo = dateToParam ? new Date(dateToParam) : undefined
          // Treat date-only dateTo (e.g. "2024-06-30") as end-of-day so the full day is included
          if (dateTo && dateToParam && /^\d{4}-\d{2}-\d{2}$/.test(dateToParam)) {
            dateTo.setUTCHours(23, 59, 59, 999)
          }

          const result = await listInboxPosts({
            excludeTest: true,
            boardIds: boardId ? [boardId] : undefined,
            statusSlugs: statusSlug ? [statusSlug] : undefined,
            tagIds: tagIdArray,
            search,
            dateFrom: dateFrom && !isNaN(dateFrom.getTime()) ? dateFrom : undefined,
            dateTo: dateTo && !isNaN(dateTo.getTime()) ? dateTo : undefined,
            sort,
            showDeleted: showDeleted || undefined,
            limit,
            cursor,
          })

          return successResponse(
            result.items.map((post) => ({
              id: post.id,
              title: post.title,
              content: contentJsonToMarkdown(post.contentJson, post.content),
              voteCount: post.voteCount,
              commentCount: post.commentCount,
              boardId: post.boardId,
              boardSlug: post.board?.slug,
              boardName: post.board?.name,
              statusId: post.statusId,
              authorName: post.authorName ?? null,
              ownerId: post.ownerPrincipalId,
              tags: post.tags?.map((t) => ({ id: t.id, name: t.name, color: t.color })) ?? [],
              summaryJson: post.summaryJson ?? null,
              canonicalPostId: post.canonicalPostId ?? null,
              mergedAt: post.mergedAt?.toISOString() ?? null,
              isCommentsLocked: post.isCommentsLocked,
              attachments: ownerAttachmentsForApi({ postId: post.id }, post.attachments),
              createdAt: post.createdAt.toISOString(),
              updatedAt: post.updatedAt.toISOString(),
              deletedAt: post.deletedAt?.toISOString() ?? null,
            })),
            {
              pagination: {
                cursor: result.nextCursor,
                hasMore: result.hasMore,
              },
            }
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * POST /api/v1/posts
       * Create a new post
       */
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.POST_CREATE })

          const body = await readJsonBody(request)
          const parsed = createPostSchema.safeParse(body)

          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }

          const boardId = parseTypeId<BoardId>(parsed.data.boardId, 'board', 'board ID')
          const statusId = parseOptionalTypeId<PostStatusId>(
            parsed.data.statusId,
            'post_status',
            'status ID'
          )
          const tagIds = parseTypeIdArray<PostTagId>(parsed.data.tagIds, 'post_tag', 'tag IDs')

          // Admin-only override; mirrors how createdAt is gated below.
          const overridePrincipalId =
            auth.role === 'admin'
              ? parseOptionalTypeId<PrincipalId>(
                  parsed.data.authorPrincipalId,
                  'principal',
                  'authorPrincipalId'
                )
              : undefined
          const targetPrincipalId = overridePrincipalId ?? auth.principalId

          const { createPost } = await import('@/lib/server/domains/posts/post.service')
          const { db, principal, eq } = await import('@/lib/server/db')

          const principalRecord = await db.query.principal.findFirst({
            where: eq(principal.id, targetPrincipalId),
            columns: { id: true, displayName: true, type: true },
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

          // Build a policy actor from the API key's principal so canCreatePost
          // sees the correct team/role. API keys gated by role='team' above
          // means the actor is always team here and bypasses moderation,
          // but we pass it explicitly so audience checks apply (defense in depth).
          // principalRecord was fetched for targetPrincipalId (the author when
          // overridden), so we need the caller's own type separately.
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
          const actor = {
            principalId: auth.principalId,
            role: auth.role,
            principalType: callerType === 'service' ? ('service' as const) : ('user' as const),
            segmentIds: callerSegmentIds,
            permissions: auth.permissions,
          }

          const result = await createPost(
            {
              boardId,
              title: parsed.data.title,
              content: parsed.data.content,
              statusId,
              tagIds,
              createdAt,
              attachments: parsed.data.attachments,
            },
            {
              principalId: targetPrincipalId,
              userId: principalRecord.user?.id,
              displayName: principalRecord.displayName ?? undefined,
              name: principalRecord.user?.name,
              email: principalRecord.user?.email ?? undefined,
              actor,
            },
            {
              skipDispatch: auth.importMode,
              headers: request.headers,
              // The key attaches, whoever the post is written for. A team key
              // may attach any stored file, as a teammate's reply may.
              attachmentSender: { principalId: auth.principalId, canAttachAnyFile: true },
            }
          )

          return createdResponse({
            id: result.id,
            title: result.title,
            content: contentJsonToMarkdown(result.contentJson, result.content),
            voteCount: result.voteCount,
            boardId: result.boardId,
            statusId: result.statusId,
            authorName: principalRecord.displayName ?? principalRecord.user?.name ?? null,
            attachments: ownerAttachmentsForApi({ postId: result.id }, result.attachments),
            createdAt: result.createdAt.toISOString(),
            updatedAt: result.updatedAt.toISOString(),
          })
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
