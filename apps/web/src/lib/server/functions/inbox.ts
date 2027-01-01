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
import { coerceTicketTypeId } from '@/lib/shared/tickets'
import { listInboxItemsSchema } from '@/lib/shared/schemas/inbox-list'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ForbiddenError } from '@/lib/shared/errors'
import { requireAuth, policyActorFromAuth } from './auth-helpers'
import { requireVisibleConversation } from './conversation-access'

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
