/**
 * Server functions for tickets (support platform §4.2): the agent-facing ticket
 * CRUD + lifecycle, plus the status / stage-label / intake-form management the
 * settings UI drives.
 *
 * Every function re-checks its `ticket.*` permission independently of any route
 * guard. The ticket service (dynamically imported so it never reaches the client
 * bundle) owns the business rules; these wrappers only validate input, resolve
 * the policy actor, and delegate.
 */
import { z } from 'zod'
import { createServerFn, createServerOnlyFn } from '@tanstack/react-start'
import { isValidTypeId } from '@quackback/ids'
import type {
  TicketId,
  TicketStatusId,
  TicketTypeId,
  TicketExternalLinkId,
  PrincipalId,
  TeamId,
  CompanyId,
  ConversationId,
  ConversationMessageId,
} from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  TICKET_TYPES,
  TICKET_STATUS_CATEGORIES,
  TICKET_STAGES,
  CONVERSATION_PRIORITIES,
} from '@/lib/shared/db-types'
import { validateTicketIntakeValues, coerceTicketTypeId, TICKET_SORTS } from '@/lib/shared/tickets'
import { TICKET_DUE_FILTERS } from '@/lib/shared/ticket-due'
import type {
  AssignTicketInput,
  TicketListFilter,
  TicketAssigneeFilter,
  BulkTicketAction,
} from '@/lib/server/domains/tickets'
import { requireAuth, policyActorFromAuth, assertPermission } from './auth-helpers'
import { assertConversationVisible } from '@/lib/server/domains/conversation/conversation-visibility'
import { HexColorFormatSchema, PageLimitMinOneSchema } from '@/lib/shared/schemas/taxonomy'
import type { ConversationAttachment } from '@/lib/shared/db-types'
import { ConflictError, ForbiddenError, ValidationError } from '@/lib/shared/errors'
import { conversationIdSchema } from '@/lib/server/domains/assistant/conversation-id.schema'
import {
  ticketAttachmentSchema,
  ticketDueAtWireSchema,
  createMyTicketSchema,
  ticketIdSchema,
  ticketColleaguesSchema,
  shareMyTicketSchema,
  removeMyTicketShareSchema,
  type CreateMyTicketInput,
  type ShareMyTicketInput,
} from '@/lib/shared/schemas/tickets'

const ticketTypeSchema = z.enum(TICKET_TYPES)
const statusCategorySchema = z.enum(TICKET_STATUS_CATEGORIES)
const stageSchema = z.enum(TICKET_STAGES)
const prioritySchema = z.enum(CONVERSATION_PRIORITIES)
const hexColor = HexColorFormatSchema

// ---------------------------------------------------------------------------
// Ticket CRUD + lifecycle
// ---------------------------------------------------------------------------

const listTicketsSchema = z.object({
  type: ticketTypeSchema.optional(),
  // The Phase 4 registry-type filter (the inbox tickets-branch type dropdown).
  ticketTypeId: z.string().optional(),
  statusCategory: statusCategorySchema.optional(),
  stage: stageSchema.optional(),
  assignee: z.string().optional(),
  teamId: z.string().optional(),
  requesterPrincipalId: z.string().optional(),
  companyId: z.string().optional(),
  // Only the tickets the caller watches.
  watching: z.boolean().optional(),
  search: z.string().optional(),
  sort: z.enum(TICKET_SORTS).optional(),
  // Due-date filter: overdue, due within 24 hours, or no due date.
  due: z.enum(TICKET_DUE_FILTERS).optional(),
  cursor: z.string().optional(),
  limit: PageLimitMinOneSchema,
})

export const listTicketsFn = createServerFn({ method: 'GET' })
  .validator(listTicketsSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { listTickets } = await import('@/lib/server/domains/tickets/ticket.service')

    // assignee is 'me' | 'unassigned' | a teammate principal id; a junk id is
    // dropped so it can never reach the uuid-backed query.
    const assignee: TicketAssigneeFilter | undefined =
      data.assignee === 'me' || data.assignee === 'unassigned'
        ? data.assignee
        : data.assignee && isValidTypeId(data.assignee, 'principal')
          ? (data.assignee as PrincipalId)
          : undefined

    const filter: TicketListFilter = {
      type: data.type,
      ticketTypeId: coerceTicketTypeId(data.ticketTypeId),
      statusCategory: data.statusCategory,
      stage: data.stage,
      assignee,
      teamId:
        data.teamId && isValidTypeId(data.teamId, 'team') ? (data.teamId as TeamId) : undefined,
      requesterPrincipalId:
        data.requesterPrincipalId && isValidTypeId(data.requesterPrincipalId, 'principal')
          ? (data.requesterPrincipalId as PrincipalId)
          : undefined,
      companyId:
        data.companyId && isValidTypeId(data.companyId, 'company')
          ? (data.companyId as CompanyId)
          : undefined,
      watcherPrincipalId: data.watching ? (ctx.principal.id as PrincipalId) : undefined,
      search: data.search,
      sort: data.sort,
      due: data.due,
      cursor:
        data.cursor && isValidTypeId(data.cursor, 'ticket') ? (data.cursor as TicketId) : undefined,
      limit: data.limit,
    }
    // Wire contract unchanged (bare array): `listTickets` now returns
    // `{ tickets, hasMore }`, but every current caller of this fn (the admin
    // ticket list, ticket-links picker, company activity) still expects the
    // old array shape. `hasMore` isn't surfaced here yet — pagination for this
    // surface lands with the unified inbox (§3.1), which reads `listTickets`
    // directly rather than through this fn.
    return (await listTickets(filter, actor)).tickets
  })

