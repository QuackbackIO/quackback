import type { ConversationId, ConversationMessageId, EvtId } from '@quackback/ids'
import {
  and,
  conversations,
  db,
  eq,
  events,
  jobQueue,
  settings,
  inArray,
  sql,
  workflowRuns,
  workflows,
  type Transaction,
  type WorkflowRun,
} from '@/lib/server/db'
import { eventHookJobId, workflowDispatchDedupeKey } from '@/lib/server/events/event-job-keys'
import { enqueueJob, type ClaimedJob } from '@/lib/server/jobs/job-queue'
import { kvGet, kvSet } from '@/lib/server/kv/pg-kv'
import { assistantDeploymentState } from '@/lib/shared/assistant/deployment'
import { parseWidgetConfig } from '../settings/settings.helpers'
import { ownsJob } from './workflow-checkpoint'
import type { AssistantWait } from './workflow-wait-queue'
import type { WorkflowGraph } from '@/lib/shared/workflows/graph'

/** One visitor send has up to two dispatch jobs, in either order. Store
 * only the IDs and timing information. The conversation row serializes
 * intake, step reservation and the decision to call the model. */
interface Turn {
  messageId: ConversationMessageId
  pending: string[]
  jobKey: string
  expiresAt: number
  started?: boolean
  step?: AssistantWait
}

const key = (id: string) => 'workflow:assistant-turn:' + id
const day = 86400

// Check upstream work first. A relay-owned event can be unpublished
// without a job. A job-owned event and its delivery job commit together.
// The hook is enqueued before the outbox job finishes, and the workflow
// job before the hook finishes. Read all three stages in one snapshot.
export async function pendingWorkflowEvents(tx: Pick<Transaction, 'select'>, pending: string[]) {
  const relay = await tx
    .select({ id: events.eventId })
    .from(events)
    .where(
      and(
        inArray(events.eventId, pending),
        eq(events.dispatchOwner, 'relay'),
        sql`${events.publishedAt} is null`
      )
    )
  const keys = pending.map(
    (id) =>
      [
        'event-dispatch:' + id,
        eventHookJobId(id, { type: 'workflow', target: {}, config: {} }),
        workflowDispatchDedupeKey(id),
      ] as const
  )
  const jobs = await tx
    .select({ key: jobQueue.dedupeKey, status: jobQueue.status })
    .from(jobQueue)
    .where(
      and(
        inArray(jobQueue.queue, ['event-dispatch', 'events', 'workflow-dispatch']),
        inArray(jobQueue.dedupeKey, keys.flat())
      )
    )
  // Trust the furthest delivery. Its parent can still look 'running'
  // if the worker died after enqueueing the child but before acknowledgement.
  const status = new Map(jobs.map(({ key, status }) => [key, status]))
  return pending.filter((id, i) => {
    if (relay.some((row) => row.id === id)) return true
    const [dispatch, hook, workflow] = keys[i]!
    const latest = status.get(workflow) ?? status.get(hook) ?? status.get(dispatch)
    return latest === 'pending' || latest === 'running'
  })
}

/** The visitor write still holds this conversation. Test chats have no
 * outbox worker, and a workspace without workflows can answer directly. */
