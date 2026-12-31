/**
 * Server functions for the unified inbox union endpoint
 * (UNIFIED-INBOX-SPEC.md §3.1): the merged conversation+ticket list and its
 * nav-badge counts. Both gate on `requireAuth()` (any valid principal —
 * proves authentication, not team membership) plus a handler-level either-or
 * check (`conversation.view`/`view_all` OR `ticket.view`/`view_all`), since
 * `requireAuth({ permission })` only accepts a single permission. The domain
 * service is dynamically imported so it never reaches the client bundle.
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import { isValidTypeId } from '@quackback/ids'
import type {
  ConversationTagId,
  PrincipalId,
  TeamId,
  CompanyId,
  ConversationId,
} from '@quackback/ids'
import {
  TICKET_TYPES,
  TICKET_STAGES,
  TICKET_STATUS_CATEGORIES,
  CONVERSATION_PRIORITIES,
} from '@/lib/shared/db-types'
import {
  fieldSortSchema,
  conversationAttributeFilterSchema,
  ticketFieldFilterSchema,
  MAX_VIEW_RULES,
} from '@/lib/shared/conversation/views'
import { INBOX_TRIAGE_FACETS } from '@/lib/shared/inbox/items'
import { coerceTicketTypeId } from '@/lib/shared/tickets'
import { PageLimitMinOneSchema } from '@/lib/shared/schemas/taxonomy'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ForbiddenError } from '@/lib/shared/errors'
import { requireAuth, policyActorFromAuth } from './auth-helpers'
import { requireVisibleConversation } from './conversation-access'
import { inboxChannelFilterSchema } from '@/lib/shared/channels/inbox-filter'

const ticketTypeSchema = z.enum(TICKET_TYPES)
const ticketStageSchema = z.enum(TICKET_STAGES)
const prioritySchema = z.enum(CONVERSATION_PRIORITIES)
const inboxSortSchema = z.enum([
  'recent',
  'oldest',
  'created',
  'priority',
  'sla',
  'waiting',
  'relevance',
])

const inboxListInput = z.object({
  facet: z.enum(INBOX_TRIAGE_FACETS),
  kinds: z
    .array(z.enum(['conversation', 'ticket']))
    .min(1)
    .max(2)
    .optional(),
  ticketType: ticketTypeSchema.optional(),
  /** The Phase 4 registry-type filter (the tickets-branch type dropdown);
   *  validated to a `ticket_type` TypeID in the handler. */
  ticketTypeId: z.string().optional(),
  /** A saved view's `ticket_stage` rule (unified inbox §2.8); no chip sets
   *  this directly. */
  ticketStage: ticketStageSchema.optional(),
  ticketStatusCategory: z.enum(TICKET_STATUS_CATEGORIES).optional(),
  tagIds: z
    .array(
      z
        .string()
        .max(64)
        .refine((id) => isValidTypeId(id, 'conversation_tag'))
    )
    .min(1)
    .max(MAX_VIEW_RULES)
    .optional(),
  source: z.string().min(1).max(32).optional(),
  waitingOnly: z.boolean().optional(),
  ticketFieldFilters: z.array(ticketFieldFilterSchema).min(1).max(MAX_VIEW_RULES).optional(),
  attributeFilters: z
    .array(conversationAttributeFilterSchema)
    .min(1)
    .max(MAX_VIEW_RULES)
    .optional(),
  /** Convergence alias semantics: restrict the conversation branch to pair
   *  conversations (the Tickets-section customer-category scopes). */
  linkedPairsOnly: z.boolean().optional(),
  priority: prioritySchema.optional(),
  search: z.string().optional(),
  /** 'me' | 'unassigned' | a teammate principal id; validated in the handler
   *  (mirrors listTicketsFn/listConversationsFn's assignee handling). */
  assignee: z.string().optional(),
  teamId: z.string().optional(),
  companyId: z.string().optional(),
  fieldSort: fieldSortSchema.optional(),
  sort: inboxSortSchema.optional(),
  limit: PageLimitMinOneSchema,
  cursor: z.string().optional(),
  channel: inboxChannelFilterSchema.optional(),
  /** The Mentions view: threads whose internal notes @-mention the requesting
   *  teammate. A flag, never a principal id: whose mentions are listed is
   *  resolved from auth, so no one can read who mentioned whom. */
  mentions: z.boolean().optional(),
})

