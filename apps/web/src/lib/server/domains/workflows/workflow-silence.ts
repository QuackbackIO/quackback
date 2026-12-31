import type { ConversationId } from '@quackback/ids'
import type { SQL } from 'drizzle-orm'
import {
  and,
  conversationMessages,
  conversations,
  db,
  count,
  desc,
  events,
  principal,
  workflowRuns,
  workflows,
  lte,
  eq,
  or,
  sql,
  workflowVersions,
  workflowRunEvents,
  inArray,
  type WorkflowRun,
  type Transaction,
  type Workflow,
} from '@/lib/server/db'
import { humanReply } from '@/lib/server/messages/reply-rule'
import { logger } from '@/lib/server/logger'
import { lockConversation } from './workflow-lock-order'
import { logRunEvent } from './workflow-run-events'
import type { AnyWaitCursor } from './workflow-wait-queue'
import { DEFAULT_INACTIVITY_MINUTES, parseInactivityMinutes } from './workflow.schemas'

// The sweep runs every five minutes. It looks back three ticks for silences
// it has not queued yet. Once queued, a late job still runs if it is valid.
export const SILENCE_GRACE_MS = 15 * 60_000

export function inactivityMs(workflow: Pick<Workflow, 'triggerSettings'>): number {
  const minutes = parseInactivityMinutes(workflow.triggerSettings.inactivityMinutes)
  return (minutes ?? DEFAULT_INACTIVITY_MINUTES) * 60_000
}

const log = logger.child({ component: 'workflow-silence' })

// Older counts excluded all service principals. Only personal keys that
// replied after this wait began can change that baseline.
function personalKeySince(start: SQL) {
  return sql`(${conversationMessages.createdAt} > ${start} or not exists (
    select 1 from ${principal} where ${principal.id} = ${conversationMessages.principalId}
      and ${principal.type} = 'service'))`
}

function publicReplies(conversationId: ConversationId, personalSince?: SQL) {
  const teammate = personalSince ? and(humanReply, personalKeySince(personalSince)) : humanReply
  return and(
    eq(conversationMessages.conversationId, conversationId),
    eq(conversationMessages.isInternal, false),
    or(eq(conversationMessages.senderType, 'visitor'), teammate)
  )
}

/** Inactivity runs and automated closes track the public reply count.
 * Reminders change lastMessageAt, and now() records transaction start so
 * timestamps and UUIDs can sort a late commit before an earlier reply.
 * Deleted messages stay in the transcript as tombstones and still count. */
export async function publicReplyCount(
  executor: Transaction | typeof db,
  conversationId: ConversationId,
  personalSince?: string
) {
  const [row] = await executor
    .select({ replies: count() })
    .from(conversationMessages)
    .where(
      publicReplies(conversationId, personalSince ? sql`${personalSince}::timestamptz` : undefined)
    )
  return row!.replies
}

export class SilenceEnded extends Error {}

/** Lock until the run and its receipt commit. A reply that wins the row
 * lock first must be visible to this check, even if the reply's own event
 * is still behind the timer in the queue. */
export async function silenceSkipReason(
  tx: Transaction,
  workflow: Workflow,
  conversationId: ConversationId,
  sinceAt: string
) {
  const [row] = await tx
    .select({
      status: conversations.status,
      waitingSince: conversations.waitingSince,
      lastMessageAt: conversations.lastMessageAt,
    })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .for('share')

  if (!row || row.status === 'closed' || row.status === 'snoozed') return 'conversation_inactive'
  const anchor =
    workflow.triggerType === 'conversation.teammate_unresponsive'
      ? row.waitingSince
      : row.waitingSince === null
        ? row.lastMessageAt
        : null
  if (!anchor || anchor.getTime() !== Date.parse(sinceAt)) return 'silence_ended'
  const lateBy = Date.now() - anchor.getTime() - inactivityMs(workflow)
  if (lateBy < 0) return 'silence_not_due'
  return null
}

const reminders = ['conversation.customer_unresponsive', 'conversation.teammate_unresponsive']

type Reminder = { triggerType: string | null; sinceAt?: string; period?: number }

function savedPeriod(rule: Pick<Workflow, 'triggerType' | 'triggerSettings'>) {
  if (!reminders.includes(rule.triggerType)) return 'ordinary'
  const minutes = rule.triggerSettings.inactivityMinutes
  const period =
    typeof minutes === 'number' && minutes > 0 && minutes < 1
      ? minutes * 60_000
      : inactivityMs(rule)
  return { triggerType: rule.triggerType, period }
}