/** A ticket's detail. A ticket outside the caller's view is NotFound. */
export const getTicketFn = createServerFn({ method: 'GET' })
  .validator(z.object({ ticketId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { getTicketForActor } = await import('@/lib/server/domains/tickets/ticket.service')
    return getTicketForActor(data.ticketId as TicketId, actor)
  })

/**
 * The ticket's activity timeline (admin detail panel). Reads on TICKET_VIEW —
 * the same permission as reading the ticket — with `assertTicketVisible` as
 * the per-ticket visibility gate (unified inbox §2.5), so an agent who cannot
 * see the ticket gets NotFound, never its history.
 */
export const fetchTicketActivityFn = createServerFn({ method: 'GET' })
  .validator(z.object({ ticketId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { assertTicketVisible } = await import('@/lib/server/domains/tickets/ticket.service')
    await assertTicketVisible(data.ticketId as TicketId, actor)
    const { listTicketActivity } =
      await import('@/lib/server/domains/tickets/ticket-activity.service')
    return listTicketActivity(data.ticketId as TicketId)
  })

const createTicketSchema = z.object({
  // Optional since Phase 4: derivable from ticketTypeId (a mismatch is
  // rejected by the service); the column default stands when neither is given.
  type: ticketTypeSchema.optional(),
  // The Phase 4 registry type; drives the category derivation + dynamic fields.
  ticketTypeId: z.string().optional(),
  title: z.string().min(1).max(300),
  description: z.string().max(4000).optional(),
  // Empty is valid for an image/embed-only opening message; the service re-validates.
  descriptionJson: z.any().nullable().optional(),
  attachments: z.array(ticketAttachmentSchema).optional(),
  requesterPrincipalId: z.string().optional(),
  assigneePrincipalId: z.string().optional(),
  // The create-from-a-conversation flow passes the source conversation so the
  // ticket can inherit its assignee (the link itself is the separate
  // linkTicketToConversationFn step).
  conversationId: z.string().optional(),
  priority: prioritySchema.optional(),
  companyId: z.string().optional(),
  customAttributes: z.record(z.string(), z.unknown()).optional(),
  // The shared due date (ISO instant); the service checks the teammate window.
  dueAt: ticketDueAtWireSchema.optional(),
})

export const createTicketFn = createServerFn({ method: 'POST' })
  .validator(createTicketSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_CREATE })
    const actor = await policyActorFromAuth(ctx)
    const ticketTypeId = coerceTicketTypeId(data.ticketTypeId)

    // Phase 4: with a registry type chosen, the field answers are validated
    // into customAttributes against the type's form — the same shared
    // validator intake runs, with internal (customer-hidden) fields included
    // because the agent dialog renders the type's full field set. Without a
    // type the legacy passthrough stands.
    let customAttributes = data.customAttributes
    let category = data.type ?? 'customer'
    if (ticketTypeId) {
      const svc = await import('@/lib/server/domains/tickets/ticket-type.service')
      const type = await svc.getTicketType(ticketTypeId)
      category = type.category
      const result = validateTicketIntakeValues(type.fields, customAttributes ?? {}, {
        includeInternal: true,
      })
      if (!result.ok) {
        throw new ValidationError(
          'INVALID_TICKET_FIELDS',
          result.errors.map((e) => e.message).join('; ')
        )
      }
      customAttributes = Object.keys(result.values).length > 0 ? result.values : undefined
    }

    // The source conversation first: a hidden one is NotFound like a missing
    // one, so the answer never tells whether it already has a ticket.
    if (data.conversationId && isValidTypeId(data.conversationId, 'conversation')) {
      await assertConversationVisible(data.conversationId as ConversationId, actor)
    }

    // A conversation has at most one customer ticket. Refuse up front, before
    // a ticket exists, when it already has one, also one the caller cannot
    // open: the link step would refuse it and leave the new ticket orphaned.
    if (
      category === 'customer' &&
      data.conversationId &&
      isValidTypeId(data.conversationId, 'conversation')
    ) {
      const { hasCustomerTicketPair } = await import('@/lib/server/domains/inbox/inbox.query')
      if (await hasCustomerTicketPair(data.conversationId as ConversationId)) {
        throw new ConflictError('ALREADY_LINKED', 'This conversation already has a linked ticket')
      }
    }

    const { createTicket } = await import('@/lib/server/domains/tickets/ticket.service')
    return createTicket(
      {
        type: data.type,
        ticketTypeId,
        title: data.title,
        description: data.description,
        descriptionJson: data.descriptionJson ?? null,
        attachments: data.attachments as ConversationAttachment[] | undefined,
        requesterPrincipalId:
          data.requesterPrincipalId && isValidTypeId(data.requesterPrincipalId, 'principal')
            ? (data.requesterPrincipalId as PrincipalId)
            : undefined,
        assigneePrincipalId:
          data.assigneePrincipalId && isValidTypeId(data.assigneePrincipalId, 'principal')
            ? (data.assigneePrincipalId as PrincipalId)
            : undefined,
        sourceConversationId:
          data.conversationId && isValidTypeId(data.conversationId, 'conversation')
            ? (data.conversationId as ConversationId)
            : undefined,
        priority: data.priority,
        companyId:
          data.companyId && isValidTypeId(data.companyId, 'company')
            ? (data.companyId as CompanyId)
            : undefined,
        customAttributes,
        dueAt: data.dueAt ? new Date(data.dueAt) : undefined,
      },
      actor
    )
  })

export const setTicketStatusFn = createServerFn({ method: 'POST' })
  .validator(z.object({ ticketId: z.string(), statusId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_SET_STATUS })
    const actor = await policyActorFromAuth(ctx)
    const { setTicketStatus } = await import('@/lib/server/domains/tickets/ticket.service')
    return setTicketStatus(data.ticketId as TicketId, data.statusId as TicketStatusId, actor)
  })

export const assignTicketFn = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      ticketId: z.string(),
      assigneePrincipalId: z.string().nullable().optional(),
      assigneeTeamId: z.string().nullable().optional(),
    })
  )
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_ASSIGN })
    const actor = await policyActorFromAuth(ctx)
    const { assignTicket } = await import('@/lib/server/domains/tickets/ticket.service')

    // Preserve the null (clear) vs absent (leave as-is) distinction. 'me' resolves
    // to the caller; a malformed id is ignored so it never clears a side.
    const input: AssignTicketInput = {}
    if (data.assigneePrincipalId !== undefined) {
      if (data.assigneePrincipalId === null) input.assigneePrincipalId = null
      else if (data.assigneePrincipalId === 'me') input.assigneePrincipalId = ctx.principal.id
      else if (isValidTypeId(data.assigneePrincipalId, 'principal'))
        input.assigneePrincipalId = data.assigneePrincipalId as PrincipalId
    }
    if (data.assigneeTeamId !== undefined) {
      if (data.assigneeTeamId === null) input.assigneeTeamId = null
      else if (isValidTypeId(data.assigneeTeamId, 'team'))
        input.assigneeTeamId = data.assigneeTeamId as TeamId
    }
    return assignTicket(data.ticketId as TicketId, input, actor)
  })

export const setTicketPriorityFn = createServerFn({ method: 'POST' })
  .validator(z.object({ ticketId: z.string(), priority: prioritySchema }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_SET_STATUS })
    const actor = await policyActorFromAuth(ctx)
    const { setTicketPriority } = await import('@/lib/server/domains/tickets/ticket.service')
    return setTicketPriority(data.ticketId as TicketId, data.priority, actor)
  })

/**
 * Set, move or clear (`dueAt: null`) a ticket's shared due date. Gated on
 * ticket.set_status like priority; the service re-checks, validates the
 * teammate window and records the change.
 */
export const setTicketDueAtFn = createServerFn({ method: 'POST' })
  .validator(z.object({ ticketId: z.string(), dueAt: ticketDueAtWireSchema.nullable() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_SET_STATUS })
    const actor = await policyActorFromAuth(ctx)
    const { setTicketDueAt } = await import('@/lib/server/domains/tickets/ticket-due.service')
    return setTicketDueAt(
      data.ticketId as TicketId,
      data.dueAt ? new Date(data.dueAt) : null,
      actor
    )
  })

export const setTicketTitleFn = createServerFn({ method: 'POST' })
  .validator(z.object({ ticketId: z.string(), title: z.string().trim().min(1).max(300) }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_SET_STATUS })
    const actor = await policyActorFromAuth(ctx)
    const { setTicketTitle } = await import('@/lib/server/domains/tickets/ticket.service')
    return setTicketTitle(data.ticketId as TicketId, data.title, actor)
  })

// ---------------------------------------------------------------------------
// Bulk mutation (support platform §4.6, ticket axis — mirrors
// bulkUpdateConversationsFn's contract in functions/conversation.ts)
// ---------------------------------------------------------------------------

