import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { widgetChange } from '@/lib/server/domains/api/localization-contract'

export const Route = createFileRoute('/api/v1/widget/configuration')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:settings', [PERMISSIONS.SETTINGS_MANAGE])
          const { getWidget } = await import('@/lib/server/domains/api/localization')
          return successResponse(await getWidget())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          const input = await readBoundedJson(request, widgetChange, 256 * 1024)
          const { changeWidget } = await import('@/lib/server/domains/api/localization')
          return successResponse(await changeWidget(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
