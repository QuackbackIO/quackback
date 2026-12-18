import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  successResponse,
  badRequestResponse,
  handleDomainError,
} from '@/lib/server/domains/api/responses'
import { parseTypeId, parseTypeIdArray } from '@/lib/server/domains/api/validation'
import { readJsonBody } from '@/lib/server/domains/api/request'
import { apiCommentAuthor } from '@/lib/server/domains/api/comment-author'
import { STATUS_CHANGE_MAX_POSTS, STATUS_CHANGE_TOO_MANY } from '@/lib/shared/status-change-limit'
import type { PostId, PostStatusId } from '@quackback/ids'

const bulkStatusSchema = z.object({
  postIds: z.array(z.string()).min(1).max(STATUS_CHANGE_MAX_POSTS, STATUS_CHANGE_TOO_MANY),
  statusId: z.string().min(1),
  comment: z.string().trim().min(1).max(5000).optional(),
  notifySubscribers: z.boolean().optional(),
})

export const Route = createFileRoute('/api/v1/posts/bulk-status')({
  server: {
    handlers: {
      /**
       * POST /api/v1/posts/bulk-status
       * Change the status of many posts. Each post changes as PATCH
       * /posts/:postId with statusId would change it; a post that cannot be
       * changed is listed in `failed` and the others still change.
       */
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.POST_SET_STATUS })

          const parsed = bulkStatusSchema.safeParse(await readJsonBody(request))
          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }
          const postIds = parseTypeIdArray<PostId>(parsed.data.postIds, 'post', 'post IDs') ?? []
          const statusId = parseTypeId<PostStatusId>(
            parsed.data.statusId,
            'post_status',
            'status ID'
          )

          const { author, actor: policyActor } = await apiCommentAuthor(auth)
          const { changeStatuses } = await import('@/lib/server/domains/posts/post.status-bulk')
          const result = await changeStatuses(
            postIds,
            statusId,
            { principalId: auth.principalId, displayName: auth.apiKey.name },
            {
              policyActor,
              notifySubscribers: parsed.data.notifySubscribers,
              comment: parsed.data.comment
                ? { content: parsed.data.comment, author, actor: policyActor }
                : undefined,
            }
          )

          return successResponse({
            succeeded: result.succeeded,
            failed: result.failed.map((f) => ({ id: f.id, code: f.code, message: f.reason })),
          })
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
