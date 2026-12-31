import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  badRequestResponse,
  handleDomainError,
  successResponse,
} from '@/lib/server/domains/api/responses'
import { readJsonBody } from '@/lib/server/domains/api/request'
import { emailSwitchCallerFromApiAuth } from '@/lib/server/domains/settings-registry/email-switches.http'

export const Route = createFileRoute('/api/v1/settings/email/switches/$purposeId')({
  server: {
    handlers: {
      /**
       * PATCH /api/v1/settings/email/switches/:purposeId
       * Turn one workspace email on or off. Body: { "on": boolean }
       */
      PATCH: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          const caller = await emailSwitchCallerFromApiAuth(auth, 'write:settings')
          const body = await readJsonBody(request)
          const on = (body as { on?: unknown } | null | undefined)?.on
          if (typeof on !== 'boolean')
            return badRequestResponse('Request body must be a JSON object with a boolean "on"')
          const { setEmailPurposeOn } =
            await import('@/lib/server/domains/settings/settings.email-switches')
          return successResponse(
            await setEmailPurposeOn(caller, { purposeId: params.purposeId, on })
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
