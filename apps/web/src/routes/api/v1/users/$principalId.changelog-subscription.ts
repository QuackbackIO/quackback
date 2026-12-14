import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  successResponse,
  notFoundResponse,
  badRequestResponse,
  handleDomainError,
} from '@/lib/server/domains/api/responses'
import { parseTypeId } from '@/lib/server/domains/api/validation'
import { readJsonBody } from '@/lib/server/domains/api/request'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { PrincipalId } from '@quackback/ids'
import type { ChangelogSubscriptionStatus } from '@/lib/server/domains/changelog/changelog-subscription.types'

const updateSchema = z.object({
  subscribed: z.boolean(),
  source: z.enum(['self_serve', 'admin']).default('admin'),
})

function toBody(status: ChangelogSubscriptionStatus) {
  return {
    principalId: status.principalId,
    subscribed: status.subscribed,
    source: status.source,
    unsubscribedAt: status.unsubscribedAt?.toISOString() ?? null,
  }
}

export const Route = createFileRoute('/api/v1/users/$principalId/changelog-subscription')({
  server: {
    handlers: {
      /**
       * GET /api/v1/users/:principalId/changelog-subscription
       * Whether a portal user receives changelog emails
       */
      GET: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.PEOPLE_VIEW })

          const principalId = parseTypeId<PrincipalId>(
            params.principalId,
            'principal',
            'principal ID'
          )

          const { getPortalUserChangelogSubscription } = await import(
            '@/lib/server/domains/changelog/changelog-subscription.service'
          )

          const status = await getPortalUserChangelogSubscription(principalId)
          if (!status) return notFoundResponse('Portal user')

          return successResponse(toBody(status))
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * PUT /api/v1/users/:principalId/changelog-subscription
       * Subscribe or unsubscribe a portal user from changelog emails
       */
      PUT: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.PEOPLE_MANAGE })

          const principalId = parseTypeId<PrincipalId>(
            params.principalId,
            'principal',
            'principal ID'
          )

          const body = await readJsonBody(request)
          const parsed = updateSchema.safeParse(body)
          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }

          const { setPortalUserChangelogSubscription } = await import(
            '@/lib/server/domains/changelog/changelog-subscription.service'
          )

          const status = await setPortalUserChangelogSubscription(
            principalId,
            parsed.data.subscribed,
            parsed.data.source
          )
          if (!status) return notFoundResponse('Portal user')

          return successResponse(toBody(status))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
