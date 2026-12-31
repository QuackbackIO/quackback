/**
 * Ticket Subscription Service - per-ticket watchers.
 *
 * One row per (ticket, principal): watch/unwatch flips the row's existence
 * (unsubscribe deletes — the post_subscriptions idiom), mute is a temporary
 * timestamp (muted_until in the future suppresses watcher fan-out; NULL or a
 * past value is active). Provenance lives in `reason`
 * ('requester' | 'assignee' | 'replier' | 'manual'); the first subscribe wins.
 *
 * Authorization is enforced at the caller (server fns / sibling services):
 * this module only answers "who watches this ticket" and flips rows.
 */

import {
  db,
  eq,
  and,
  or,
  lt,
  isNull,
  inArray,
  ne,
  notInArray,
  ticketSubscriptions,
  principal,
  type Ticket,
  type Transaction,
  type TicketSubscriptionReason,
} from '@/lib/server/db'
import type { TicketId, PrincipalId, ConversationId } from '@quackback/ids'
import { seatHolders } from '../plan-limits/plan-limits.service'
import { isPausedTeamSeat } from '../plan-limits/plan-limits.seats'
import { isTeamMember } from '@/lib/shared/roles'
import { ValidationError } from '@/lib/shared/errors'
import { logger } from '@/lib/server/logger'
import { withoutTeammatesWhoCannotSee } from './ticket-visibility'

const log = logger.child({ component: 'ticket-subscriptions' })

export interface TicketWatchStatus {
  watching: boolean
  reason: TicketSubscriptionReason | null
  mutedUntil: Date | null
}

export interface TicketWatcher {
  principalId: PrincipalId
  reason: TicketSubscriptionReason
  mutedUntil: Date | null
  displayName: string | null
  avatarUrl: string | null
  role: string
  /** A teammate today (admin/member user); false for the requester. */
  isTeamMember: boolean
}

interface SubscribeOptions {
  /** Pass an existing transaction to run within the same context */
  tx?: Transaction
}

/**
 * SQL predicate: the subscription's mute is absent or already expired (an
 * active watcher for fan-out). The one place the "mute wins" rule is encoded.
 */
function notMuted() {
  return or(isNull(ticketSubscriptions.mutedUntil), lt(ticketSubscriptions.mutedUntil, new Date()))
}

/**
 * Subscribe a principal to a ticket (idempotent — an existing row, muted or
 * not, is left untouched, so the first reason wins). Resolves whether a row
 * was added, so a caller announces only a watch that is actually new.
 */
export async function subscribeToTicket(
  principalId: PrincipalId,
  ticketId: TicketId,
  reason: TicketSubscriptionReason,
  options?: SubscribeOptions
): Promise<boolean> {
  log.debug({ ticket_id: ticketId, principal_id: principalId, reason }, 'subscribe to ticket')
  const executor = options?.tx ?? db
  const inserted = await executor
    .insert(ticketSubscriptions)
    .values({ ticketId, principalId, reason })
    .onConflictDoNothing()
    .returning({ id: ticketSubscriptions.id })
  return inserted.length > 0
}

/**
 * subscribeToTicket that never throws — auto-subscribe is a side effect of a
 * ticket write (assignment, reply) and must never fail the write that triggers
 * it. Failures are logged and swallowed.
 */
export async function safeSubscribeToTicket(
  principalId: PrincipalId,
  ticketId: TicketId,
  reason: TicketSubscriptionReason
): Promise<void> {
  try {
    await subscribeToTicket(principalId, ticketId, reason)
  } catch (error) {
    log.warn(
      { ticket_id: ticketId, principal_id: principalId, reason, error },
      'auto-subscribe failed'
    )
  }
}

/**
 * A customer who replies on the ticket's conversation watches it again: the
 * requester as 'requester', a customer it was shared with as 'participant'.
 * Anyone else, and an existing row and its mute, are left alone.
 */
export async function watchAgainOnCustomerReply(
  ticket: Pick<Ticket, 'id' | 'requesterPrincipalId'>,
  conversationId: ConversationId,
  principalId: PrincipalId
): Promise<void> {
  if (principalId === ticket.requesterPrincipalId) {
    return safeSubscribeToTicket(principalId, ticket.id, 'requester')
  }
  const { hasParticipantThreadAccess } =
    await import('@/lib/server/domains/conversation/conversation-participant.service')
  if (await hasParticipantThreadAccess(conversationId, principalId)) {
    await safeSubscribeToTicket(principalId, ticket.id, 'participant')
  }
}

/**
 * Unsubscribe a principal from a ticket (row delete). Resolves the removed
 * row's reason, or null when the principal wasn't watching.
 */
