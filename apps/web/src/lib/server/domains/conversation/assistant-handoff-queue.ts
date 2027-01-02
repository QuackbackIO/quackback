import type { SQL } from 'drizzle-orm'
import type { AssistantInvolvementId, ConversationId, TeamId } from '@quackback/ids'
import {
  and,
  conversations,
  db,
  eq,
  inArray,
  sql,
  workflowRuns,
  type Transaction,
} from '@/lib/server/db'
import {
  dispatchAssistantHandedOff,
  buildEventActor,
  type HandoffOrigin,
} from '@/lib/server/events/dispatch'
import { enqueueJob, type ClaimedJob } from '@/lib/server/jobs/job-queue'
import { logger } from '@/lib/server/logger'
import { getCurrentWorkspace } from '@/lib/server/workspaces/workspace-context'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { readAttributeValue } from '@/lib/shared/conversation/attribute-values'
import { getLatestInvolvement } from '../assistant/assistant.involvement'
import { classifyConversationAttributes } from '../conversation-attributes/ai-classification.service'
import { ensureAssistantEscalationReasonAttribute } from '../conversation-attributes/conversation-attribute.service'
import { setConversationAttribute } from '../conversation-attributes/set-attribute.service'
import { hasLiveWorkflowForTrigger } from '../workflows/workflow.service'
import type { AssistantWait } from '../workflows/workflow-wait-queue'
import { routeHandoff } from './conversation.service'
import type { ConversationAuthorInput } from './conversation.types'

const log = logger.child({ component: 'assistant-handoff' })
const queue = 'assistant-handoff'
const reasonKey = 'assistant_escalation_reason'
const RECOVERY_PAGE = 25

type Handoff = {
  conversationId: ConversationId
  involvementId: AssistantInvolvementId
  originalTeam: TeamId | null
  reason: string
  actor: ReturnType<typeof buildEventActor>
  deferRouting: boolean
  origin: HandoffOrigin
  dispatched?: true
}

/** A transfer takes the chat from AI, so it ends whichever AI question is
 * open now, even if an earlier question started the turn. The transfer and
 * a manual start both lock the chat first, so read the active slot without
 * locking a run in reverse order. */
async function transferredQuestion(
  tx: Transaction,
  conversationId: ConversationId,
  started?: AssistantWait
): Promise<HandoffOrigin> {
  const [run] = await tx
    .select({ id: workflowRuns.id, state: workflowRuns.state, cursor: workflowRuns.cursor })
    .from(workflowRuns)
    .where(
      and(
        eq(workflowRuns.conversationId, conversationId),
        eq(workflowRuns.customerFacing, true),
        inArray(workflowRuns.state, ['running', 'waiting'])
      )
    )
    .limit(1)
  if (!run) return { handoffRunId: null }
  const { waitKind, waitSeq } = run.cursor as { waitKind?: string; waitSeq?: number }
  if (run.state === 'waiting' && waitKind === 'assistant' && waitSeq != null)
    return { handoffRunId: run.id, handoffWaitSeq: waitSeq }
  // A turn can finish before its own run has parked the question.
  const parking =
    run.state === 'running' && run.id === started?.runId && started.waitSeq > (waitSeq ?? 0)
  // A timer or menu cannot transfer a question the run asks later.
  return parking
    ? { handoffRunId: run.id, handoffWaitSeq: started.waitSeq }
    : { handoffRunId: null }
}

/** Only the decision and routing inputs belong in the job. The customer's
 * answer and the private summary have already been saved by the caller. */
export async function enqueueHandoff(
  tx: Transaction,
  involvementId: AssistantInvolvementId,
  conversationId: ConversationId,
  originalTeam: TeamId | null,
  reason: string,
  author: ConversationAuthorInput,
  wait?: AssistantWait
) {
  const payload: Handoff = {
    origin: await transferredQuestion(tx, conversationId, wait),
    conversationId,
    involvementId,
    originalTeam,
    reason,
    actor: buildEventActor({
      principalId: author.principalId,
      displayName: author.displayName ?? undefined,
    }),
    deferRouting: await hasLiveWorkflowForTrigger('assistant.handed_off', tx),
  }
  const saved = await enqueueJob({
    queue,
    dedupeKey: involvementId,
    payload,
    executor: tx,
    maxAttempts: 5,
  })
  // The caller just won the transition from active to handed off.
  if (!saved.inserted) throw new Error('Duplicate assistant handoff')
}

function ownsHandoff(job: ClaimedJob) {
  return sql`id=${job.id}::bigint and job_id=${job.jobId} and queue=${queue}
    and workspace_key is not distinct from ${job.workspaceKey}::text
    and status='running' and attempts=${job.attempts}
    and lease_token=${job.leaseToken}::uuid and locked_until>clock_timestamp()
    and payload->>'dispatched' is null`
}

async function pendingHandoff(job: ClaimedJob, input: Handoff) {
  const [chat] = await db
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.id, input.conversationId),
        sql`exists(select 1 from job_queue where ${ownsHandoff(job)})`
      )
    )
    .limit(1)
  if (!chat) return null
  const last = await getLatestInvolvement(input.conversationId)
  return last?.id === input.involvementId && last.status === 'handed_off' ? chat : null
}