export function olderTimer(cursor: AnyWaitCursor) {
  return (
    (cursor.waitKind ?? 'timer') === 'timer' &&
    cursor.reminderReview !== 'unnecessary' &&
    cursor.silenceReplies === undefined
  )
}

/** Automatic runs carry the conversation's visitor. */
function startedByHand(run: WorkflowRun) {
  return run.subjectPrincipalId === null
}

async function originalTimer(
  tx: Transaction,
  run: WorkflowRun,
  cursor: AnyWaitCursor,
  start: SQL
): Promise<'ordinary' | 'conflict' | Reminder> {
  if (
    cursor.fromConversationCreated ||
    cursor.fromAssistantHandoff ||
    cursor.manualThroughEvent !== undefined ||
    cursor.messageFacts?.length
  )
    return 'ordinary'
  if ((cursor.waitSeq ?? 1) > 1) {
    const [turn] = await tx
      .select({ id: workflowRunEvents.id })
      .from(workflowRunEvents)
      .where(
        and(
          eq(workflowRunEvents.runId, run.id),
          inArray(workflowRunEvents.kind, ['block_engaged', 'swept_assistant_expired'])
        )
      )
      .limit(1)
    if (turn) return 'ordinary'
  }
  // A graph alone cannot identify a trigger. Use the revision in effect at
  // start, never a later save of the same graph.
  const [version] = await tx
    .select({
      triggerType: workflowVersions.triggerType,
      triggerSettings: workflowVersions.triggerSettings,
      matches: sql<boolean>`${workflowVersions.graph} = ${workflowRuns.graph}`,
    })
    .from(workflowVersions)
    .innerJoin(workflowRuns, eq(workflowVersions.workflowId, workflowRuns.workflowId))
    .where(
      and(
        eq(workflowRuns.id, run.id),
        // Saves and starts in one transaction share now(). UUIDv7 breaks that tie.
        sql`(${workflowVersions.createdAt}, ${workflowVersions.id}) <= (${workflowRuns.startedAt}, ${workflowRuns.id})`
      )
    )
    .orderBy(desc(workflowVersions.createdAt), desc(workflowVersions.id))
    .limit(1)
  const [unchanged] = await tx
    .select({
      triggerType: workflows.triggerType,
      triggerSettings: workflows.triggerSettings,
    })
    .from(workflows)
    .innerJoin(workflowRuns, eq(workflows.id, workflowRuns.workflowId))
    .where(and(eq(workflowRuns.id, run.id), lte(workflows.updatedAt, workflowRuns.startedAt)))
  const revision = version?.matches ? version : unchanged
  const rule = revision && savedPeriod(revision)
  if (rule === 'ordinary') return rule

  // A manual start has no subject and no event of its own. An earlier
  // silence of the same chat must not answer for it.
  // The week only bounds the lookup. It allows for a long dispatch backlog.
  const [event] = startedByHand(run)
    ? []
    : await tx
        .select({
          triggerType: events.type,
          sinceAt: sql<string | null>`${events.payload}->>'sinceAt'`,
        })
        .from(events)
        .where(
          and(
            eq(events.entityType, 'conversation'),
            eq(events.entityId, run.conversationId!),
            inArray(events.type, reminders),
            sql`${events.payload}->>'workflowId' = ${run.workflowId}`,
            sql`${events.occurredAt} between ${start} - interval '7 days' and ${start}`
          )
        )
        .orderBy(desc(events.occurredAt), desc(events.id))
        .limit(1)
  if (event?.sinceAt && Number.isFinite(Date.parse(event.sinceAt))) {
    if (rule && rule.triggerType !== event.triggerType) return 'conflict'
    return { triggerType: event.triggerType, sinceAt: event.sinceAt }
  }

  return rule ?? { triggerType: null }
}

function recentReply({ triggerType, sinceAt, period }: Reminder, start: SQL, byHand: boolean) {
  const sent = conversationMessages.createdAt
  // A teammate can reply and then start the reminder by hand.
  if (byHand) return sql`${sent} >= ${start}`
  // The outbox saved the anchor as an ISO string with millisecond precision.
  // Without it, exclude the exact boundary for rules of a minute or less.
  const after = sinceAt
    ? sql`date_trunc('milliseconds', ${sent}) > ${sinceAt}::timestamptz`
    : period !== undefined && period <= 60_000
      ? sql`${sent} > ${start} - ${period} * interval '1 millisecond'`
      : sql`${sent} >= ${start} - interval '1 minute'`
  // A follow-up from a waiting visitor does not reset waitingSince.
  return triggerType === 'conversation.teammate_unresponsive'
    ? sql`case when ${conversationMessages.senderType} = 'visitor' then ${sent} >= ${start} else ${after} end`
    : after
}