const bulkTicketActionSchema = z.discriminatedUnion('type', [
  // assignTo: 'me' = the acting agent, a principal id, or null to unassign.
  z.object({ type: z.literal('assign'), assignTo: z.string().nullable() }),
  z.object({ type: z.literal('assign_team'), teamId: z.string().nullable() }),
  z.object({ type: z.literal('priority'), priority: prioritySchema }),
  z.object({ type: z.literal('set_status'), statusId: z.string() }),
  // dueAt: an ISO instant, or null to clear the due date.
  z.object({ type: z.literal('set_due'), dueAt: ticketDueAtWireSchema.nullable() }),
])

/** Client-facing action shape (plain strings; the handler narrows to branded
 *  TypeIDs after validation) — what inbox callers build against. */
export type BulkTicketActionInput = z.infer<typeof bulkTicketActionSchema>

const bulkUpdateTicketsSchema = z.object({
  // Cap the batch so a single call can't fan out unbounded writes/publishes.
  ticketIds: z.array(z.string()).min(1).max(200),
  action: bulkTicketActionSchema,
})

/** Gate a bulk action on the SAME permission its single-ticket fn uses:
 *  (re)assignment mirrors assignTicketFn (ticket.assign); priority/status/due
 *  mirror the set-status fns — same split as the conversation bulk fn's
 *  `permissionForBulkAction`. */
function permissionForBulkTicketAction(type: BulkTicketActionInput['type']) {
  return type === 'assign' || type === 'assign_team'
    ? PERMISSIONS.TICKET_ASSIGN
    : PERMISSIONS.TICKET_SET_STATUS
}

/**
 * Apply one inbox action to many tickets in a single call (support platform
 * §4.6, ticket axis: assign, assign_team, priority, set_status, set_due). The required
 * permission depends on the action (assign vs status), so the gate is bare
 * and the per-action permission is asserted at runtime, mirroring
 * bulkUpdateConversationsFn. Unlike that fn (which loops the single-
 * conversation ops itself), the per-item loop + isolation here lives in the
 * domain-level `bulkUpdateTickets` (ticket.service.ts), which reuses the same
 * single-ticket ops (`assignTicket`/`setTicketPriority`/`setTicketStatus`/
 * `setTicketDueAt`) their individual server fns call — this fn only resolves input ('me',
 * team-id) and delegates.
 */
export const bulkUpdateTicketsFn = createServerFn({ method: 'POST' })
  .validator(bulkUpdateTicketsSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth()
    assertPermission(ctx, permissionForBulkTicketAction(data.action.type))
    const actor = await policyActorFromAuth(ctx)
    const { bulkUpdateTickets } = await import('@/lib/server/domains/tickets/ticket.service')

    const action = data.action
    const resolvedAction: BulkTicketAction = (() => {
      switch (action.type) {
        case 'assign': {
          const assignTo: PrincipalId | null =
            action.assignTo === 'me'
              ? ctx.principal.id
              : ((action.assignTo as PrincipalId | null) ?? null)
          return { type: 'assign', assignTo }
        }
        case 'assign_team':
          return { type: 'assign_team', teamId: (action.teamId as TeamId | null) ?? null }
        case 'priority':
          return { type: 'priority', priority: action.priority }
        case 'set_status':
          return { type: 'set_status', statusId: action.statusId as TicketStatusId }
        case 'set_due':
          return { type: 'set_due', dueAt: action.dueAt ? new Date(action.dueAt) : null }
      }
    })()

    return bulkUpdateTickets(data.ticketIds as TicketId[], resolvedAction, actor)
  })

// ---------------------------------------------------------------------------
// Tracker links (§4.9)
// ---------------------------------------------------------------------------

/** The links for a ticket detail: a tracker's linked customer tickets, or the
 *  tracker a customer ticket belongs to. Reads on TICKET_VIEW; a ticket
 *  outside the caller's view is NotFound. Linked tickets and a tracker the
 *  caller cannot see are left out: a tracker reports only how many more it
 *  tracks (`hiddenCount`), a customer ticket only that its tracker exists
 *  (`trackerHidden`). */
export const getTicketLinksFn = createServerFn({ method: 'GET' })
  .validator(z.object({ ticketId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { getTrackerForTicket, listLinkedTickets, ticketLinkContext } =
      await import('@/lib/server/domains/tickets/ticket-links.service')
    const ticketId = data.ticketId as TicketId
    const { type, hasExternalTrackers } = await ticketLinkContext(ticketId, actor)
    if (type === 'tracker') {
      const { items, hiddenCount } = await listLinkedTickets(ticketId, actor)
      return {
        hasExternalTrackers,
        tracker: null,
        trackerHidden: false,
        linked: items,
        hiddenCount,
      }
    }
    const { tracker, hidden } = await getTrackerForTicket(ticketId, actor)
    return { hasExternalTrackers, tracker, trackerHidden: hidden, linked: [], hiddenCount: 0 }
  })

export const linkTicketToTrackerFn = createServerFn({ method: 'POST' })
  .validator(z.object({ trackerTicketId: z.string(), ticketId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_ASSIGN })
    const actor = await policyActorFromAuth(ctx)
    const { linkTicketToTracker } =
      await import('@/lib/server/domains/tickets/ticket-links.service')
    await linkTicketToTracker(data.trackerTicketId as TicketId, data.ticketId as TicketId, actor)
    return { success: true }
  })

export const unlinkTicketFromTrackerFn = createServerFn({ method: 'POST' })
  .validator(z.object({ trackerTicketId: z.string(), ticketId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_ASSIGN })
    const actor = await policyActorFromAuth(ctx)
    const { unlinkTicketFromTracker } =
      await import('@/lib/server/domains/tickets/ticket-links.service')
    await unlinkTicketFromTracker(
      data.trackerTicketId as TicketId,
      data.ticketId as TicketId,
      actor
    )
    return { success: true }
  })

// ---------------------------------------------------------------------------
// External issue links (any tracker with the issues.parseRef capability)
// ---------------------------------------------------------------------------

/** A ticket's linked tracker issues, plus the connected trackers that support
 *  manual linking (drives the panel's per-tracker sections). Reads on
 *  TICKET_VIEW; a ticket outside the caller's view is NotFound. */
export const fetchTicketExternalLinksFn = createServerFn({ method: 'GET' })
  .validator(z.object({ ticketId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { assertTicketVisible } = await import('@/lib/server/domains/tickets/ticket.service')
    await assertTicketVisible(data.ticketId as TicketId, actor)
    const { listLinkableTrackers } = await import('@/lib/server/integrations/manual-links')
    const { listTicketExternalLinks } =
      await import('@/lib/server/domains/tickets/ticket-external-links.service')
    const [links, trackers] = await Promise.all([
      listTicketExternalLinks(data.ticketId as TicketId),
      listLinkableTrackers(),
    ])
    return { links, trackers }
  })

/** Link a ticket to an existing tracker issue by URL or provider shorthand.
 *  Gated on TICKET_ASSIGN, like the tracker links. */
export const linkTicketIssueFn = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      ticketId: z.string(),
      issue: z.string().trim().min(1).max(500),
      scope: z.string().max(200).optional(),
      integrationType: z.string().min(1).max(50).default('github'),
      /** For a tracker serving several repositories: the one the issue must belong to. */
      destinationId: z.string().max(100).optional(),
    })
  )
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_ASSIGN })
    const actor = await policyActorFromAuth(ctx)
    const { linkTicketToIssue } =
      await import('@/lib/server/domains/tickets/ticket-external-links.service')
    return linkTicketToIssue(
      data.ticketId as TicketId,
      data.issue,
      actor,
      data.integrationType,
      data.scope,
      data.destinationId
    )
  })