// Tags and attributes share the same rule budget in the saved view.
export const listInboxItemsSchema = inboxListInput.refine(
  ({ tagIds, attributeFilters, ticketFieldFilters, source, waitingOnly, ticketStatusCategory }) =>
    (tagIds?.length ?? 0) +
      (attributeFilters?.length ?? 0) +
      (ticketFieldFilters?.length ?? 0) +
      [source, waitingOnly, ticketStatusCategory].filter(Boolean).length <=
    MAX_VIEW_RULES
)

/** The unified inbox list (union of conversations + tickets, RBAC-scoped
 *  per-branch). See inbox.query.ts's `listInboxItems` for the merge contract. */
export const listInboxItemsFn = createServerFn({ method: 'GET' })
  .validator(listInboxItemsSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth()
    const actor = await policyActorFromAuth(ctx)
    const { canViewInboxAtAll, listInboxItems } =
      await import('@/lib/server/domains/inbox/inbox.query')
    if (!canViewInboxAtAll(actor)) {
      throw new ForbiddenError('FORBIDDEN', 'You cannot view the inbox')
    }

    // assignee is 'me' | 'unassigned' | a teammate principal id. A junk value
    // is dropped so it can never reach the uuid-backed queries.
    const assignee =
      data.assignee === 'me' || data.assignee === 'unassigned'
        ? data.assignee
        : data.assignee && isValidTypeId(data.assignee, 'principal')
          ? (data.assignee as PrincipalId)
          : undefined

    return listInboxItems(actor, {
      facet: data.facet,
      kinds: data.kinds,
      ticketType: data.ticketType,
      ticketTypeId: coerceTicketTypeId(data.ticketTypeId),
      ticketStage: data.ticketStage,
      ticketStatusCategory: data.ticketStatusCategory,
      tagIds: data.tagIds as ConversationTagId[] | undefined,
      source: data.source,
      waitingOnly: data.waitingOnly,
      attributeFilters: data.attributeFilters,
      ticketFieldFilters: data.ticketFieldFilters,
      linkedPairsOnly: data.linkedPairsOnly,
      priority: data.priority,
      search: data.search,
      assignee,
      teamId:
        data.teamId && isValidTypeId(data.teamId, 'team') ? (data.teamId as TeamId) : undefined,
      companyId:
        data.companyId && isValidTypeId(data.companyId, 'company')
          ? (data.companyId as CompanyId)
          : undefined,
      fieldSort: data.fieldSort,
      sort: data.sort,
      limit: data.limit,
      cursor: data.cursor,
      channel: data.channel,
      mentionedPrincipalId: data.mentions ? ctx.principal.id : undefined,
    })
  })

/** Nav-badge counts for the inbox (mine/unassigned/tickets-by-type), bounded
 *  by the same RBAC predicates as the list. */
export const fetchInboxCountsFn = createServerFn({ method: 'GET' }).handler(async () => {
  const ctx = await requireAuth()
  const actor = await policyActorFromAuth(ctx)
  const { canViewInboxAtAll, countInboxScopes } =
    await import('@/lib/server/domains/inbox/inbox.query')
  if (!canViewInboxAtAll(actor)) {
    throw new ForbiddenError('FORBIDDEN', 'You cannot view the inbox')
  }
  return countInboxScopes(actor)
})

/**
 * The linked customer ticket for one conversation, or null (unified inbox
 * §M5): the unified detail panel's Ticket card/Links section and the thread
 * header's ticket-status pill read this for a plain conversation item.
 * Gated on conversation.view and on the caller seeing the conversation.
 */
export const getConversationTicketLinkFn = createServerFn({ method: 'GET' })
  .validator(z.object({ conversationId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_VIEW })
    // The conversation first: a hidden one is NotFound, so the answer never
    // tells whether it has a ticket.
    const { actor } = await requireVisibleConversation(ctx, data.conversationId as ConversationId)
    const { getConversationTicketLink } = await import('@/lib/server/domains/inbox/inbox.query')
    return getConversationTicketLink(data.conversationId as ConversationId, actor)
  })
