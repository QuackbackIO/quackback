import { incidentPatch } from '@/lib/server/domains/api/status-admin-contract'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { createFileRoute } from '@tanstack/react-router'
import { assertApiReadAccess, withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { successResponse, handleDomainError } from '@/lib/server/domains/api/responses'
import { parseTypeId } from '@/lib/server/domains/api/validation'
import { serializeIncidentDetails, STATUS_PAGE_READ_PERMISSIONS } from '../-serialize'
import type { StatusIncidentId } from '@quackback/ids'

export const Route = createFileRoute('/api/v1/status/incidents/$incidentId')({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
          const input = await readBoundedJson(request, incidentPatch, 256 * 1024)
          const { editIncident } = await import('@/lib/server/domains/api/status-admin')
          return successResponse(await editIncident(params.incidentId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
          const { removeIncident } = await import('@/lib/server/domains/api/status-admin')
          return successResponse(await removeIncident(params.incidentId))
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * GET /api/v1/status/incidents/:incidentId
       * Full (admin/unfiltered) incident or maintenance-window detail,
       * including its update timeline.
       */
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:feedback', STATUS_PAGE_READ_PERMISSIONS)

          const incidentId = parseTypeId<StatusIncidentId>(
            params.incidentId,
            'status_incident',
            'incident ID'
          )

          const { getStatusIncidentById } = await import('@/lib/server/domains/status')
          const incident = await getStatusIncidentById(incidentId)

          return successResponse(serializeIncidentDetails(incident))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