/** Create a NEW issue on a connected tracker from this ticket and link it.
 *  Gated on TICKET_ASSIGN — the same association-management gate as
 *  link/unlink. Capability-gated on the provider's issues.create. */
export const createTicketIssueFn = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      ticketId: z.string(),
      integrationType: z.string().min(1).max(50),
      title: z.string().trim().min(1).max(200).optional(),
      scope: z.string().max(200).optional(),
      /** For a tracker serving several repositories: where to create it (default: the default one). */
      destinationId: z.string().max(100).optional(),
    })
  )
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_ASSIGN })
    const actor = await policyActorFromAuth(ctx)
    const { createIssueForTicket } =
      await import('@/lib/server/domains/tickets/ticket-external-links.service')
    return createIssueForTicket(data.ticketId as TicketId, data.integrationType, actor, data)
  })

/** Resync a ticket with its linked issues: replies with no comment yet go
 *  out, the issues' comments not on the ticket yet come in (forward only;
 *  see ticket-sync.ts). Gated on TICKET_ASSIGN, like the links themselves;
 *  the ticket must be visible to the caller. */
export const syncTicketIntegrationsFn = createServerFn({ method: 'POST' })
  .validator(z.object({ ticketId: z.string().max(100) }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_ASSIGN })
    const actor = await policyActorFromAuth(ctx)
    const { syncTicketIntegrations } = await import('@/lib/server/integrations/ticket-sync')
    return syncTicketIntegrations(data.ticketId as TicketId, actor)
  })

/** Remove a ticket's tracker issue link. Gated on TICKET_ASSIGN. */
export const unlinkTicketIssueFn = createServerFn({ method: 'POST' })
  .validator(z.object({ ticketId: z.string(), linkId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_ASSIGN })
    const actor = await policyActorFromAuth(ctx)
    const { unlinkTicketIssue } =
      await import('@/lib/server/domains/tickets/ticket-external-links.service')
    await unlinkTicketIssue(data.ticketId as TicketId, data.linkId as TicketExternalLinkId, actor)
    return { success: true }
  })

/**
 * Link a freshly created ticket back to the conversation it came from (unified
 * inbox §M5's create-ticket flow, step 2 after createTicketFn). A customer
 * ticket links as the conversation's pair; any other type keeps the
 * conversation as provenance (the service owns that split).
 * Gated on ticket.create — same permission the create step itself required.
 */
export const linkTicketToConversationFn = createServerFn({ method: 'POST' })
  .validator(z.object({ ticketId: z.string(), conversationId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_CREATE })
    const actor = await policyActorFromAuth(ctx)
    const { linkTicketToConversation } =
      await import('@/lib/server/domains/tickets/ticket-conversation-link.service')
    await linkTicketToConversation(
      data.ticketId as TicketId,
      data.conversationId as ConversationId,
      actor
    )
    return { success: true }
  })

/**
 * Copilot auto-fill on conversion (convergence Phase 5,
 * scratchpad/convergence-design.md): the create-ticket dialog's "✨ Auto-fill"
 * affordance. Suggests values for the chosen type's fields + the ticket title
 * from the conversation's thread — SUGGESTION-ONLY: nothing is written here,
 * the returned values pre-fill the form marked "✨ suggested", and the ticket
 * persists only through the dialog's normal submit (createTicketFn). Two
 * validation gates keep a poisoned/hallucinated suggestion from persisting:
 * the service validates the model's output against the type's field schema
 * before returning it (wholesale — never a half-filled form), and
 * createTicketFn re-validates the same values into customAttributes on save.
 *
 * Gated on ticket.create — the same permission the dialog's create path
 * requires — plus conversation viewability, since the suggestion grounds on
 * the conversation's full thread, internal notes included. Returns
 * `{ unavailable: true }` (never throws) when AI is disabled/unconfigured,
 * the budget is exhausted, the thread is empty, or the structured-output
 * completion fails: the dialog maps that to the plain Phase-4 form with a
 * quiet note. Genuine client errors (an unknown type id) still throw.
 */
export const suggestTicketFieldValuesFn = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      conversationId: conversationIdSchema,
      ticketTypeId: z.string().refine((v) => isValidTypeId(v, 'ticket_type'), {
        message: 'Invalid ticket type ID format',
      }),
    })
  )
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_CREATE })
    const actor = await policyActorFromAuth(ctx)
    const conversationId = data.conversationId as ConversationId
    await assertConversationVisible(conversationId, actor)
    const { suggestTicketFieldValues } =
      await import('@/lib/server/domains/assistant/ticket-field-suggestion.service')
    return suggestTicketFieldValues(conversationId, data.ticketTypeId as TicketTypeId, actor)
  })

// ---------------------------------------------------------------------------
// Status management (settings UI)
// ---------------------------------------------------------------------------

/** Agents need the status list to set a ticket's status, so this reads on TICKET_VIEW. */
export const listTicketStatusesFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
  const { listTicketStatuses } = await import('@/lib/server/domains/tickets/ticket-status.service')
  return listTicketStatuses()
})

export const createTicketStatusFn = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      name: z.string().min(1).max(50),
      color: hexColor,
      category: statusCategorySchema,
      publicStage: stageSchema.nullable().optional(),
    })
  )
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.TICKET_MANAGE_TYPES })
    const { createTicketStatus } =
      await import('@/lib/server/domains/tickets/ticket-status.service')
    return createTicketStatus(data)
  })

export const updateTicketStatusFn = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      id: z.string(),
      name: z.string().min(1).max(50).optional(),
      color: hexColor.optional(),
      category: statusCategorySchema.optional(),
      publicStage: stageSchema.nullable().optional(),
      position: z.number().int().optional(),
    })
  )
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.TICKET_MANAGE_TYPES })
    const { updateTicketStatusEntity } =
      await import('@/lib/server/domains/tickets/ticket-status.service')
    const { id, ...patch } = data
    return updateTicketStatusEntity(id as TicketStatusId, patch)
  })

export const reorderTicketStatusesFn = createServerFn({ method: 'POST' })
  .validator(z.object({ orderedIds: z.array(z.string()).min(1) }))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.TICKET_MANAGE_TYPES })
    const { reorderTicketStatuses } =
      await import('@/lib/server/domains/tickets/ticket-status.service')
    await reorderTicketStatuses(data.orderedIds as TicketStatusId[])
    return { ok: true }
  })

export const deleteTicketStatusFn = createServerFn({ method: 'POST' })
  .validator(z.object({ id: z.string() }))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.TICKET_MANAGE_TYPES })
    const { softDeleteTicketStatus } =
      await import('@/lib/server/domains/tickets/ticket-status.service')
    await softDeleteTicketStatus(data.id as TicketStatusId)
    return { ok: true }
  })