export async function deferAutomaticTurn(
  tx: Transaction,
  chat: ConversationId,
  messageId: ConversationMessageId,
  eventId: EvtId,
  openingId?: EvtId
) {
  const [row] = await tx
    .select({ config: settings.widgetConfig })
    .from(settings)
    .where(
      and(
        sql`exists (select 1 from ${events} where ${events.eventId} = ${eventId}
           and ${events.publishedAt} is null)`,
        // A pure routing rule should never delay a normal AI answer.
        // This is a cheap possibility check. Dispatch still owns all
        // matching, class, channel and audience decisions.
        sql`(exists (select 1 from ${workflows} where ${workflows.status} = 'live'
           and ${workflows.deletedAt} is null
           and ${workflows.triggerType} in ('conversation.created','message.created')
           and (${workflows.graph} @> '{"nodes":[{"type":"let_assistant_answer"}]}'::jsonb
             or ${workflows.graph} @> '{"nodes":[{"type":"reply_buttons"}]}'::jsonb))
          or exists (select 1 from ${workflowRuns} where ${eq(workflowRuns.conversationId, chat)}
             and ${workflowRuns.state} = 'waiting' and ${workflowRuns.cursor}->>'waitKind' = 'input'))`
      )
    )
    .limit(1)
  if (!row || assistantDeploymentState(parseWidgetConfig(row.config).messenger?.assistant) !== 'on')
    return false

  // A second question must not forget the first one's pending menu.
  const prior = await kvGet<Turn>(key(chat), { executor: tx })
  const pending = prior?.pending.length ? await pendingWorkflowEvents(tx, prior.pending) : []
  const step = prior?.step && (await pinnedStep(tx, chat, prior.step)) ? prior.step : undefined
  pending.push(eventId)
  if (openingId) pending.push(openingId)
  await schedule(tx, chat, {
    messageId,
    pending,
    step,
    jobKey: 'assistant-turn:' + messageId,
    expiresAt: Date.now() + day * 1000,
  })
  return true
}

// A new question, a step reservation or a deferred check atomically
// replaces the previous job. Only the current key can spend this turn.
async function schedule(tx: Transaction, chat: ConversationId, turn: Turn, checks = 0) {
  // Bound the whole chain, even if a dependency remains paused.
  const ttl = Math.ceil((turn.expiresAt - Date.now()) / 1000)
  if (ttl <= 0) return
  // Check frequently on the normal path. Slow down when a queue is
  // stalled. A newly reserved step always schedules a fresh check.
  const delay = checks < 12 ? Math.min(150 * 2 ** checks, 2_000) : 30_000
  await enqueueJob({
    queue: 'workflow-assistant-turn',
    payload: { conversationId: chat, checks },
    dedupeKey: turn.jobKey,
    executor: tx,
    runAt: new Date(Date.now() + delay),
    maxAttempts: 3,
  })
  await kvSet(key(chat), turn, ttl, { executor: tx })
}

async function lockTurn(tx: Transaction, chat: ConversationId, job?: ClaimedJob) {
  const [row] = await tx
    .select({ status: conversations.status })
    .from(conversations)
    .where(and(eq(conversations.id, chat), job ? ownsJob(job) : undefined))
    .for('no key update')
  if (!row) return null
  const turn = await kvGet<Turn>(key(chat), { executor: tx })
  return turn && (!job || job.dedupeKey === turn.jobKey) ? { turn, status: row.status } : null
}

/** Manual launches, timers and unrelated events keep their own hand-off. */
export async function hasTurnForJob(chat: ConversationId, jobId: string) {
  const turn = await kvGet<Turn>(key(chat))
  if (!turn?.pending.length) return false
  const [row] = await db
    .select({ id: jobQueue.id })
    .from(jobQueue)
    .where(
      and(
        eq(jobQueue.id, BigInt(jobId)),
        eq(jobQueue.queue, 'workflow-dispatch'),
        inArray(sql<string>`${jobQueue.payload}#>>'{event,id}'`, turn.pending)
      )
    )
  return !!row
}

/** Save the decision and the exact wait together. No model request
 * has started yet. The worker reads instructions from the pinned graph. */
export async function reserveWorkflowStep(tx: Transaction, run: WorkflowRun, waitSeq: number) {
  const chat = run.conversationId
  const active = chat && (await lockTurn(tx, chat))
  if (!chat || !active?.turn.pending.length)
    throw new Error('Workflow AI turn is no longer pending')
  if (active.turn.step) return
  // Dispatch can arrive after a long delay. Give the new wait its own
  // immediate job even if the first check was lost or is backing off.
  await schedule(tx, chat, {
    ...active.turn,
    step: { runId: run.id, waitSeq },
    jobKey: 'assistant-turn:step:' + run.id + ':' + waitSeq,
  })
}