export async function unsubscribeFromTicket(
  principalId: PrincipalId,
  ticketId: TicketId
): Promise<TicketSubscriptionReason | null> {
  log.debug({ ticket_id: ticketId, principal_id: principalId }, 'unsubscribe from ticket')
  const [removed] = await db
    .delete(ticketSubscriptions)
    .where(
      and(
        eq(ticketSubscriptions.principalId, principalId),
        eq(ticketSubscriptions.ticketId, ticketId)
      )
    )
    .returning({ reason: ticketSubscriptions.reason })
  return (removed?.reason as TicketSubscriptionReason | undefined) ?? null
}

/** Set or clear a subscription's mute (no-ops when the principal isn't watching). */
function setTicketMute(
  principalId: PrincipalId,
  ticketId: TicketId,
  mutedUntil: Date | null
): Promise<unknown> {
  return db
    .update(ticketSubscriptions)
    .set({ mutedUntil })
    .where(
      and(
        eq(ticketSubscriptions.principalId, principalId),
        eq(ticketSubscriptions.ticketId, ticketId)
      )
    )
}

/**
 * Temporarily mute an existing subscription until the given time. No-ops when
 * the principal isn't watching (mute without a row is meaningless).
 */
export async function muteTicket(
  principalId: PrincipalId,
  ticketId: TicketId,
  until: Date
): Promise<void> {
  log.debug({ ticket_id: ticketId, principal_id: principalId, until }, 'mute ticket')
  await setTicketMute(principalId, ticketId, until)
}

/** Clear a subscription's mute. */
export async function unmuteTicket(principalId: PrincipalId, ticketId: TicketId): Promise<void> {
  log.debug({ ticket_id: ticketId, principal_id: principalId }, 'unmute ticket')
  await setTicketMute(principalId, ticketId, null)
}

/** Watch state for one principal on one ticket. */
export async function getTicketWatchStatus(
  principalId: PrincipalId,
  ticketId: TicketId
): Promise<TicketWatchStatus> {
  const [row] = await db
    .select({
      reason: ticketSubscriptions.reason,
      mutedUntil: ticketSubscriptions.mutedUntil,
    })
    .from(ticketSubscriptions)
    .where(
      and(
        eq(ticketSubscriptions.principalId, principalId),
        eq(ticketSubscriptions.ticketId, ticketId)
      )
    )
    .limit(1)
  if (!row) return { watching: false, reason: null, mutedUntil: null }
  return {
    watching: true,
    reason: row.reason as TicketSubscriptionReason,
    mutedUntil: row.mutedUntil,
  }
}

/**
 * Principals to fan a ticket notification out to, mute-filtered: watching team
 * members (type `user`, role admin/member), plus `requesterPrincipalId` when
 * that principal still watches. A watcher who is neither a current team member
 * nor the requester (a former teammate, any other portal user) is never
 * returned. A teammate who can no longer see the ticket (it moved away from
 * them and their team after they started watching) is dropped too; their row
 * stays, so the watch resumes if the ticket comes back to them. Actor exclusion
 * happens in the resolvers.
 *
 * A 'notification' (the bells and the status email) also reaches the customers
 * the ticket is shared with (`getTicketParticipantWatchers`). The reply email
 * leaves them out: a shared ticket is always paired, and its conversation
 * emails them the reply itself.
 *
 * A block stops automated notices. An agent's reply to the requester is
 * correspondence, so only that recipient of a reply email can still hear
 * from the team. Watch, mute and ticket visibility rules always apply.
 */
export async function getTicketNotifiableWatchers(
  ticketId: TicketId,
  requesterPrincipalId: PrincipalId | null,
  purpose: 'notification' | 'reply-email' = 'notification'
): Promise<PrincipalId[]> {
  const requester = requesterPrincipalId
    ? eq(ticketSubscriptions.principalId, requesterPrincipalId)
    : undefined
  const isTeamWatcher = and(
    eq(principal.type, 'user'),
    inArray(principal.role, ['admin', 'member'])
  )
  const rows = await db
    .select({ id: principal.id, type: principal.type, role: principal.role })
    .from(ticketSubscriptions)
    .innerJoin(principal, eq(ticketSubscriptions.principalId, principal.id))
    .where(
      and(
        eq(ticketSubscriptions.ticketId, ticketId),
        notMuted(),
        purpose === 'reply-email' && requester
          ? or(isNull(principal.blockedAt), requester)
          : isNull(principal.blockedAt),
        or(isTeamWatcher, requester)
      )
    )
  const kept = await withoutTeammatesWhoCannotSee(ticketId, rows, { requesterPrincipalId })
  if (purpose === 'reply-email') return kept
  const participants = await getTicketParticipantWatchers(ticketId)
  return [...kept, ...participants.filter((id) => !kept.includes(id))]
}

