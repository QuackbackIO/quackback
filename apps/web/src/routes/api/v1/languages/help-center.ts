import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { helpDraft } from '@/lib/server/domains/api/localization-contract'

export const Route = createFileRoute('/api/v1/languages/help-center')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:article', [PERMISSIONS.HELP_CENTER_MANAGE])
          const { helpLanguages } = await import('@/lib/server/domains/api/localization')
          return successResponse(await helpLanguages())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.HELP_CENTER_MANAGE })
          const input = await readBoundedJson(request, helpDraft, 256 * 1024)
          const { translateHelp } = await import('@/lib/server/domains/api/localization')
          return successResponse(await translateHelp(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