async function recordReason(job: ClaimedJob, input: Handoff) {
  const chat = await pendingHandoff(job, input)
  if (!chat) return
  const existing = readAttributeValue(chat.customAttributes?.[reasonKey])
  if (job.attempts > 1 && existing?.src === 'ai' && existing.v === input.reason) return
  try {
    await ensureAssistantEscalationReasonAttribute()
    if (await pendingHandoff(job, input)) {
      await setConversationAttribute(
        { conversationId: input.conversationId },
        reasonKey,
        input.reason,
        'ai'
      )
    }
  } catch (err) {
    log.warn(
      { err, conversationId: input.conversationId },
      'failed to write escalation reason attribute'
    )
  }
}

async function routeIfNeeded(job: ClaimedJob, input: Handoff, fallback = false) {
  const chat = await pendingHandoff(job, input)
  if (
    chat?.status !== 'open' ||
    chat.assignedTeamId !== input.originalTeam ||
    (fallback && chat.assignedTeamId)
  )
    return
  await routeHandoff(chat, input.involvementId, ownsHandoff(job))
}

/** A retry may repeat a classifier request. It never posts the reply,
 * notice or note again. The dispatch receipt and the outbox event commit
 * together even if the process stops before acknowledging this job. */
export async function runAssistantHandoff(job: ClaimedJob) {
  const input = job.payload as Handoff
  if (input.dispatched) return
  const { conversationId, deferRouting } = input
  await recordReason(job, input)
  if (!deferRouting) await routeIfNeeded(job, input)
  if ((await pendingHandoff(job, input))?.status === 'open') {
    try {
      await classifyConversationAttributes(conversationId, { trigger: 'handoff' })
    } catch (err) {
      log.warn({ err, conversationId }, 'pre-handoff attribute classification failed')
    }
  }
  try {
    await db.transaction(async (tx) => {
      const marked = await tx.execute(sql`
        update job_queue set payload=payload||'{"dispatched":true}'::jsonb
        where ${ownsHandoff(job)} returning id
      `)
      if (!getExecuteRows(marked).length) {
        // Completion checks the token. An expired, unreaped token could
        // still acknowledge the job even though we saved no event.
        const done = await tx.execute(sql`select 1 from job_queue
          where id=${job.id}::bigint and job_id=${job.jobId}
            and payload->>'dispatched'='true'`)
        if (!getExecuteRows(done).length) throw new Error('Lost assistant handoff claim')
        return
      }
      // A later close or handoff stops routing, not the announcement
      // of the handoff that took place. Workflows check current state.
      await announceHandoff(tx, input)
    })
  } catch (err) {
    if (deferRouting && job.attempts >= job.maxAttempts) await routeIfNeeded(job, input, true)
    throw err
  }
}

function announceHandoff(tx: Transaction, input: Handoff) {
  return dispatchAssistantHandedOff(
    input.actor,
    input.conversationId,
    input.reason,
    input.deferRouting,
    tx,
    input.origin
  )
}

// A worker can die on its last lease without ever entering a failure
// handler. The transfer has already happened. Publish only its event,
// leaving the failed job and its error available to the operator.
// Measure its age from the transfer. A worker that returns after a long
// stop marks the job failed only then, when the news is already old.
export async function recoverExhaustedHandoffs() {
  const workspace = getCurrentWorkspace()?.workspaceKey ?? null
  const eligible = sql`
    queue=${queue} and dedupe_key is not null
    and workspace_key is not distinct from ${workspace}::text
    and status='failed' and attempts>=max_attempts
    and created_at > now() - interval '1 day'
    and payload->>'dispatched' is null
    and dedupe_key=payload->>'involvementId'`
  let recovered = 0
  // Continue past failures, so one bad page cannot hide the next.
  let after = '0'
  let page: { id: string; job_id: string }[]
  do {
    page = getExecuteRows<(typeof page)[number]>(
      await db.execute(sql`
        select id::text, job_id from job_queue where ${eligible} and id > ${after}::bigint
        order by job_queue.id limit ${RECOVERY_PAGE}
      `)
    )
    for (const job of page) if (await recoverEvent(job.job_id, eligible)) recovered++
    after = page.at(-1)?.id ?? after
  } while (page.length === RECOVERY_PAGE)
  return recovered
}

async function recoverEvent(jobId: string, eligible: SQL) {
  try {
    return await db.transaction(async (tx) => {
      // Recheck under the row lock. Another sweep or a manual retry
      // can have taken this job since the scan.
      const updated = await tx.execute(sql`
        update job_queue set payload=payload||'{"dispatched":true}'::jsonb
        where id=(
          select id from job_queue where job_id=${jobId} and ${eligible}
          for update skip locked
        ) returning payload
      `)
      const [row] = getExecuteRows<{ payload: Handoff }>(updated)
      if (!row) return false
      await announceHandoff(tx, row.payload)
      return true
    })
  } catch (err) {
    // Keep other transfers independent. The next pass can retry this
    // event because the receipt rolled back with the outbox insert.
    log.error({ err, jobId }, 'Failed to record an exhausted handoff event')
    return false
  }
}