/**
 * The customers a ticket is shared with who watch it (reason 'participant'),
 * mute-filtered. Unsharing deletes the row, so a removed customer is never
 * here. Never a teammate: their watch is judged by the scope rule above.
 */
export async function getTicketParticipantWatchers(ticketId: TicketId): Promise<PrincipalId[]> {
  const rows = await db
    .select({ principalId: ticketSubscriptions.principalId })
    .from(ticketSubscriptions)
    .innerJoin(principal, eq(ticketSubscriptions.principalId, principal.id))
    .where(
      and(
        eq(ticketSubscriptions.ticketId, ticketId),
        notMuted(),
        eq(ticketSubscriptions.reason, 'participant'),
        // A block stops automated notices for them too.
        isNull(principal.blockedAt),
        or(ne(principal.type, 'user'), notInArray(principal.role, ['admin', 'member']))
      )
    )
  return rows.map((r) => r.principalId)
}

/**
 * Watchers who are team members (admin/member roles), mute-filtered — the
 * recipient set for agent-only signals like internal-note bells. One joined
 * query so requester-watchers are excluded structurally, not by a second pass;
 * the visibility filter is the same as getTicketNotifiableWatchers'.
 */
export async function getTicketAgentWatchersForEvent(ticketId: TicketId): Promise<PrincipalId[]> {
  const rows = await db
    .select({ id: principal.id, type: principal.type, role: principal.role })
    .from(ticketSubscriptions)
    .innerJoin(principal, eq(ticketSubscriptions.principalId, principal.id))
    .where(
      and(
        eq(ticketSubscriptions.ticketId, ticketId),
        notMuted(),
        isNull(principal.blockedAt),
        eq(principal.type, 'user'),
        inArray(principal.role, ['admin', 'member'])
      )
    )
  return withoutTeammatesWhoCannotSee(ticketId, rows)
}

/**
 * Picker only. Read the active seat set once, then check the ticket's current
 * assignment against the candidates in one batch. Return only IDs to match
 * against the caller's existing member directory. Recheck on every write.
 */
export async function listEligibleTicketWatcherIds(ticketId: TicketId): Promise<PrincipalId[]> {
  const holders = await seatHolders()
  const active = holders === null ? null : new Set(holders)
  const rows = await db
    .select({ id: principal.id, type: principal.type, role: principal.role })
    .from(principal)
    .where(
      and(
        eq(principal.type, 'user'),
        inArray(principal.role, ['admin', 'member']),
        isNull(principal.blockedAt)
      )
    )
  return withoutTeammatesWhoCannotSee(
    ticketId,
    active ? rows.filter((p) => active.has(p.id)) : rows
  )
}

/**
 * Admin-added watcher (reason 'manual'): the target must be a team member —
 * requesters watch through their own portal toggle, and adding an arbitrary
 * end user would let an agent point ticket notifications at someone with no
 * relationship to the ticket. Resolves whether they are newly watching. Callers
 * go through ticket-watchers.service, which also announces the change.
 */
export async function addManualTicketWatcher(
  targetPrincipalId: PrincipalId,
  ticketId: TicketId
): Promise<boolean> {
  const [target] = await db
    .select({
      id: principal.id,
      role: principal.role,
      type: principal.type,
      blockedAt: principal.blockedAt,
    })
    .from(principal)
    .where(eq(principal.id, targetPrincipalId))
    .limit(1)
  if (
    !target ||
    target.type !== 'user' ||
    !isTeamMember(target.role) ||
    target.blockedAt ||
    (await isPausedTeamSeat(target)) ||
    !(await withoutTeammatesWhoCannotSee(ticketId, [target])).length
  ) {
    throw new ValidationError(
      'INVALID_WATCHER',
      'Can only add active team members who can view this ticket'
    )
  }
  return subscribeToTicket(targetPrincipalId, ticketId, 'manual')
}

/** Full watcher list (principal join) for the admin watch control. */
export async function listTicketWatchers(ticketId: TicketId): Promise<TicketWatcher[]> {
  const rows = await db
    .select({
      principalId: ticketSubscriptions.principalId,
      reason: ticketSubscriptions.reason,
      mutedUntil: ticketSubscriptions.mutedUntil,
      displayName: principal.displayName,
      avatarUrl: principal.avatarUrl,
      role: principal.role,
      type: principal.type,
    })
    .from(ticketSubscriptions)
    .innerJoin(principal, eq(ticketSubscriptions.principalId, principal.id))
    .where(eq(ticketSubscriptions.ticketId, ticketId))
    .orderBy(ticketSubscriptions.createdAt)
  return rows.map(({ type, ...r }) => ({
    ...r,
    reason: r.reason as TicketSubscriptionReason,
    isTeamMember: type === 'user' && isTeamMember(r.role),
  }))
}
