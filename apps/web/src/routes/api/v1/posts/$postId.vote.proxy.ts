import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { serviceActorFromApiAuth } from '@/lib/server/domains/api/service-actor'
import { importAuthorship } from '@/lib/server/domains/api/authorship'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  successResponse,
  noContentResponse,
  badRequestResponse,
  handleDomainError,
} from '@/lib/server/domains/api/responses'
import { parseTypeId } from '@/lib/server/domains/api/validation'
import { apiDateTime } from '@/lib/server/domains/api/date-input'
import type { PostId, PrincipalId } from '@quackback/ids'
import { readJsonBody } from '@/lib/server/domains/api/request'

const bodySchema = z.object({
  voterPrincipalId: z.string().min(1, 'Voter principal ID is required'),
  createdAt: apiDateTime().optional(),
})

export const Route = createFileRoute('/api/v1/posts/$postId/vote/proxy')({
  server: {
    handlers: {
      /**
       * POST /api/v1/posts/:postId/vote/proxy
       * Add a proxy vote on behalf of a user (insert-only, never toggles)
       */
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.POST_VOTE_ON_BEHALF,
          })
          const { principalId: addedByPrincipalId } = auth

          const postId = parseTypeId<PostId>(params.postId, 'post', 'post ID')

          const body = await readJsonBody(request)
          const parsed = bodySchema.safeParse(body)
          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }

          const voterPrincipalId = parseTypeId<PrincipalId>(
            parsed.data.voterPrincipalId,
            'principal',
            'voter principal ID'
          )

          const { createdAt } = importAuthorship(auth, parsed.data)
          const { assertPostVotable } = await import('@/lib/server/domains/posts/post.access')
          await assertPostVotable(postId, serviceActorFromApiAuth(auth))

          const { addVoteOnBehalf } = await import('@/lib/server/domains/posts/post.voting')
          const { createActivity } = await import('@/lib/server/domains/activity/activity.service')
          const result = await addVoteOnBehalf(
            postId,
            voterPrincipalId,
            { type: 'proxy', externalUrl: '' },
            addedByPrincipalId,
            createdAt
          )

          if (result.voted && !auth.importMode) {
            createActivity({
              postId,
              principalId: addedByPrincipalId,
              type: 'vote.proxy',
              metadata: { voterPrincipalId },
            })
          }

          return successResponse({
            voted: result.voted,
            voteCount: result.voteCount,
          })
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * DELETE /api/v1/posts/:postId/vote/proxy
       * Remove a vote on behalf of a user
       */
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.POST_VOTE_ON_BEHALF,
          })

          const postId = parseTypeId<PostId>(params.postId, 'post', 'post ID')
          const { principalId: removedByPrincipalId } = auth
          const { assertPostViewable } = await import('@/lib/server/domains/posts/post.access')
          await assertPostViewable(postId, serviceActorFromApiAuth(auth))

          const body = await readJsonBody(request)
          const parsed = bodySchema.safeParse(body)
          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }

          const voterPrincipalId = parseTypeId<PrincipalId>(
            parsed.data.voterPrincipalId,
            'principal',
            'voter principal ID'
          )

          const { removeVote } = await import('@/lib/server/domains/posts/post.voting')
          const { createActivity } = await import('@/lib/server/domains/activity/activity.service')
          const result = await removeVote(postId, voterPrincipalId)

          if (result.removed) {
            createActivity({
              postId,
              principalId: removedByPrincipalId,
              type: 'vote.removed',
              metadata: { voterPrincipalId },
            })
          }

          return noContentResponse()
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
