import { isDeepStrictEqual } from 'node:util'
import type { ConversationId, TicketId } from '@quackback/ids'
import {
  and,
  conversations,
  eq,
  events,
  isNull,
  sql,
  ticketConversations,
  ticketStatuses,
  tickets,
  type Transaction,
} from '@/lib/server/db'
import type { SlaApproachingBreachEvent } from '@/lib/server/events/types'
import type { SlaApplied } from './sla.service'
import type { TicketSlaApplied } from './ticket-sla.service'
import { SLA_CLOCKS, warningAppliedAt } from './sla-clock-fields'
import { dueAsOf, firstStatusSince, overlapMs } from './sla.pause-history'
import { earliestHumanReplyAfter, latestOpenersBetween } from './sla.messages'

// Equal deadlines are common outside office hours. Check each unsettled
// clock independently under the conversation lock. A reply or close can
// already be visible before its reaction updates the previous stamp.
export async function continuingWarnings(
  tx: Transaction,
  conversationId: ConversationId,
  previous: SlaApplied | null,
  applied: SlaApplied
): Promise<Partial<SlaApplied>> {
  if (
    !previous?.appliedAt ||
    previous.policyId !== applied.policyId ||
    previous.pauseOnSnooze !== applied.pauseOnSnooze ||
    !isDeepStrictEqual(previous.scheduleSnapshot, applied.scheduleSnapshot)
  )
    return {}

  const keep: Partial<SlaApplied> = {}
  if (
    applied.firstResponseDueAt &&
    applied.firstResponseDueAt === previous.firstResponseDueAt &&
    !applied.firstResponseAt &&
    !previous.firstResponseAt &&
    !previous.firstResponseBreachedAt
  ) {
    const origin = warningAppliedAt('first_response', previous)
    const since = new Date(previous.responsesSince ?? origin)
    if (
      !(await earliestHumanReplyAfter(
        conversationId,
        since,
        tx,
        previous.responsesSince ? (previous.handoffReplyCutoff ?? previous.appliedAt) : undefined
      ))
    ) {
      keep.firstResponseWarningOrigin = origin
      keep.firstResponseWarningFiredAt = previous.firstResponseWarningFiredAt
    }
  }
  if (
    applied.timeToCloseDueAt &&
    applied.timeToCloseDueAt === previous.timeToCloseDueAt &&
    !previous.resolvedAt &&
    !previous.resolutionBreachedAt
  ) {
    const origin = warningAppliedAt('resolution', previous)
    if (!(await firstStatusSince('conversation', conversationId, 'closed', new Date(origin), tx))) {
      keep.resolutionWarningOrigin = origin
      keep.resolutionWarningFiredAt = previous.resolutionWarningFiredAt
    }
  }
  return keep
}

/** The SLA reaction has its own queue. The authoritative reply or close
 * can already be committed while the stamp still says it is outstanding.
 * Use the settlement readers on the transaction that holds the stamp. */
async function changeSinceApplication(
  tx: Transaction,
  event: SlaApproachingBreachEvent,
  stamp: SlaApplied | TicketSlaApplied
) {
  const { ticketId, conversationId, clock } = event.data
  const appliedAt = new Date(warningAppliedAt(clock, stamp))
  if (clock === 'time_to_resolve' || clock === 'resolution') {
    const closed = await firstStatusSince(
      ticketId ? 'ticket' : 'conversation',
      ticketId ?? conversationId,
      'closed',
      appliedAt,
      tx
    )
    return closed ? 'sla_settled' : null
  }
  const chat = conversationId as ConversationId
  const since =
    clock === 'next_response' && 'nextResponseCycleAt' in stamp && stamp.nextResponseCycleAt
      ? new Date(stamp.nextResponseCycleAt)
      : clock === 'first_response' && 'responsesSince' in stamp && stamp.responsesSince
        ? new Date(stamp.responsesSince)
        : appliedAt
  const handoff = 'responsesSince' in stamp && stamp.responsesSince ? stamp : undefined
  const replyCutoff = handoff?.handoffReplyCutoff ?? handoff?.appliedAt
  if (await earliestHumanReplyAfter(chat, since, tx, replyCutoff)) return 'sla_settled'
  if (clock === 'next_response') {
    const [opener] = await latestOpenersBetween(
      chat,
      since,
      new Date(event.data.dueAt),
      1,
      tx,
      handoff?.appliedAt,
      handoff?.handoffExcludedMessageIds
    )
    if (opener && opener > since) return 'sla_changed'
  }
  return null
}

/** Hold the same stamp that a reply, pause, resolution or reapplication
 * must write until the start commits. A later clock on this chat is a
 * different warning, even if its deadline is also close. */
