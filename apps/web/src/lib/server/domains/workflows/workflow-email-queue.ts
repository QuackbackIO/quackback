import type { ConversationMessageId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  jobQueue,
  sql,
  workflowRuns,
  type Conversation,
  type Transaction,
  type WorkflowRun,
} from '@/lib/server/db'
import { findJobDefinition, maxAttemptsFor, WaitingRetryError } from '@/lib/server/jobs/definitions'
import { enqueueJob, type ClaimedJob } from '@/lib/server/jobs/job-queue'
import { logger } from '@/lib/server/logger'
import { notifyWorkflowMessages } from '../conversation/conversation.notify'

const log = logger.child({ component: 'workflow-email' })
const queue = 'workflow-email'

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
  const dedupeKey = `${queue}:${runId}:${waitSeq}`
  const runAt = new Date(Date.now() + (chat.channel === 'email' ? 3_000 : 60_000))
  // A queue error must not roll back a customer's message or its checkpoint.
  try {
    await tx.transaction(async (executor) => {
      const { inserted } = await enqueueJob({
        queue,
        dedupeKey,
        runAt,
        maxAttempts: maxAttemptsFor(findJobDefinition(queue)!),
        executor,
        payload: { runId, ids: [id], due: runAt.getTime() },
      })
      if (!inserted) {
        await executor
          .update(jobQueue)
          .set({
            payload: sql`jsonb_insert(${jobQueue.payload}, '{ids,-1}', to_jsonb(${id}::text), true)`,
          })
          .where(sql`${jobQueue.queue} = ${queue} and ${jobQueue.dedupeKey} = ${dedupeKey}`)
      }
    })
  } catch (err) {
    log.warn({ err, runId }, 'could not queue workflow email')
  }
}

export async function runWorkflowEmail(job: ClaimedJob) {
  // A retry moves runAt. Keep the original deadline too.
  if (Date.now() - Math.min(job.runAt.getTime(), Number(job.payload.due)) > 3_600_000) return

  // The claim may predate the last block. Read the final list and state
  // together, and leave an unfinished batch for the next attempt.
  const [batch] = await db
    .select({
      state: workflowRuns.state,
      chat: workflowRuns.conversationId,
      payload: jobQueue.payload,
    })
    .from(jobQueue)
    .innerJoin(workflowRuns, eq(workflowRuns.id, job.payload.runId as WorkflowRun['id']))
    .where(and(eq(jobQueue.jobId, job.jobId), eq(jobQueue.leaseToken, job.leaseToken)))
  if (!batch?.chat || !job.dedupeKey || batch.state === 'interrupted') return
  if (batch.state === 'running') throw new WaitingRetryError('Workflow still running')
  const { ids } = batch.payload as { ids: ConversationMessageId[] }
  await notifyWorkflowMessages(batch.chat, ids, job.dedupeKey)
}
