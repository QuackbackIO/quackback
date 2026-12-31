import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  successResponse,
  createdResponse,
  badRequestResponse,
  handleDomainError,
} from '@/lib/server/domains/api/responses'
import { parseOptionalTypeId, parseTypeId } from '@/lib/server/domains/api/validation'
import { serviceActorFromApiAuth } from '@/lib/server/domains/api/service-actor'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { TICKET_TYPES } from '@/lib/shared/db-types'
import { coerceTicketTypeId } from '@/lib/shared/tickets'
import { serializeTicket } from './-serialize'
import {
  priorityEnum,
  attachmentsSchema,
  toAttachments,
  markdownToSanitizedJson,
} from './-validation'
import type { TicketType, TicketStatusCategory, TicketStage } from '@/lib/server/db'
import type { TicketSort } from '@/lib/server/domains/tickets/ticket.types'
import type { PrincipalId, CompanyId, TicketId, TicketTypeId } from '@quackback/ids'
import { parseLimit, parseListCursor, readJsonBody } from '@/lib/server/domains/api/request'

const createTicketSchema = z.object({
  // Optional since Phase 4: derivable from ticketTypeId (a mismatched explicit
  // category is rejected by the service); 'customer' stands when neither is given.
  type: z.enum(TICKET_TYPES).optional(),
  // The Phase 4 registry type; drives the category derivation + dynamic fields.
  ticketTypeId: z.string().optional(),
  title: z.string().min(1).max(300),
  description: z.string().max(4000).optional(),
  priority: priorityEnum.optional(),
  requesterPrincipalId: z.string().optional(),
  companyId: z.string().optional(),
  attachments: attachmentsSchema,
})

export const Route = createFileRoute('/api/v1/tickets/')({
  server: {
    handlers: {
      /** GET /api/v1/tickets — list tickets (team API key). Filters mirror the
       *  admin list; results are team-wide (a service actor sees every ticket). */
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_VIEW })

          const url = new URL(request.url)
          const limit = parseLimit(url)
          const { cursor, strictCursor } = parseListCursor<TicketId>(url, 'ticket')
          const type = (url.searchParams.get('type') as TicketType | null) ?? undefined
          // The Phase 4 registry-type filter — the TypeID check keeps a junk
          // value out of the uuid-backed query (mirrors listTicketsFn).
          const ticketTypeId = coerceTicketTypeId(url.searchParams.get('ticketTypeId'))
          const statusCategory =
            (url.searchParams.get('statusCategory') as TicketStatusCategory | null) ?? undefined
          const stage = (url.searchParams.get('stage') as TicketStage | null) ?? undefined
          const requesterPrincipalId = parseOptionalTypeId<PrincipalId>(
            url.searchParams.get('requesterPrincipalId'),
            'principal',
            'requesterPrincipalId'
          )
          const companyId = parseOptionalTypeId<CompanyId>(
            url.searchParams.get('companyId'),
            'company',
            'companyId'
          )
          const sort = (url.searchParams.get('sort') as TicketSort | null) ?? undefined
          // Only the tickets a teammate watches; a malformed id is a 400.
          const watcherParam = url.searchParams.get('watcherPrincipalId')
          const watcherPrincipalId = watcherParam
            ? parseTypeId<PrincipalId>(watcherParam, 'principal', 'watcher principal ID')
            : undefined

          const actor = serviceActorFromApiAuth(auth)

          const { listTickets } = await import('@/lib/server/domains/tickets/ticket.service')
          const { tickets, hasMore } = await listTickets(
            {
              type,
              ticketTypeId,
              statusCategory,
              stage,
              requesterPrincipalId,
              companyId,
              watcherPrincipalId,
              sort,
              limit,
              cursor,
              strictCursor,
            },
            actor
          )

          return successResponse(tickets.map(serializeTicket), {
            pagination: { hasMore, cursor: hasMore ? tickets.at(-1)!.id : null },
          })
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /** POST /api/v1/tickets — open a ticket as a team API key (a service actor). */
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_CREATE })

          const parsed = createTicketSchema.safeParse(await readJsonBody(request))
          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }

          const requesterPrincipalId = parseOptionalTypeId<PrincipalId>(
            parsed.data.requesterPrincipalId,
            'principal',
            'requester principal ID'
          )
          const companyId = parseOptionalTypeId<CompanyId>(
            parsed.data.companyId,
            'company',
            'company ID'
          )
          const ticketTypeId = parseOptionalTypeId<TicketTypeId>(
            parsed.data.ticketTypeId,
            'ticket_type',
            'ticket type ID'
          )

          const actor = serviceActorFromApiAuth(auth)
          const { createTicket } = await import('@/lib/server/domains/tickets/ticket.service')
          const dto = await createTicket(
            {
              type: parsed.data.type,
              ticketTypeId,
              title: parsed.data.title,
              description: parsed.data.description,
              // Derive a sanitized rich doc from the markdown description so the
              // opening message renders like every other write path (D3).
              descriptionJson: parsed.data.description
                ? markdownToSanitizedJson(parsed.data.description)
                : undefined,
              priority: parsed.data.priority,
              requesterPrincipalId,
              companyId,
              attachments: toAttachments(parsed.data.attachments),
              // CONVERGENCE PHASE 1b: a customer-intake path — a CUSTOMER ticket
              // created WITH a requester gets its backing conversation + link in
              // the same transaction (createTicketCore's doc carries the
              // contract). Requester-less and non-customer creates are unchanged.
              withBackingConversation: true,
            },
            actor
          )

          return createdResponse(serializeTicket(dto))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
