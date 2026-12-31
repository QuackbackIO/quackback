import type { ConversationMessageId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  jobQueue,
  sql,
  workflowRuns,
  workflows,
  type Conversation,
  type Transaction,
  type WorkflowRun,
} from '@/lib/server/db'
import {
  findJobDefinition,
  maxAttemptsFor,
  RescheduleJobError,
} from '@/lib/server/jobs/definitions'
import { enqueueJob, type ClaimedJob } from '@/lib/server/jobs/job-queue'
import { logger } from '@/lib/server/logger'
import { notifyWorkflowMessages } from '../conversation/conversation.notify'
import { isFeaturePaused } from '../plan-limits/plan-limits.service'
import { readCursor } from './workflow-wait-queue'

const log = logger.child({ component: 'workflow-email' })
const queue = 'workflow-email'
const expiryMs = 3_600_000

// A wait advances the sequence. Recovering the current plan keeps it, so
// blocks committed before a crash still belong to the same job.
export async function queueWorkflowBlock(
  tx: Transaction,
  chat: Conversation,
  runId: string,
  waitSeq: number,
  id: ConversationMessageId
) {
  if (chat.channel !== 'email' && chat.channel !== 'messenger') return
  const baseKey = `${queue}:${runId}:${waitSeq}`
  const runAt = new Date(Date.now() + (chat.channel === 'email' ? 3_000 : 60_000))
  // A queue error must not roll back a customer's message or its checkpoint.
  try {
    await tx.transaction(async (executor) => {
      // A completed or expired job cannot see new blocks. Give its successor
      // a fresh delivery key and append the rest of the plan there.
      for (let part = 0; ; part++) {
        const dedupeKey = part ? baseKey + ':' + part : baseKey
        const { inserted } = await enqueueJob({
          queue,
          dedupeKey,
          runAt,
          maxAttempts: maxAttemptsFor(findJobDefinition(queue)!),
          executor,
          payload: { runId, ids: [id], due: runAt.getTime() },
        })
        if (inserted) return
        const [appended] = await executor
          .update(jobQueue)
          .set({
            payload: sql`jsonb_insert(${jobQueue.payload}, '{ids,-1}', to_jsonb(${id}::text), true)`,
          })
          .where(
            and(
              eq(jobQueue.queue, queue),
              eq(jobQueue.dedupeKey, dedupeKey),
              sql`${jobQueue.status} in ('pending', 'running')`,
              sql`(${jobQueue.payload}->>'due')::bigint > ${Date.now() - expiryMs}`
            )
          )
          .returning({ id: jobQueue.id })
        if (appended) return
      }
    })
  } catch (err) {
    log.warn({ err, runId }, 'could not queue workflow email')
  }
}

export async function runWorkflowEmail(job: ClaimedJob) {
  // A retry moves runAt. Keep the original deadline too.
  const expires = Math.min(job.runAt.getTime(), Number(job.payload.due)) + expiryMs
  if (Date.now() >= expires) return

  // The claim may predate the last block. Read the final list and state
  // together, and leave an unfinished batch for the next attempt.
  const [batch] = await db
    .select({
      state: workflowRuns.state,
      cursor: workflowRuns.cursor,
      status: workflows.status,
      deleted: workflows.deletedAt,
      chat: workflowRuns.conversationId,
      payload: jobQueue.payload,
    })
    .from(jobQueue)
    .innerJoin(workflowRuns, eq(workflowRuns.id, job.payload.runId as WorkflowRun['id']))
    .innerJoin(workflows, eq(workflows.id, workflowRuns.workflowId))
    .where(and(eq(jobQueue.jobId, job.jobId), eq(jobQueue.leaseToken, job.leaseToken)))
  if (!batch?.chat || !job.dedupeKey) return
  if (batch.state === 'running')
    throw new RescheduleJobError(new Date(Math.min(expires, Date.now() + 5_000)))
  const { ids } = batch.payload as { ids: ConversationMessageId[] }
  const cursor = readCursor(batch)
  const waiting =
    batch.state === 'waiting' &&
    batch.status === 'live' &&
    !batch.deleted &&
    cursor.waitKind === 'input' &&
    cursor.blockMessageId === ids.at(-1) &&
    (!cursor.expiresAt || Date.parse(cursor.expiresAt) > Date.now()) &&
    !(await isFeaturePaused('workflows'))
  const delay = await notifyWorkflowMessages(batch.chat, ids, job.dedupeKey, waiting)
  if (delay) throw new RescheduleJobError(new Date(Math.min(expires, Date.now() + delay)))
}
