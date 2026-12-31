import { toUuid, type ConversationId } from '@quackback/ids'
import {
  and,
  asc,
  conversations,
  db,
  eq,
  events,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  sql,
  workflows,
  type Workflow,
} from '@/lib/server/db'
import {
  dispatchConversationCustomerUnresponsive,
  dispatchConversationTeammateUnresponsive,
} from '@/lib/server/events/dispatch'
import { kvGet, kvSet } from '@/lib/server/kv/pg-kv'
import { logger } from '@/lib/server/logger'
import { mapWithConcurrency } from '@/lib/server/utils'
import { inactivityMs, SILENCE_GRACE_MS } from './workflow-silence'

const log = logger.child({ component: 'workflow-silence' })
const BATCH_SIZE = 200
const TRIGGERS = [
  'conversation.customer_unresponsive',
  'conversation.teammate_unresponsive',
] as const

export interface SilenceCounts {
  queued: number
  deferred: number
  expired: number
}

type PageKey = { time: string; id: ConversationId }

/** Oldest first. Use the database precision for pagination, including rows
 * that differ by less than a millisecond. The public sinceAt stays ISO. */
async function candidates(teammate: boolean, from: Date, through: Date, after?: PageKey) {
  const anchor = teammate ? conversations.waitingSince : conversations.lastMessageAt
  return db
    .select({
      id: conversations.id,
      anchor,
      time: sql<string>`${anchor}::text`,
      status: conversations.status,
      channel: conversations.channel,
      priority: conversations.priority,
      assignedTeamId: conversations.assignedTeamId,
    })
    .from(conversations)
    .where(
      and(
        teammate ? isNotNull(conversations.waitingSince) : isNull(conversations.waitingSince),
        sql`${conversations.status} NOT IN ('closed', 'snoozed')`,
        gt(anchor, from),
        lte(anchor, through),
        after
          ? sql`(${anchor}, ${conversations.id}) > (${after.time}::timestamptz, ${toUuid(after.id)}::uuid)`
          : undefined,
        sql`EXISTS (
        SELECT 1 FROM conversation_messages cm
        WHERE cm.conversation_id = ${conversations.id} AND cm.deleted_at IS NULL
      )`
      )
    )
    .orderBy(asc(anchor), asc(conversations.id))
    .limit(BATCH_SIZE)
}

/** Charge only previously unseen events to this tick's budget. Skip keys
 * already committed by earlier ticks, even if those jobs are still queued.
 * The outbox's unique key remains authoritative when sweeps overlap. */
async function scan(workflow: Workflow, now: Date, counts: SilenceCounts) {
  const teammate = workflow.triggerType === 'conversation.teammate_unresponsive'
  const trigger = teammate
    ? dispatchConversationTeammateUnresponsive
    : dispatchConversationCustomerUnresponsive
  const threshold = inactivityMs(workflow)
  const through = new Date(now.getTime() - threshold)
  const cutoff = through.getTime() - SILENCE_GRACE_MS
  // Remember the expiry boundary only to count missed work after an outage.
  // Losing this short-lived counter must never prevent a valid dispatch.
  const key = `workflow:silence:${workflow.id}:${workflow.triggerType}:${threshold}`
  const previous = await kvGet<number>(key)
  const from = new Date(Math.min(previous ?? cutoff, cutoff))
  let after: PageKey | undefined
  let budget = BATCH_SIZE
  for (;;) {
    const rows = await candidates(teammate, from, through, after)
    if (rows.length === 0) break
    const batch = rows.flatMap(({ anchor, time: _time, ...conversation }) => {
      if (!anchor) return []
      const sinceAt = anchor.toISOString()
      const id = `timer:${workflow.triggerType}:${workflow.id}:${conversation.id}:${sinceAt}`
      return [{ id, anchor, sinceAt, conversation }]
    })
    const recorded = await db
      .select({ key: events.dedupeKey })
      .from(events)
      .where(
        inArray(
          events.dedupeKey,
          batch.map((item) => item.id)
        )
      )
    const seen = new Set(recorded.map((row) => row.key))
    const pending = batch.filter((item) => {
      if (seen.has(item.id)) return false
      if (item.anchor.getTime() <= cutoff) {
        counts.expired++
        return false
      }
      if (!budget) {
        counts.deferred++
        return false
      }
      budget--
      return true
    })

    await mapWithConcurrency(pending, 8, async ({ id, anchor, sinceAt, conversation }) => {
      try {
        await trigger(id, {
          conversationId: conversation.id,
          conversation,
          workflowId: workflow.id,
          silenceMinutes: Math.floor((now.getTime() - anchor.getTime()) / 60_000),
          sinceAt,
        })
        counts.queued++
      } catch (err) {
        counts.deferred++
        log.error(
          { err, workflowId: workflow.id, conversationId: conversation.id },
          'Silence trigger enqueue failed'
        )
      }
    })
    if (rows.length < BATCH_SIZE) break
    after = rows[rows.length - 1]
  }
  if (previous === null || previous < cutoff) await kvSet(key, cutoff, 24 * 60 * 60)
}

export async function sweepSilences(now: Date): Promise<SilenceCounts> {
  const live = await db
    .select()
    .from(workflows)
    .where(
      and(
        inArray(workflows.triggerType, TRIGGERS),
        eq(workflows.status, 'live'),
        isNull(workflows.deletedAt)
      )
    )
  const counts = { queued: 0, deferred: 0, expired: 0 }
  for (const workflow of live) await scan(workflow, now, counts)
  return counts
}
