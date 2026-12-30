/**
 * An entity's paused spans, rebuilt from its history: a conversation is paused
 * while snoozed, a ticket while its status is in the pending category. Also
 * when it was first closed, which settles its time-to-close or time-to-resolve
 * clock.
 *
 * The SLA pause and resume reactions run from queued jobs that can run late,
 * out of order or twice, so they never trust the order their events arrive in.
 * They rebuild the spans from the durable record each time (see
 * sla.pause-reconcile.ts): the entity's status changes in the events log,
 * where a span starts when the status enters the paused state and ends when it
 * leaves it (a move within it, such as between two pending statuses or a
 * snooze extended, is neither). Customer messages, handoffs and inbound
 * issue changes can wake a conversation without a status event.
 */
import {
  db,
  and,
  asc,
  eq,
  gte,
  sql,
  events,
  slaEvents,
  conversations,
  conversationMessages,
} from '@/lib/server/db'
import type { ConversationId, TicketId } from '@quackback/ids'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'

/** A paused span; `until` is null while the entity is still paused. */
export interface PausedSpan {
  from: Date
  until: Date | null
}

interface Transition {
  at: Date
  kind: 'enter' | 'leave'
}

/**
 * Moves into and out of `pausedStatus`, from the entity's status-change
 * events. Before its first recorded change the entity had that change's
 * previous status, so a first change out of the paused state (an entity
 * created paused, say) ends a span that began before its history.
 */
async function statusTransitions(
  entityType: 'conversation' | 'ticket',
  entityId: string,
  pausedStatus: 'snoozed' | 'pending',
  executor: Pick<typeof db, 'select'> = db
): Promise<Transition[]> {
  const rows = await executor
    .select({ at: events.occurredAt, payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.entityType, entityType),
        eq(events.entityId, entityId),
        eq(events.type, `${entityType}.status_changed`)
      )
    )
    .orderBy(asc(events.occurredAt), asc(events.id))
  const moves = rows.map(({ at, payload }) => ({
    at,
    ...(payload as { previousStatus?: string; newStatus?: string }),
  }))
  // The epoch stands for the start of the history; spansFrom clips a span
  // from it to the SLA's application.
  const transitions: Transition[] =
    moves[0]?.previousStatus === pausedStatus ? [{ at: new Date(0), kind: 'enter' }] : []
  for (const { at, previousStatus, newStatus } of moves) {
    if (previousStatus !== pausedStatus && newStatus === pausedStatus) {
      transitions.push({ at, kind: 'enter' })
    } else if (previousStatus === pausedStatus && newStatus !== pausedStatus) {
      transitions.push({ at, kind: 'leave' })
    }
  }
  return transitions
}

/**
 * When the entity first entered `status` from `since` on, per its
 * status-change events, or null when it has not. A close reaction can run
 * after a later close's, and the clock settles at the first.
 */
export async function firstStatusSince(
  entityType: 'conversation' | 'ticket',
  entityId: string,
  status: 'closed',
  since: Date,
  executor: Pick<typeof db, 'select'> = db
): Promise<Date | null> {
  const [row] = await executor
    .select({ at: events.occurredAt })
    .from(events)
    .where(
      and(
        eq(events.entityType, entityType),
        eq(events.entityId, entityId),
        eq(events.type, `${entityType}.status_changed`),
        gte(events.occurredAt, since),
        sql`${events.payload} ->> 'newStatus' = ${status}`
      )
    )
    .orderBy(asc(events.occurredAt))
    .limit(1)
  return row?.at ?? null
}

/**
 * The customer messages that can wake a snooze: for each entry into it, the
 * first customer message after the entry. Every customer message wakes a
 * snoozed conversation, but only the first one after an entry can end a span
 * (a later one finds it awake already), so the spans rebuilt from these are
 * the ones all customer messages give, at one indexed row per entry. A
 * message in the entry's own millisecond is not after it (spansFrom takes a
 * wake before an entry at the same instant), so the lookup starts one
 * millisecond on.
 */
async function customerMessageWakes(
  conversationId: ConversationId,
  enters: Date[],
  executor: Pick<typeof db, 'execute'>
): Promise<Transition[]> {
  // The entries travel as one JSON parameter: a JS array would be flattened
  // into one parameter per element.
  const entries = JSON.stringify(enters.map((at) => at.toISOString()))
  const rows = getExecuteRows<{ ms: string | number | null }>(
    await executor.execute(sql`
      select floor(extract(epoch from (
        select ${conversationMessages.createdAt} from ${conversationMessages}
        where ${and(
          eq(conversationMessages.conversationId, conversationId),
          eq(conversationMessages.senderType, 'visitor'),
          eq(conversationMessages.isInternal, false)
        )} and ${conversationMessages.createdAt} >= e.at + interval '1 millisecond'
        order by ${conversationMessages.createdAt} limit 1
      )) * 1000)::bigint as ms
      from (select value::timestamptz as at from jsonb_array_elements_text(${entries}::jsonb)) as e
    `)
  )
  return rows
    .filter((row) => row.ms !== null)
    .map((row) => ({ at: new Date(Number(row.ms)), kind: 'leave' as const }))
}

/**
 * Walk the transitions in time order into spans, and keep the part of each
 * from `since` on. Keep event order for simultaneous status writes.
 */
