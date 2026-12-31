import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  createdResponse,
  badRequestResponse,
  handleDomainError,
} from '@/lib/server/domains/api/responses'
import { parseTypeId } from '@/lib/server/domains/api/validation'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { serializeIncidentDetails } from '../-serialize'
import { STATUS_INCIDENT_LIFECYCLE_STATUSES } from '../-validation'
import type { StatusIncidentId, StatusIncidentTemplateId } from '@quackback/ids'
import { readJsonBody } from '@/lib/server/domains/api/request'

const postIncidentUpdateSchema = z.object({
  status: z.enum(STATUS_INCIDENT_LIFECYCLE_STATUSES),
  body: z.string().min(1, 'Update body is required'),
  templateId: z.string().optional(),
  skipRestore: z.boolean().optional(),
  notifySubscribers: z.boolean().optional(),
})

export const Route = createFileRoute('/api/v1/status/incidents/$incidentId/updates')({
  server: {
    handlers: {
      /**
       * POST /api/v1/status/incidents/:incidentId/updates
       * Post a new lifecycle update (status change) to an incident or
       * maintenance window. A terminal status (resolved/completed) releases
       * its affected components, which go back to their own status, unless
       * `skipRestore` is set (partial recovery: they keep the status they
       * show). `notifySubscribers` emails the update to the incident's
       * subscribers; left out, it is on for the update that resolves an
       * incident whose publish was emailed and off otherwise.
       */
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.STATUS_PAGE_PUBLISH,
          })

          const incidentId = parseTypeId<StatusIncidentId>(
            params.incidentId,
            'status_incident',
            'incident ID'
          )

          const body = await readJsonBody(request)
          const parsed = postIncidentUpdateSchema.safeParse(body)
          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }

          const { postIncidentUpdate } = await import('@/lib/server/domains/status')
          const incident = await postIncidentUpdate(
            incidentId,
            {
              ...parsed.data,
              templateId:
                parsed.data.templateId === undefined
                  ? undefined
                  : parseTypeId<StatusIncidentTemplateId>(parsed.data.templateId, 'status_tmpl'),
            },
            {
              principalId: auth.principalId,
            }
          )

          return createdResponse(serializeIncidentDetails(incident))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