async function warningClock(tx: Transaction, event: SlaApproachingBreachEvent) {
  const { clock, conversationId, ticketId } = event.data
  let stamp: SlaApplied | TicketSlaApplied | null
  let deadline: string | null | undefined
  let settled: string | null | undefined
  let breached: string | null | undefined
  let paused: boolean

  if (clock === 'time_to_resolve') {
    if (!ticketId) return 'sla_changed' as const
    const [row] = await tx
      .select({ stamp: tickets.slaApplied, status: ticketStatuses.category })
      .from(tickets)
      .innerJoin(ticketStatuses, eq(tickets.statusId, ticketStatuses.id))
      .innerJoin(ticketConversations, eq(ticketConversations.ticketId, tickets.id))
      .where(
        and(
          eq(tickets.id, ticketId as TicketId),
          isNull(tickets.deletedAt),
          eq(ticketConversations.ticketType, 'customer'),
          eq(ticketConversations.conversationId, conversationId as ConversationId)
        )
      )
      .for('share')
    stamp = row?.stamp as TicketSlaApplied | null
    paused = !!stamp?.pausedAt || (row?.status === 'pending' && stamp?.pauseOnPending !== false)
    deadline = stamp?.timeToResolveDueAt
    settled = stamp?.resolvedAt
    breached = stamp?.resolutionBreachedAt
  } else {
    const fields = SLA_CLOCKS.find((c) => c.clock === clock)
    if (!fields || ticketId) return 'sla_changed' as const
    const [row] = await tx
      .select({ stamp: conversations.slaApplied, status: conversations.status })
      .from(conversations)
      .where(eq(conversations.id, conversationId as ConversationId))
      .for('share')
    stamp = row?.stamp as SlaApplied | null
    if (
      clock === 'next_response' &&
      stamp?.nextResponseCycleAt &&
      stamp.nextResponseCycleAt > event.timestamp
    )
      return 'sla_changed' as const
    paused = !!stamp?.pausedAt || (row?.status === 'snoozed' && stamp?.pauseOnSnooze !== false)
    deadline = stamp?.[fields.dueField]
    settled = stamp?.[fields.settledField]
    breached = stamp?.[fields.breachedField]
  }

  if (!stamp || !deadline || warningAppliedAt(clock, stamp) > event.timestamp)
    return 'sla_changed' as const
  // A queued warning from the previous relay may only have a policy in the outbox.
  const policyId =
    event.slaPolicyId ??
    (
      await tx
        .select({ policyId: sql<string | null>`${events.context}->>'slaPolicyId'` })
        .from(events)
        .where(and(eq(events.eventId, event.id), eq(events.type, event.type)))
    )[0]?.policyId
  if (policyId && policyId !== stamp.policyId) return 'sla_changed' as const
  if (settled) return 'sla_settled' as const
  // A snooze from an older writer can still be awaiting its reaction.
  const awaitingPause = !ticketId && paused && !stamp.pausedAt
  const asOf = stamp.pausedAt ? Date.parse(stamp.pausedAt) : Date.now()
  if (breached || (!awaitingPause && !(Date.parse(deadline) > asOf))) return 'sla_expired' as const
  return { stamp, deadline, paused }
}

export async function slaWarningSkipReason(tx: Transaction, event: SlaApproachingBreachEvent) {
  const current = await warningClock(tx, event)
  if (typeof current === 'string') return current
  if (current.deadline !== event.data.dueAt) return 'sla_changed' as const
  if (current.paused) return 'sla_paused'
  return changeSinceApplication(tx, event, current.stamp)
}

// Status changes and clock updates run on different queues. Even a
// complete snooze or Pending spell can still be queued when the scanner reads
// the clock. Undo only whole shifts, in reverse order of application.
function matchesBeforePauses(
  stamp: SlaApplied | TicketSlaApplied,
  deadline: string,
  clock: SlaApproachingBreachEvent['data']['clock'],
  scanned: number,
  original: number
) {
  const cycle =
    clock === 'next_response' && 'nextResponseCycleAt' in stamp ? stamp.nextResponseCycleAt : null
  const start = Date.parse(cycle ?? stamp.appliedAt)
  const spans = stamp.pausedSpans ?? []
  let due = Date.parse(deadline)
  let startedBeforeScan = false
  for (let i = spans.length - 1; i >= 0; i--) {
    const from = Date.parse(spans[i].from)
    const until = Date.parse(spans[i].until)
    const shift = overlapMs(from, until, start, until)
    if (!shift) continue
    if (from <= scanned) startedBeforeScan = true
    due -= shift
    if (due <= original) return startedBeforeScan && due === original
  }
  return false
}

/** A timer already leased when the pause ledger changes is invisible to
 * the pending-row update. Only a provable pause on this same clock can
 * move it. Reapplication, a new reply cycle and an arbitrary edit cannot. */
export async function postponedWarning(
  tx: Transaction,
  event: SlaApproachingBreachEvent,
  lead: number,
  originalDueAt: string
) {
  const current = await warningClock(tx, event)
  if (typeof current === 'string') return null
  const { stamp, deadline, paused } = current
  const moved = deadline !== event.data.dueAt
  if (moved) {
    const scanned = new Date(event.timestamp)
    const matches = (at: Date) =>
      dueAsOf(deadline, stamp, null, at).getTime() === Date.parse(originalDueAt)
    if (
      !matches(scanned) &&
      !matchesBeforePauses(
        stamp,
        deadline,
        event.data.clock,
        scanned.getTime(),
        Date.parse(originalDueAt)
      )
    )
      return null
  }
  if (!moved && !paused) return null
  // Resume will move this pending row in the same transaction as the
  // revised deadline. Check once daily to retire an abandoned clock.
  const runAt = paused ? Date.now() + 86_400_000 : Date.parse(deadline) - lead * 60_000
  return { deadline, paused, pausedAt: stamp.pausedAt, runAt: new Date(runAt) }
}
