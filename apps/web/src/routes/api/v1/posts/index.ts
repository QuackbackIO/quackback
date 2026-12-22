import { importAuthorship } from '@/lib/server/domains/api/authorship'
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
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
import { apiDateTime, parsePostDateRange } from '@/lib/server/domains/api/date-input'
import { contentJsonToMarkdown } from '@/lib/server/markdown-tiptap'
import type { BoardId, PostStatusId, PostTagId } from '@quackback/ids'
import { segmentIdsForPrincipal } from '@/lib/server/domains/segments/segment-membership.service'
import { parseLimit, parseListCursor, readJsonBody } from '@/lib/server/domains/api/request'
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

          const { cursor, strictCursor } = parseListCursor(url, 'post')
          const limit = parseLimit(url)

          const boardId = parseOptionalTypeId<BoardId>(
            url.searchParams.get('boardId'),
            'board',
            'boardId'
          )
          const statusSlug = url.searchParams.get('status') ?? undefined
          const tagIds = parseTypeIdArray<PostTagId>(
            url.searchParams
              .get('tagIds')
              ?.split(',')
              .map((id) => id.trim()),
            'post_tag',
            'tagIds'
          )
          const search = url.searchParams.get('search') ?? undefined
          const { dateFrom, dateTo } = parsePostDateRange(url)
          const sort = url.searchParams.get('sort') ?? 'newest'
          if (sort !== 'newest' && sort !== 'oldest' && sort !== 'votes') {
            return badRequestResponse('Use newest, oldest or votes for sort')
          }
          const showDeleted = url.searchParams.get('showDeleted') === 'true'

          const { listInboxPosts } = await import('@/lib/server/domains/posts/post.inbox')

          const result = await listInboxPosts({
            excludeTest: true,
            boardIds: boardId ? [boardId] : undefined,
            statusSlugs: statusSlug ? [statusSlug] : undefined,
            tagIds,
            search,
            dateFrom,
            dateTo,
            sort,
            showDeleted: showDeleted || undefined,
            limit,
            cursor,
            strictCursor,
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

          // Require the live field permissions as well as the existing
          // admin-only override rule. A custom role can omit these grants.
          if (statusId) assertApiPermissions(auth, [PERMISSIONS.POST_SET_STATUS])
          if (tagIds?.length) assertApiPermissions(auth, [PERMISSIONS.POST_SET_TAGS])
          const { overridePrincipalId, createdAt } = importAuthorship(auth, parsed.data)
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