async function waitingForChoice(chat: ConversationId, tx: Transaction | typeof db) {
  const [menu] = await tx
    .select({ id: workflowRuns.id })
    .from(workflowRuns)
    .where(
      and(
        eq(workflowRuns.conversationId, chat),
        eq(workflowRuns.state, 'waiting'),
        sql`${workflowRuns.cursor}->>'waitKind' = 'input' AND ${workflowRuns.cursor}->>'blockKind' = 'buttons'`
      )
    )
    .limit(1)
  return !!menu
}

/** Do not assume a hook reached its handler. A worker may die on the
 * last attempt. Read the actual pending jobs under the conversation
 * lock, so completed and terminally failed deliveries both release it. */
async function prepareTurn(job: ClaimedJob, chat: ConversationId) {
  return db.transaction(async (tx) => {
    const active = await lockTurn(tx, chat, job)
    if (!active || active.status === 'closed') return
    const { turn } = active
    if (turn.started)
      throw new Error(
        'Assistant turn may already have started. Check the conversation before replying.'
      )
    if ((await pendingWorkflowEvents(tx, turn.pending)).length) {
      // Do not hold a worker while waiting, or compete with other
      // conversations if the workspace is backed up. Retrying this job
      // cannot create two successors.
      await schedule(
        tx,
        chat,
        { ...turn, jobKey: 'assistant-turn:resume:' + job.jobId },
        Number(job.payload.checks ?? 0) + 1
      )
      return
    }
    return turn
  })
}

/** Repeat a safe read after a crash. Once the request may have started,
 * fail for review instead of making another model call. The same lock
 * makes a rapid correction take over an unstarted, instructed turn. */
async function beginRequest(job: ClaimedJob, chat: ConversationId) {
  return db.transaction(async (tx) => {
    const active = await lockTurn(tx, chat, job)
    if (!active || active.status === 'closed' || active.turn.started) return false
    if (
      active.turn.step
        ? !(await pinnedStep(tx, chat, active.turn.step))
        : await waitingForChoice(chat, tx)
    )
      return false
    await kvSet(
      key(chat),
      {
        messageId: active.turn.messageId,
        jobKey: active.turn.jobKey,
        expiresAt: active.turn.expiresAt,
        pending: [],
        started: true,
      } satisfies Turn,
      day,
      { executor: tx }
    )
    return true
  })
}

async function pinnedStep(
  tx: Transaction | typeof db,
  conversationId: ConversationId,
  step: NonNullable<Turn['step']>
) {
  const [wait] = await tx
    .select({ graph: workflowRuns.graph, cursor: workflowRuns.cursor })
    .from(workflowRuns)
    .where(
      and(
        eq(workflowRuns.id, step.runId),
        eq(workflowRuns.conversationId, conversationId),
        eq(workflowRuns.state, 'waiting')
      )
    )
  if (wait?.cursor.waitKind !== 'assistant' || wait.cursor.waitSeq !== step.waitSeq) return
  const node = (wait.graph as Partial<WorkflowGraph>).nodes?.find(
    (n) => n.id === wait.cursor.resumeNodeId
  )
  if (node?.type !== 'let_assistant_answer') return
  return node
}

// Visitor intake shares this module with the worker. Keep the assistant's
// tools in the worker's static imports so only the worker loads them here.
export async function prepareAssistantAnswer(job: ClaimedJob) {
  const { conversationId } = job.payload as { conversationId: ConversationId }
  const turn = await prepareTurn(job, conversationId)
  if (!turn) return
  const step = turn.step && (await pinnedStep(db, conversationId, turn.step))
  if (turn.step && !step) return
  if (!step && (await waitingForChoice(conversationId, db))) return
  return {
    conversationId,
    step,
    options: {
      expectedMessageId: turn.messageId,
      workflowWait: turn.step,
      beforeRequest: () => beginRequest(job, conversationId),
    },
  }
}