function spansFrom(transitions: Transition[], since: Date): PausedSpan[] {
  const ordered = [...transitions].sort((a, b) => a.at.getTime() - b.at.getTime())
  const spans: PausedSpan[] = []
  let open: Date | null = null
  for (const { at, kind } of ordered) {
    if (kind === 'enter' && !open) open = at
    else if (kind === 'leave' && open) {
      if (at > open) spans.push({ from: open, until: at })
      open = null
    }
  }
  if (open) spans.push({ from: open, until: null })
  return spans
    .filter((span) => span.until === null || span.until.getTime() > since.getTime())
    .map((span) => ({
      from: span.from.getTime() < since.getTime() ? since : span.from,
      until: span.until,
    }))
}

/** The conversation's snoozed spans from `since` on. */
export async function snoozedSpans(
  conversationId: ConversationId,
  since: Date,
  executor: Pick<typeof db, 'select' | 'execute'> = db,
  options: { startedRunning?: boolean; wakeAt?: Date } = {}
): Promise<PausedSpan[]> {
  const transitions = await statusTransitions('conversation', conversationId, 'snoozed', executor)
  // A clock applied while awake cannot inherit an earlier snooze, even
  // when there was no SLA to record its wake and a customer writes later.
  const status = options.startedRunning
    ? transitions.filter((move) => move.at >= since)
    : transitions
  const enters = status.filter((move) => move.kind === 'enter').map((move) => move.at)
  if (!enters.length) return []
  const wakes = await customerMessageWakes(conversationId, enters, executor)
  if (options.wakeAt) status.push({ at: options.wakeAt, kind: 'leave' })
  // A silent wake leaves its exact boundary in the SLA log, even after a
  // new application replaces the stamp's pause ledger. Keep explicit status
  // changes in their original order when several share a millisecond.
  if (status.some((move, i) => move.kind === 'enter' && status[i + 1]?.kind !== 'leave')) {
    const resumes = await executor
      .select({ at: sql<string>`${slaEvents.meta} ->> 'at'` })
      .from(slaEvents)
      .where(and(eq(slaEvents.conversationId, conversationId), eq(slaEvents.kind, 'resumed')))
    const leaves = new Set(
      status.filter((move) => move.kind === 'leave').map((move) => move.at.getTime())
    )
    for (const { at } of resumes) {
      if (at && !leaves.has(Date.parse(at))) status.push({ at: new Date(at), kind: 'leave' })
    }
  }
  const spans = spansFrom([...wakes, ...status], since)
  if (spans.at(-1)?.until === null) {
    // A wake without a pausing policy has no resume entry either.
    const [row] = await executor
      .select({ status: conversations.status })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
    if (row?.status !== 'snoozed') spans.pop()
  }
  return spans
}

/** The ticket's pending spans from `since` on. */
export async function pendingSpans(ticketId: TicketId, since: Date): Promise<PausedSpan[]> {
  return spansFrom(await statusTransitions('ticket', ticketId, 'pending'), since)
}

/** A span a stamp has already excluded from its deadlines. */
export interface ExcludedSpan {
  from: string
  until: string
}

/**
 * The pause state a stamp carries: `pausedSpans` lists the spans already
 * excluded from its unsettled deadlines, and `pausedAt` starts the span it
 * holds open (see sla.pause-reconcile.ts).
 */
export interface PauseLedger {
  pausedAt?: string | null
  pausedSpans?: ExcludedSpan[]
}

/** Milliseconds of [from, until) inside [start, end). */
export function overlapMs(from: number, until: number, start: number, end: number): number {
  return Math.max(0, Math.min(until, end) - Math.max(from, start))
}

/**
 * A clock's deadline as it stood at `at`, to judge a settle at `at`: the
 * stored deadline, without the part of any excluded span after `at` (a
 * reaction that runs late can find later spans already excluded), plus the
 * span held open, up to `at`. Only paused time from `clockStart` on counts:
 * the SLA's application for first response and time-to-close, the cycle's
 * opener for next response.
 */
export function dueAsOf(
  dueAt: string,
  ledger: PauseLedger,
  clockStart: Date | null,
  at: Date
): Date {
  const start = clockStart ? clockStart.getTime() : Number.NEGATIVE_INFINITY
  let due = new Date(dueAt).getTime()
  for (const span of ledger.pausedSpans ?? []) {
    due -= overlapMs(
      new Date(span.from).getTime(),
      new Date(span.until).getTime(),
      Math.max(start, at.getTime()),
      Number.POSITIVE_INFINITY
    )
  }
  if (ledger.pausedAt) {
    due += overlapMs(new Date(ledger.pausedAt).getTime(), at.getTime(), start, at.getTime())
  }
  return new Date(due)
}

/**
 * The stored deadline for a clock armed now with an unshifted `base` deadline
 * and starting at `clockStart`: every span the stamp has already excluded,
 * from `clockStart` on, is added, as it would have been had the clock been
 * running when that span was excluded.
 */
export function withExcludedSpans(base: Date, ledger: PauseLedger, clockStart: Date): Date {
  let due = base.getTime()
  for (const span of ledger.pausedSpans ?? []) {
    due += overlapMs(
      new Date(span.from).getTime(),
      new Date(span.until).getTime(),
      clockStart.getTime(),
      Number.POSITIVE_INFINITY
    )
  }
  return new Date(due)
}
