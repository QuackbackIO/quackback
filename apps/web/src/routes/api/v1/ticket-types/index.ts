import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { successResponse, handleDomainError } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { TicketTypeEntity } from '@/lib/server/db'

/** Public, stable ticket-type shape for the read API. Exposes the id callers
 *  need for `ticketTypeId` on `POST /tickets` and the `GET /tickets` filter,
 *  plus the display + category metadata to render a picker. */
function serializeTicketType(row: TicketTypeEntity) {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    category: row.category,
    icon: row.icon,
    color: row.color,
    position: row.position,
    isDefault: row.isDefault,
  }
}

export const Route = createFileRoute('/api/v1/ticket-types/')({
  server: {
    handlers: {
      /** GET /api/v1/ticket-types — the workspace's live (non-archived) ticket
       *  types, ordered by category then position. Discovery for the opaque ids
       *  `ticketTypeId` takes. Requires a team-role API key. */
      GET: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_VIEW })

          const { listTicketTypes } =
            await import('@/lib/server/domains/tickets/ticket-type.service')
          const types = await listTicketTypes()

          return successResponse(types.map(serializeTicketType))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