// ---------------------------------------------------------------------------
// Stage labels + intake forms (settings UI)
// ---------------------------------------------------------------------------

export const getTicketStageLabelsFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
  const { getStageLabels } = await import('@/lib/server/domains/settings/settings.tickets')
  return getStageLabels()
})

export const setTicketStageLabelsFn = createServerFn({ method: 'POST' })
  .validator(
    z
      .object({
        received: z.string().trim().min(1).max(60),
        in_progress: z.string().trim().min(1).max(60),
        awaiting_requester: z.string().trim().min(1).max(60),
        resolved: z.string().trim().min(1).max(60),
      })
      .partial()
  )
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.TICKET_MANAGE_TYPES })
    const { setStageLabels } = await import('@/lib/server/domains/settings/settings.tickets')
    return setStageLabels(data)
  })

// ---------------------------------------------------------------------------
// Ticket thread messages (§4.2)
// ---------------------------------------------------------------------------

const sendTicketMessageSchema = z.object({
  ticketId: z.string(),
  // Empty is valid for an image/embed-only rich message; the service re-validates.
  content: z.string().default(''),
  contentJson: z.any().nullable().optional(),
  attachments: z.array(ticketAttachmentSchema).optional(),
  /** Tracker-only: also post the reply onto every customer ticket the tracker
   *  tracks. Ignored on non-tracker tickets. */
  replyAll: z.boolean().optional(),
})

export const sendTicketMessageFn = createServerFn({ method: 'POST' })
  .validator(
    sendTicketMessageSchema.extend({
      // The composer's id for this send, repeated when it sends the same draft
      // again after a failure, so a reply that was stored is not stored twice.
      attemptId: z.uuid().optional(),
    })
  )
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_REPLY })
    const actor = await policyActorFromAuth(ctx)
    const { sendTicketMessage } =
      await import('@/lib/server/domains/tickets/ticket-message.service')
    return sendTicketMessage(actor, {
      ticketId: data.ticketId as TicketId,
      content: data.content,
      contentJson: data.contentJson ?? null,
      attachments: data.attachments as ConversationAttachment[] | undefined,
      replyAll: data.replyAll,
      attemptId: data.attemptId,
    })
  })

const addTicketNoteSchema = sendTicketMessageSchema.extend({
  /** The author's per-note ask to carry a copy onto the conversations this
   *  ticket was opened from. Ticket-only is the default — an omitted field is
   *  a note that goes nowhere else. */
  shareWithConversation: z.boolean().optional(),
})

export const addTicketNoteFn = createServerFn({ method: 'POST' })
  .validator(addTicketNoteSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_NOTE })
    const actor = await policyActorFromAuth(ctx)
    const { addTicketNote } = await import('@/lib/server/domains/tickets/ticket-message.service')
    return addTicketNote(actor, {
      ticketId: data.ticketId as TicketId,
      content: data.content,
      contentJson: data.contentJson ?? null,
      attachments: data.attachments as ConversationAttachment[] | undefined,
      shareWithConversation: data.shareWithConversation,
    })
  })

/** How many conversations this ticket was opened FROM (its provenance links) —
 *  the only thing the note composer needs to know to decide whether sharing a
 *  note is even on offer. The pair link is not one of them: a customer ticket
 *  and its conversation are one thread already. Reads on TICKET_VIEW; a
 *  ticket outside the caller's view is NotFound. */