// Allow the longest default postgres.js pool lifetime since active writes have no hard timeout.
const REPLY_TRANSACTION_WINDOW_MS = 60 * 60_000

// A recent transaction can commit after the wait begins unless publication proves otherwise.
async function unverifiedReplies(
  tx: Transaction,
  run: WorkflowRun,
  timer: Reminder,
  start: SQL,
  wait: SQL
) {
  const manual = startedByHand(run)
  if (!manual && timer.triggerType !== 'conversation.teammate_unresponsive') return false
  const chat = run.conversationId!
  const replies = await tx
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        publicReplies(chat, wait),
        manual ? undefined : eq(conversationMessages.senderType, 'visitor'),
        sql`${conversationMessages.createdAt} >= ${start} - ${REPLY_TRANSACTION_WINDOW_MS} * interval '1 millisecond'`
      )
    )
  if (!replies.length) return false
  const published = await tx
    .select({ id: sql<string>`${events.payload} #>> '{message,id}'` })
    .from(events)
    .where(
      and(
        eq(events.entityType, 'conversation_message'),
        eq(events.entityId, chat),
        eq(events.type, 'message.created'),
        sql`${events.publishedAt} < date_trunc('milliseconds', ${start})`
      )
    )
  const visible = new Set(published.map((event) => event.id))
  return replies.some((reply) => !visible.has(reply.id))
}

/** Only for pre-count timers. Lock in the same order as replies and
 * sign-in, then read the transcript in a fresh statement after the lock. */
export async function upgradeTimer(tx: Transaction, run: WorkflowRun, guard?: SQL) {
  if (!run.conversationId) return null
  const prior = run.cursor as AnyWaitCursor
  // watchTeam can require this strength later in the same claim.
  await lockConversation(tx, run.conversationId, 'no key update')
  const [locked] = await tx
    .select({ startedAt: sql<string>`${workflowRuns.startedAt}::text` })
    .from(workflowRuns)
    .where(
      and(
        eq(workflowRuns.id, run.id),
        eq(workflowRuns.state, run.state),
        eq(workflowRuns.cursor, run.cursor),
        guard
      )
    )
    .for('update')
  if (!locked) return null

  const start = sql`${locked.startedAt}::timestamptz`
  const timer = await originalTimer(tx, run, prior, start)
  const cursor = { ...run.cursor }
  let ended = false
  let reason: 'unknown_trigger' | 'reply_order_unknown' | undefined
  if (timer === 'ordinary') cursor.reminderReview = 'unnecessary'
  else if (timer === 'conflict') reason = 'unknown_trigger'
  else {
    const wait = prior.waitStartedAt ? sql`${prior.waitStartedAt}::timestamptz` : start
    const [row] = await tx
      .select({
        replies: count(),
        recent: sql<boolean>`bool_or(${recentReply(timer, start, startedByHand(run))} and ${personalKeySince(wait)})`,
      })
      .from(conversationMessages)
      .where(publicReplies(run.conversationId))
    if (!row!.recent) {
      if (await unverifiedReplies(tx, run, timer, start, wait)) reason = 'reply_order_unknown'
      else {
        cursor.silenceReplies = row!.replies
        cursor.silenceReplyVersion = 2
      }
    } else if (!timer.triggerType) reason = 'unknown_trigger'
    else ended = true
  }
  // Only timers have a job an administrator can release.
  if (reason && prior.waitKind === 'assistant') ended = true

  let event: string | undefined
  if (ended) {
    delete cursor.checkpoint
    event = 'silence_ended'
  } else if (reason) {
    cursor.reminderReview = reason === 'unknown_trigger' ? 'verify_trigger' : 'held'
    cursor.reminderHoldReason = reason
    event = 'reminder_review_required'
    log.warn({ runId: run.id, reason }, 'Workflow timer on hold')
  } else if (run.state === 'waiting') {
    // The claim saves this count together with its new checkpoint.
    return { ...run, cursor }
  }
  const [updated] = await tx
    .update(workflowRuns)
    .set({
      cursor,
      ...(ended ? { state: 'interrupted' as const, endedAt: new Date() } : {}),
    })
    .where(eq(workflowRuns.id, run.id))
    .returning()
  if (event) await logRunEvent(run.id, run.workflowId, run.subjectPrincipalId, event, tx)
  return updated
}
