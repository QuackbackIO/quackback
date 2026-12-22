import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { templatePatch } from '@/lib/server/domains/api/status-admin-contract'

export const Route = createFileRoute('/api/v1/status/templates/$incidentTemplateId')({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_MANAGE })
          const input = await readBoundedJson(request, templatePatch, 256 * 1024)
          const { editTemplate } = await import('@/lib/server/domains/api/status-admin')
          return successResponse(await editTemplate(params.incidentTemplateId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_MANAGE })
          const { removeTemplate } = await import('@/lib/server/domains/api/status-admin')
          return successResponse(await removeTemplate(params.incidentTemplateId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
