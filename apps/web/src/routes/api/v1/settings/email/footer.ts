import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  badRequestResponse,
  handleDomainError,
  successResponse,
} from '@/lib/server/domains/api/responses'
import { readJsonBody } from '@/lib/server/domains/api/request'
import { emailSwitchCallerFromApiAuth } from '@/lib/server/domains/settings-registry/email-switches.http'

export const Route = createFileRoute('/api/v1/settings/email/footer')({
  server: {
    handlers: {
      /**
       * GET /api/v1/settings/email/footer
       * The text shown at the bottom of every email ("" when there is none)
       */
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          const caller = await emailSwitchCallerFromApiAuth(auth, 'read:settings')
          const { getEmailFooter } =
            await import('@/lib/server/domains/settings/settings.email-footer')
          return successResponse(await getEmailFooter(caller))
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * PATCH /api/v1/settings/email/footer
       * Set the footer. Body: { "footer": string }; an empty string removes it
       */
      PATCH: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          const caller = await emailSwitchCallerFromApiAuth(auth, 'write:settings')
          const body = await readJsonBody(request)
          const footer = (body as { footer?: unknown } | null | undefined)?.footer
          if (typeof footer !== 'string')
            return badRequestResponse('Request body must be a JSON object with a string "footer"')
          const { setEmailFooter } =
            await import('@/lib/server/domains/settings/settings.email-footer')
          return successResponse(await setEmailFooter(caller, { footer }))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