export const getTicketProvenanceConversationsFn = createServerFn({ method: 'GET' })
  .validator(z.object({ ticketId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { assertTicketVisible } = await import('@/lib/server/domains/tickets/ticket.service')
    await assertTicketVisible(data.ticketId as TicketId, actor)
    const { resolveProvenanceConversationIds } =
      await import('@/lib/server/domains/tickets/ticket-conversation-link.service')
    const ids = await resolveProvenanceConversationIds(data.ticketId as TicketId)
    return { count: ids.length }
  })

/**
 * A page of a ticket's thread for the agent inbox, internal notes included,
 * enriched with the viewer's reactions and flags. Agent-only: a ticket outside
 * the caller's view is NotFound, and a requester reads their thread through
 * the conversation they share with the team, never this function.
 */
export const listTicketMessagesFn = createServerFn({ method: 'GET' })
  .validator(z.object({ ticketId: z.string(), before: z.string().optional() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { assertTicketVisible } = await import('@/lib/server/domains/tickets/ticket.service')
    await assertTicketVisible(data.ticketId as TicketId, actor)
    const { listTicketMessagesForAgent } =
      await import('@/lib/server/domains/tickets/ticket-message.service')
    return listTicketMessagesForAgent(data.ticketId as TicketId, ctx.principal.id as PrincipalId, {
      before: data.before,
      includeInternal: true,
    })
  })

const markTicketUnreadFromMessageSchema = z.object({
  ticketId: z.string(),
  messageId: z.string(),
})

/** Agent action: mark a ticket unread starting at a specific message ("mark
 *  unread from here"), the ticket-thread sibling of
 *  `markConversationUnreadFromMessageFn` (unified inbox §2.5). Ticket
 *  visibility is enforced inside `markTicketUnreadFromMessage` itself. */
export const markTicketUnreadFromMessageFn = createServerFn({ method: 'POST' })
  .validator(markTicketUnreadFromMessageSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { markTicketUnreadFromMessage } =
      await import('@/lib/server/domains/tickets/ticket-unread.service')
    await markTicketUnreadFromMessage(
      data.ticketId as TicketId,
      data.messageId as ConversationMessageId,
      actor
    )
    return { ok: true }
  })

/** Agent action: mark a ticket read (opening/viewing its thread) — distinct
 *  from `markTicketUnreadFromMessageFn` above, and with no prior server fn at
 *  all. Ticket-visibility-gated so a `ticket.view`-holding agent can only mark
 *  read a ticket they can actually see, matching `ticketFilter`. CONVERGENCE
 *  PHASE 2: on a linked pair this writes the CONVERSATION's agent watermark
 *  (read-through — see markTicketReadForAgent's doc). */
export const markTicketReadFn = createServerFn({ method: 'POST' })
  .validator(z.object({ ticketId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { assertTicketVisible } = await import('@/lib/server/domains/tickets/ticket.service')
    await assertTicketVisible(data.ticketId as TicketId, actor)
    const { markTicketReadForAgent } =
      await import('@/lib/server/domains/tickets/ticket-unread.service')
    await markTicketReadForAgent(data.ticketId as TicketId, actor)
    return { ok: true }
  })

/**
 * Export a ticket as a markdown transcript (agent-only — includes internal
 * notes). Pages the full thread oldest-first and renders it with the shared
 * transcript renderer. Returns the file body for the client to download. A
 * ticket outside the caller's view is NotFound.
 */
export const exportTicketTranscriptFn = createServerFn({ method: 'GET' })
  .validator(z.object({ ticketId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
    const { isTeamMember } = await import('@/lib/shared/roles')
    if (!isTeamMember(ctx.principal.role)) {
      throw new ForbiddenError('FORBIDDEN', 'Only team members can export a transcript')
    }
    const actor = await policyActorFromAuth(ctx)
    const ticketId = data.ticketId as TicketId
    const { getTicketForActor } = await import('@/lib/server/domains/tickets/ticket.service')
    const ticket = await getTicketForActor(ticketId, actor)
    const { listTicketMessages } =
      await import('@/lib/server/domains/tickets/ticket-message.service')

    // Assemble the full thread oldest-first. listTicketMessages carries no
    // nextCursor, so the oldest message of each (oldest-first) page is the
    // before-cursor for the next, older page. Bounded loop.
    const all: Awaited<ReturnType<typeof listTicketMessages>>['messages'] = []
    let before: string | undefined
    for (let i = 0; i < 500; i++) {
      const page = await listTicketMessages(ticketId, { includeInternal: true, before })
      all.unshift(...page.messages)
      if (!page.hasMore || page.messages.length === 0) break
      before = page.messages[0].id
    }

    const { renderConversationTranscript } =
      await import('@/lib/server/domains/conversation/conversation.transcript')
    const content = renderConversationTranscript(
      {
        id: ticketId,
        heading: `Ticket ${ticket.reference}`,
        subject: ticket.title,
        status: ticket.status.name,
        createdAt: ticket.createdAt,
      },
      all
    )
    return { filename: `ticket-${ticket.number}.md`, content, mimeType: 'text/markdown' }
  })

// ---------------------------------------------------------------------------
// Requester-facing — the requester's own-ticket create (workflow
// send_ticket_form block) plus converged Messages surface support reads (the
// ticket header card on the shared thread) and the watch bell below. No
// `ticket.*` permission: everything requester-reachable gates on ownership in
// requester.service. Replies ride the conversation send path.
// ---------------------------------------------------------------------------

/**
 * The workspace's requester-facing stage labels (customized via ticket
 * settings) for the portal ticket StageTracker — the same `getStageLabels()`
 * the stage chips and emails already read (B19: the tracker hardcoded the
 * DEFAULT labels while chips/emails used the customized ones). Gated only on
 * a signed-in principal: the labels are customer-visible content the
 * requester already sees on their own tickets' chips, so there is no
 * ownership dimension to enforce (unlike the agent-gated
 * `getTicketStageLabelsFn`, which reads on `ticket.view`).
 */
export const runGetMyTicketStageLabels = createServerOnlyFn(
  async function runGetMyTicketStageLabels(_ctx: Awaited<ReturnType<typeof requireAuth>>) {
    const { getStageLabels } = await import('@/lib/server/domains/settings/settings.tickets')
    return getStageLabels()
  }
)

export const getMyTicketStageLabelsFn = createServerFn({ method: 'GET' }).handler(async () => {
  return runGetMyTicketStageLabels(await requireAuth())
})

/**
 * The intake types + their customer-visible fields (convergence Phase 4's
 * registry read). The ticket header card resolves a ticket's stored intake
 * answers back to their field labels through this. Read shape only — any
 * signed-in requester while the support-tickets flag is on.
 */
export const runGetMyTicketForm = createServerOnlyFn(async function runGetMyTicketForm(
  _ctx: Awaited<ReturnType<typeof requireAuth>>
) {
  const { isSupportTicketsEnabled } = await import('@/lib/server/domains/settings/settings.support')
  if (!(await isSupportTicketsEnabled())) {
    throw new ForbiddenError('FORBIDDEN', 'Tickets are not available')
  }
  const svc = await import('@/lib/server/domains/tickets/ticket-type-intake.service')
  const types = await svc.listIntakeTypes()
  return { types: types.map((t) => svc.ticketTypeToIntakeDTO(t)) }
})

export const getMyTicketFormFn = createServerFn({ method: 'GET' }).handler(async () => {
  return runGetMyTicketForm(await requireAuth())
})

const searchSchema = z.object({
  query: z.string(),
  limit: z.number().int().min(1).max(50).optional(),
})

/** Admin ticket search (agent audience, scoped by ticketFilter). */
export const searchTicketsFn = createServerFn({ method: 'GET' })
  .validator(searchSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { searchTickets } = await import('@/lib/server/domains/tickets/ticket-search.service')
    return searchTickets(actor, { query: data.query, audience: 'agent', limit: data.limit })
  })

// ---------------------------------------------------------------------------
// Ticket watchers (subscriptions). Agent side gates on TICKET_VIEW +
// assertTicketVisible (watching is a read-side self-action — same visibility
// as reading the ticket); managing OTHER watchers gates on TICKET_ASSIGN, the
// established "manage this ticket's associations" permission. The rules live
// in ticket-watchers.service, shared with the REST API and the MCP tools.
// Requester side is ownership-gated in requester.service, mirroring the fns
// above.
// ---------------------------------------------------------------------------

/** The caller's principal id, or refuse — watch state is per-principal. */
function requireSelfPrincipal(actor: { principalId: PrincipalId | null }): PrincipalId {
  if (!actor.principalId) throw new ForbiddenError('FORBIDDEN', 'You must be signed in')
  return actor.principalId
}

export const getTicketWatchStatusFn = createServerFn({ method: 'GET' })
  .validator(z.object({ ticketId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { assertTicketVisible } = await import('@/lib/server/domains/tickets/ticket.service')
    await assertTicketVisible(data.ticketId as TicketId, actor)
    const { getTicketWatchStatus } =
      await import('@/lib/server/domains/tickets/ticket-subscription.service')
    return getTicketWatchStatus(requireSelfPrincipal(actor), data.ticketId as TicketId)
  })

export const watchTicketFn = createServerFn({ method: 'POST' })
  .validator(z.object({ ticketId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { watchTicketForSelf } =
      await import('@/lib/server/domains/tickets/ticket-watchers.service')
    await watchTicketForSelf(data.ticketId as TicketId, actor)
  })

export const unwatchTicketFn = createServerFn({ method: 'POST' })
  .validator(z.object({ ticketId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { unwatchTicketForSelf } =
      await import('@/lib/server/domains/tickets/ticket-watchers.service')
    await unwatchTicketForSelf(data.ticketId as TicketId, actor)
  })

export const muteTicketFn = createServerFn({ method: 'POST' })
  .validator(z.object({ ticketId: z.string(), days: z.number().int().min(1).max(30).default(7) }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { assertTicketVisible } = await import('@/lib/server/domains/tickets/ticket.service')
    await assertTicketVisible(data.ticketId as TicketId, actor)
    const { muteTicket } = await import('@/lib/server/domains/tickets/ticket-subscription.service')
    const until = new Date(Date.now() + data.days * 24 * 60 * 60 * 1000)
    await muteTicket(requireSelfPrincipal(actor), data.ticketId as TicketId, until)
  })

export const unmuteTicketFn = createServerFn({ method: 'POST' })
  .validator(z.object({ ticketId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { assertTicketVisible } = await import('@/lib/server/domains/tickets/ticket.service')
    await assertTicketVisible(data.ticketId as TicketId, actor)
    const { unmuteTicket } =
      await import('@/lib/server/domains/tickets/ticket-subscription.service')
    await unmuteTicket(requireSelfPrincipal(actor), data.ticketId as TicketId)
  })

export const listTicketWatchersFn = createServerFn({ method: 'GET' })
  .validator(z.object({ ticketId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { listWatchersOfTicket } =
      await import('@/lib/server/domains/tickets/ticket-watchers.service')
    return listWatchersOfTicket(data.ticketId as TicketId, actor)
  })

/** The teammates the watcher picker offers, each marked with whether the
 *  ticket is visible to them (a teammate who can't see it can't be added). */
export const listTicketWatcherCandidatesFn = createServerFn({ method: 'GET' })
  .validator(z.object({ ticketId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_ASSIGN })
    const actor = await policyActorFromAuth(ctx)
    const { listTicketWatcherCandidates } =
      await import('@/lib/server/domains/tickets/ticket-watchers.service')
    return listTicketWatcherCandidates(data.ticketId as TicketId, actor)
  })

export const adminAddTicketWatcherFn = createServerFn({ method: 'POST' })
  .validator(z.object({ ticketId: z.string(), principalId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_ASSIGN })
    const actor = await policyActorFromAuth(ctx)
    const { addTicketWatcher } =
      await import('@/lib/server/domains/tickets/ticket-watchers.service')
    await addTicketWatcher(data.ticketId as TicketId, data.principalId as PrincipalId, actor)
  })

export const adminRemoveTicketWatcherFn = createServerFn({ method: 'POST' })
  .validator(z.object({ ticketId: z.string(), principalId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_ASSIGN })
    const actor = await policyActorFromAuth(ctx)
    const { removeTicketWatcher } =
      await import('@/lib/server/domains/tickets/ticket-watchers.service')
    await removeTicketWatcher(data.ticketId as TicketId, data.principalId as PrincipalId, actor)
  })

// Requester side (portal): ownership-gated in requester.service, flag-gated
// here like createMyTicketFn.

async function requireSupportTicketsEnabled(): Promise<void> {
  const { isSupportTicketsEnabled } = await import('@/lib/server/domains/settings/settings.support')
  if (!(await isSupportTicketsEnabled())) {
    throw new ForbiddenError('FORBIDDEN', 'Tickets are not available')
  }
}

export const runGetMyTicketWatchStatus = createServerOnlyFn(
  async function runGetMyTicketWatchStatus(
    ctx: Awaited<ReturnType<typeof requireAuth>>,
    data: { ticketId: string }
  ) {
    await requireSupportTicketsEnabled()
    const actor = await policyActorFromAuth(ctx)
    const { getMyTicketWatchStatus } =
      await import('@/lib/server/domains/tickets/requester.service')
    return getMyTicketWatchStatus(actor, data.ticketId as TicketId)
  }
)

export const getMyTicketWatchStatusFn = createServerFn({ method: 'GET' })
  .validator(z.object({ ticketId: z.string() }))
  .handler(async ({ data }) => {
    return runGetMyTicketWatchStatus(await requireAuth(), data)
  })

/**
 * The requester's ticket linked to one of their conversations (the converged
 * Messages thread's header card). Distinct from getMyConversationFn's inline
 * `linkedTicket` so the thread can refresh just the header when a ticket
 * system event (creation, stage crossing) lands on the stream. Null when no
 * pair exists — callers render no header, so this is a value, not an error.
 */
export const runGetConversationLinkedTicket = createServerOnlyFn(
  async function runGetConversationLinkedTicket(
    ctx: Awaited<ReturnType<typeof requireAuth>>,
    data: { conversationId: string }
  ) {
    // Graceful null (not Forbidden) when tickets are off: the caller is
    // refreshing a header that may simply no longer apply.
    const { isSupportTicketsEnabled } =
      await import('@/lib/server/domains/settings/settings.support')
    if (!(await isSupportTicketsEnabled())) return null
    // The requester's own ticket, or one shared with the caller.
    const { getCustomerTicketForConversation } =
      await import('@/lib/server/domains/tickets/customer-ticket-sharing.service')
    const linked = await getCustomerTicketForConversation(
      data.conversationId as ConversationId,
      ctx.principal.id
    )
    return linked?.ticket ?? null
  }
)

export const getConversationLinkedTicketFn = createServerFn({ method: 'GET' })
  .validator(z.object({ conversationId: z.string() }))
  .handler(async ({ data }) => {
    return runGetConversationLinkedTicket(await requireAuth(), data)
  })

/**
 * The requester's own customer tickets with their current public stage (the
 * widget Tickets tab). Ownership-scoped in requester.service; flag-gated here
 * like the other requester reads.
 */
export const runGetMyTickets = createServerOnlyFn(async function runGetMyTickets(
  ctx: Awaited<ReturnType<typeof requireAuth>>
) {
  await requireSupportTicketsEnabled()
  const { listMyTicketSummaries } = await import('@/lib/server/domains/tickets/requester.service')
  return { tickets: await listMyTicketSummaries(ctx.principal.id) }
})

export const getMyTicketsFn = createServerFn({ method: 'GET' }).handler(async () => {
  return runGetMyTickets(await requireAuth())
})

/**
 * The requester opens their own customer ticket (workflow send_ticket_form).
 * Flag-gated like the other requester fns. Two identity tiers: a verified
 * principal files directly; an anonymous principal must already carry a
 * captured contact email or supply a plausible one here, captured
 * overwrite-once — the service enforces the same contact-channel guard.
 */
export const runCreateMyTicket = createServerOnlyFn(async function runCreateMyTicket(
  ctx: Awaited<ReturnType<typeof requireAuth>>,
  data: CreateMyTicketInput
) {
  await requireSupportTicketsEnabled()
  const actor = await policyActorFromAuth(ctx)

  // Capture the supplied email onto the (anonymous) principal first —
  // overwrite-once, so it never replaces an address already on file. The
  // service guard then finds a contact channel and lets the create through.
  if (actor.principalType === 'anonymous' && data.email && actor.principalId) {
    const { captureRequesterEmail, isPlausibleContactEmail } =
      await import('@/lib/server/domains/tickets/requester.service')
    if (isPlausibleContactEmail(data.email)) {
      await captureRequesterEmail(actor.principalId, data.email)
    }
  }

  // Resolve the type (explicit or the intake default) and validate the
  // submitted answers server-side against its customer form (client inline
  // validation and this share the one validator, so they can't drift). Keys
  // not on the form or not visibleToCustomer are dropped.
  const svc = await import('@/lib/server/domains/tickets/ticket-type-intake.service')
  const intake = await svc.resolveIntakeCreate(data.ticketTypeId, data.fieldValues)

  const { createMyTicket } = await import('@/lib/server/domains/tickets/requester.service')
  return createMyTicket(actor, {
    title: data.title,
    description: data.description,
    descriptionJson: data.descriptionJson ?? null,
    attachments: data.attachments as ConversationAttachment[] | undefined,
    ticketTypeId: intake.ticketTypeId,
    customAttributes: intake.customAttributes,
    // The customer's proposed "Needed by" date. The ticket form block's
    // askDueDate toggle only decides whether the field is SHOWN; it is not a
    // security boundary — any requester may propose one, and createTicketCore
    // holds it to the customer window (no past dates, at most two years out).
    dueAt: data.dueAt ? new Date(data.dueAt) : undefined,
  })
})

export const createMyTicketFn = createServerFn({ method: 'POST' })
  .validator(createMyTicketSchema)
  .handler(async ({ data }) => {
    return runCreateMyTicket(await requireAuth(), data)
  })

export const runWatchMyTicket = createServerOnlyFn(async function runWatchMyTicket(
  ctx: Awaited<ReturnType<typeof requireAuth>>,
  data: { ticketId: string }
) {
  await requireSupportTicketsEnabled()
  const actor = await policyActorFromAuth(ctx)
  const { watchMyTicket } = await import('@/lib/server/domains/tickets/requester.service')
  await watchMyTicket(actor, data.ticketId as TicketId)
})

export const watchMyTicketFn = createServerFn({ method: 'POST' })
  .validator(z.object({ ticketId: z.string() }))
  .handler(async ({ data }) => {
    return runWatchMyTicket(await requireAuth(), data)
  })

export const runUnwatchMyTicket = createServerOnlyFn(async function runUnwatchMyTicket(
  ctx: Awaited<ReturnType<typeof requireAuth>>,
  data: { ticketId: string }
) {
  await requireSupportTicketsEnabled()
  const actor = await policyActorFromAuth(ctx)
  const { unwatchMyTicket } = await import('@/lib/server/domains/tickets/requester.service')
  await unwatchMyTicket(actor, data.ticketId as TicketId)
})

export const unwatchMyTicketFn = createServerFn({ method: 'POST' })
  .validator(z.object({ ticketId: z.string() }))
  .handler(async ({ data }) => {
    return runUnwatchMyTicket(await requireAuth(), data)
  })

// ---------------------------------------------------------------------------
// Sharing, customer side (ticket-sharing.service): who is on a ticket the
// caller can see, the colleagues the requester may share it with, sharing,
// and taking someone off (yourself, to leave). Ownership- or share-gated in
// the service, flag-gated here like the other requester fns.
// ---------------------------------------------------------------------------

export const runGetMyTicketSharing = createServerOnlyFn(async function runGetMyTicketSharing(
  ctx: Awaited<ReturnType<typeof requireAuth>>,
  data: { ticketId: string }
) {
  await requireSupportTicketsEnabled()
  const actor = await policyActorFromAuth(ctx)
  const { getTicketSharing } =
    await import('@/lib/server/domains/tickets/customer-ticket-sharing.service')
  return getTicketSharing(actor, data.ticketId as TicketId)
})

export const getMyTicketSharingFn = createServerFn({ method: 'GET' })
  .validator(ticketIdSchema)
  .handler(async ({ data }) => {
    return runGetMyTicketSharing(await requireAuth(), data)
  })

export const runListMyTicketColleagues = createServerOnlyFn(
  async function runListMyTicketColleagues(
    ctx: Awaited<ReturnType<typeof requireAuth>>,
    data: { ticketId: string; query?: string }
  ) {
    await requireSupportTicketsEnabled()
    const actor = await policyActorFromAuth(ctx)
    const { listShareableColleagues } =
      await import('@/lib/server/domains/tickets/customer-ticket-sharing.service')
    return {
      colleagues: await listShareableColleagues(actor, data.ticketId as TicketId, data.query),
    }
  }
)

export const listMyTicketColleaguesFn = createServerFn({ method: 'GET' })
  .validator(ticketColleaguesSchema)
  .handler(async ({ data }) => {
    return runListMyTicketColleagues(await requireAuth(), data)
  })

export const runShareMyTicket = createServerOnlyFn(async function runShareMyTicket(
  ctx: Awaited<ReturnType<typeof requireAuth>>,
  data: ShareMyTicketInput
) {
  await requireSupportTicketsEnabled()
  const actor = await policyActorFromAuth(ctx)
  const { shareTicketWithColleague } =
    await import('@/lib/server/domains/tickets/customer-ticket-sharing.service')
  const target = data.principalId
    ? { principalId: data.principalId as PrincipalId }
    : { email: data.email ?? '' }
  return shareTicketWithColleague(actor, data.ticketId as TicketId, target, {
    actorDisplayName: ctx.user.name,
  })
})

export const shareMyTicketFn = createServerFn({ method: 'POST' })
  .validator(shareMyTicketSchema)
  .handler(async ({ data }) => {
    return runShareMyTicket(await requireAuth(), data)
  })

export const runRemoveMyTicketShare = createServerOnlyFn(async function runRemoveMyTicketShare(
  ctx: Awaited<ReturnType<typeof requireAuth>>,
  data: { ticketId: string; principalId: string }
) {
  await requireSupportTicketsEnabled()
  const actor = await policyActorFromAuth(ctx)
  const { removeTicketShare } =
    await import('@/lib/server/domains/tickets/customer-ticket-sharing.service')
  return removeTicketShare(actor, data.ticketId as TicketId, data.principalId as PrincipalId, {
    actorDisplayName: ctx.user.name,
  })
})

export const removeMyTicketShareFn = createServerFn({ method: 'POST' })
  .validator(removeMyTicketShareSchema)
  .handler(async ({ data }) => {
    return runRemoveMyTicketShare(await requireAuth(), data)
  })

// Sharing, team side: the customers a ticket is shared with, and sharing by
// email (ticket.reply on a ticket the caller can see, enforced in the service).

export const listTicketParticipantsFn = createServerFn({ method: 'GET' })
  .validator(ticketIdSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { listTicketParticipants } =
      await import('@/lib/server/domains/tickets/ticket-sharing.service')
    return { participants: await listTicketParticipants(data.ticketId as TicketId, actor) }
  })

export const addTicketParticipantFn = createServerFn({ method: 'POST' })
  .validator(z.object({ ticketId: z.string(), email: z.string().email().max(320) }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_REPLY })
    const actor = await policyActorFromAuth(ctx)
    const { addTicketParticipantByEmail } =
      await import('@/lib/server/domains/tickets/ticket-sharing.service')
    return addTicketParticipantByEmail(data.ticketId as TicketId, data.email, actor, {
      actorDisplayName: ctx.user.name,
    })
  })

export const removeTicketParticipantFn = createServerFn({ method: 'POST' })
  .validator(z.object({ ticketId: z.string(), principalId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_REPLY })
    const actor = await policyActorFromAuth(ctx)
    const { removeTicketParticipant } =
      await import('@/lib/server/domains/tickets/ticket-sharing.service')
    return removeTicketParticipant(
      data.ticketId as TicketId,
      data.principalId as PrincipalId,
      actor,
      {
        actorDisplayName: ctx.user.name,
      }
    )
  })

export const searchTicketIssuesFn = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      ticketId: z.string(),
      integrationType: z.string().min(1).max(50),
      query: z.string().trim().min(1).max(160),
      scope: z.string().max(200),
    })
  )
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_ASSIGN })
    const actor = await policyActorFromAuth(ctx)
    const { assertTicketVisible } = await import('@/lib/server/domains/tickets/ticket.service')
    await assertTicketVisible(data.ticketId as TicketId, actor)
    const { syncSourceForActor } = await import('@/lib/server/integrations/sync/eligibility')
    const { isFeaturePaused } = await import('@/lib/server/domains/plan-limits/plan-limits.service')
    if (
      (await isFeaturePaused('integrations')) ||
      !(await syncSourceForActor({ sourceType: 'ticket', sourceId: data.ticketId }, actor))
    )
      return []
    const { searchTracker } = await import('@/lib/server/integrations/manual-links')
    return searchTracker(data.integrationType, data.query, data.scope)
  })
