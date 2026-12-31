import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { messengerDraft } from '@/lib/server/domains/api/localization-contract'

export const Route = createFileRoute('/api/v1/languages/messenger')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:settings', [PERMISSIONS.SETTINGS_MANAGE])
          const { messengerLanguages } = await import('@/lib/server/domains/api/localization')
          return successResponse(await messengerLanguages())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          const input = await readBoundedJson(request, messengerDraft, 256 * 1024)
          const { translateMessenger } = await import('@/lib/server/domains/api/localization')
          return successResponse(await translateMessenger(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
