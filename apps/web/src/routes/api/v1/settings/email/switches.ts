import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { emailSwitchCallerFromApiAuth } from '@/lib/server/domains/settings-registry/email-switches.http'

export const Route = createFileRoute('/api/v1/settings/email/switches')({
  server: {
    handlers: {
      /**
       * GET /api/v1/settings/email/switches
       * Every workspace email with whether it is on and whether the key may change it
       */
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          const caller = await emailSwitchCallerFromApiAuth(auth, 'read:settings')
          const { listEmailSwitches } =
            await import('@/lib/server/domains/settings/settings.email-switches')
          return successResponse(await listEmailSwitches(caller))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
