/**
 * Dispatcher guards (support platform §4.6, Slice 5d-ii): the checks the
 * dispatcher consults before starting a run — the trigger channel scope, the
 * ticket-status-category scope, an audience condition, and a send window (all
 * pure, no DB), the per-person frequency cap, and the customer_facing
 * exclusive lock (both DB reads) — plus the transaction-scoped frequency-cap
 * claim (claimFrequencyCapSlot) runWorkflow uses to make that cap race-proof
 * under concurrency. Kept out of the dispatcher/engine so the dispatcher's
 * flow (human gate, class split, first-match) unit-tests without a DB, and so
 * the advisory-lock key format has one owner instead of drifting between
 * callers.
 */
import {
  db,
  and,
  eq,
  gte,
  inArray,
  count,
  sql,
  workflows,
  workflowRuns,
  workflowRunEvents,
  conversationMessages,
  events,
  assistantInvolvements,
  jobQueue,
  type Workflow,
  type WorkflowRun,
  type Transaction,
  type BlockReplyMetadata,
} from '@/lib/server/db'
import type { ConversationId, PrincipalId, ConversationMessageId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import {
  evaluateCondition,
  type ConditionContext,
  type WorkflowCondition,
} from '@/lib/shared/workflows/condition.evaluator'
import type { HandoffOrigin } from '@/lib/server/events/dispatch'
import type { AssistantWait } from './workflow-wait-queue'
import type { AssistantWaitEvent } from './workflow-assistant-wait'
import type { FrequencyCap, SendWindow } from './workflow.schemas'
// Type-only: dispatcher.ts imports several guards from this module at
// runtime, so a value-level import back the other way would cycle — a
// `import type` is erased at compile time and creates no such cycle.
import type { WorkflowTrigger } from './dispatcher'

const log = logger.child({ component: 'workflow-dispatcher-guards' })

type Executor = typeof db | Transaction

/**
 * `workflow`'s frequency cap, normalized: a missing cap and a stored
 * 'unlimited' one (the no-op value the builder never actually writes, see
 * workflow-graph.ts) both read as undefined, so callers only ever need to
 * handle the "there's a real cap to enforce" case.
 */
export function readFrequencyCap(workflow: Workflow): FrequencyCap | undefined {
  const cap = (workflow.triggerSettings as { frequencyCap?: FrequencyCap }).frequencyCap
  return cap && cap.type !== 'unlimited' ? cap : undefined
}

/**
 * Whether `workflow` has a per-person frequency cap that actually needs
 * enforcing (i.e. configured and not 'unlimited'). Exported so callers that
 * pay for extra work only when a cap exists (runWorkflow's race-proofing
 * advisory lock) can gate on it without duplicating triggerSettings' shape.
 */
export function hasFrequencyCap(workflow: Workflow): boolean {
  return readFrequencyCap(workflow) !== undefined
}

/**
 * Whether a per-person frequency cap permits another run of `workflow` for
 * `subjectPrincipalId`. Caps count 'started' run events. No cap (or an anonymous
 * subject a per-person cap can't key on) is always allowed.
 *
 * `executor` defaults to the module-level `db` for the dispatcher's cheap
 * pre-check (read-then-act, not race-proof on its own); runWorkflow passes
 * its transaction handle instead to re-check authoritatively after taking the
 * per-(workflow, person) advisory lock, so the two calls observe a
 * consistent count instead of racing.
 */
export async function frequencyCapAllows(
  workflow: Workflow,
  subjectPrincipalId: PrincipalId | null,
  executor: Executor = db
): Promise<boolean> {
  const cap = readFrequencyCap(workflow)
  if (!cap) return true
  if (!subjectPrincipalId) return true

  const filters = [
    eq(workflowRunEvents.workflowId, workflow.id),
    eq(workflowRunEvents.subjectPrincipalId, subjectPrincipalId),
    eq(workflowRunEvents.kind, 'started'),
  ]
  if (cap.type === 'once_per_days') {
    filters.push(gte(workflowRunEvents.at, new Date(Date.now() - cap.days * 86_400_000)))
  }
  const [{ n }] = await executor
    .select({ n: count() })
    .from(workflowRunEvents)
    .where(and(...filters))

  if (cap.type === 'n_total') return n < cap.count
  // once / once_per_days: allowed only with no prior run in scope.
  return n === 0
}

/**
 * Claim the per-(workflow, person) frequency-cap slot inside `tx`, for a
 * workflow runWorkflow has already determined needs the race-proofing (see
 * hasFrequencyCap): takes a pg_advisory_xact_lock keyed on
 * `${workflowId}:${subjectPrincipalId}` (session-reentrant, so it never
 * self-deadlocks; releases automatically at commit or rollback) to serialize
 * concurrent triggers for that exact pair, then re-checks the cap
 * authoritatively under that lock via frequencyCapAllows. Returns whether the
 * caller may proceed with the run insert — false means the cap is exhausted
 * on this authoritative recheck, unlike the dispatcher's own
 * frequencyCapAllows call, which is only a cheap pre-check (see its own doc
 * comment). The lock-key format is owned here, alongside the cap-count read
 * it pairs with, so it can't drift between callers the way an inline literal
 * in each call site could.
 */
export async function claimFrequencyCapSlot(
  tx: Transaction,
  workflow: Workflow,
  subjectPrincipalId: PrincipalId
): Promise<boolean> {
  const lockKey = `${workflow.id}:${subjectPrincipalId}`
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`)
  return frequencyCapAllows(workflow, subjectPrincipalId, tx)
}

/**
 * Whether the workflow's `triggerSettings.channels` allows `channel`. The
 * builder writes a non-empty array of channel values (messenger/email)
 * to scope a trigger to specific channels; empty means "all
 * channels". Defensive by construction: a missing, non-array, or empty
 * `channels` (or an unresolvable `channel`) always allows.
 */
export function channelAllows(workflow: Workflow, channel: string | null | undefined): boolean {
  const channels = workflow.triggerSettings.channels
  if (!Array.isArray(channels) || channels.length === 0) return true
  if (!channel) return true
  return channels.includes(channel)
}

/**
 * Whether `workflow`'s `triggerSettings.ticketStatusCategory` (ticket
 * triggers extension — workflow.schemas.ts's ticketStatusCategorySchema)
 * permits this dispatch. Only ever restricts `ticket.status_changed`; every
 * other trigger type (including the trigger's own OTHER ticket type,
 * ticket.created) always allows, same as channelAllows/audienceAllows'
 * "nothing configured, or not applicable -> allow" stance. Pure — no DB/
 * condition-context access, just the trigger + the workflow's own stored
 * settings — same as channelAllows above, so it lives alongside it rather
 * than in the dispatcher itself.
 */
export function ticketStatusCategoryAllows(workflow: Workflow, trigger: WorkflowTrigger): boolean {
  if (trigger.triggerType !== 'ticket.status_changed') return true
  const configured = workflow.triggerSettings.ticketStatusCategory
  if (typeof configured !== 'string') return true // "Any status change" (unset)
  return trigger.ticketStatusCategory === configured
}

/**
 * Whether `workflow`'s `triggerSettings.pagePath` (page.visited trigger —
 * workflow.schemas.ts's triggerSettingsSchema) permits this dispatch. Only
 * ever restricts `page.visited`; every other trigger type always allows,
 * same "not applicable -> allow" stance as the guards above. Matching is
 * exact on the URL pathname, or a prefix match when the configured pattern
 * ends in `*` (`/docs/*` matches `/docs/getting-started`). An unset/empty
 * pagePath means "any page". Pure — no DB access, same as channelAllows.
 */
export function pagePathAllows(workflow: Workflow, trigger: WorkflowTrigger): boolean {
  if (trigger.triggerType !== 'page.visited') return true
  const configured = workflow.triggerSettings.pagePath
  if (typeof configured !== 'string' || configured.length === 0) return true // "Any page" (unset)
  const path = trigger.pagePath
  if (!path) return false
  if (configured.endsWith('*')) return path.startsWith(configured.slice(0, -1))
  return path === configured
}

/** Workflow ids already logged for an unenforceable stored `audience` this
 *  process's lifetime — keeps a corrupted/malformed audience from spamming
 *  the log on every dispatch to the same workflow, while still surfacing it
 *  once. Module-level (not per-call) is fine: this is a diagnostic, not a
 *  correctness mechanism, and a process restart re-warns harmlessly. */
const warnedAudienceWorkflowIds = new Set<string>()

/**
 * Whether `workflow`'s `triggerSettings.audience` (see workflow.schemas.ts's
 * doc) matches the dispatch-resolved `ctx` — the SAME ConditionContext every
 * other condition in the run reads, so an audience predicate sees the exact
 * snapshot the workflow's own graph conditions do. No audience configured
 * (absent/null) always allows.
 *
 * Defensive by the settings-bag philosophy the rest of this module follows
 * (readFrequencyCap, channelAllows): a stored `audience` too malformed to be
 * a condition (not a plain object — a stray string/number/array from a raw
 * API write, say) allows through rather than silently blocking every future
 * dispatch of the workflow, logging once per workflow id so the bad value is
 * still discoverable. A well-formed-but-nonsensical condition (an unknown
 * field, say) isn't this module's concern — evaluateCondition's own
 * defensive contract (unknown field/type-mismatch -> non-match, never throw)
 * already handles that without help here.
 */
export function audienceAllows(workflow: Workflow, ctx: ConditionContext): boolean {
  const audience = workflow.triggerSettings.audience
  if (audience === undefined || audience === null) return true
  if (typeof audience !== 'object' || Array.isArray(audience)) {
    if (!warnedAudienceWorkflowIds.has(workflow.id)) {
      warnedAudienceWorkflowIds.add(workflow.id)
      log.error(
        { workflowId: workflow.id },
        'stored triggerSettings.audience is not a condition; allowing'
      )
    }
    return true
  }
  return evaluateCondition(audience as WorkflowCondition, ctx)
}

/**
 * Whether `workflow`'s `triggerSettings.sendWindow` (see workflow.schemas.ts's
 * doc) permits dispatch right now, off `ctx.officeHours` — the same
 * office-hours snapshot resolveConditionContext already resolved for this
 * trigger (via getOfficeHoursSchedule + isWithinOfficeHours), reused here
 * instead of a second schedule read so this guard costs nothing extra. No
 * window configured ('any', or an absent/unrecognized value) always allows.
 * `ctx.officeHours` unresolved (null — shouldn't happen in practice, since
 * resolveConditionContext always sets it, but the field is optional in the
 * type) allows through, matching this module's fail-open stance on anything
 * it can't actually evaluate.
 */
export function sendWindowAllows(workflow: Workflow, ctx: ConditionContext): boolean {
  const sendWindow = workflow.triggerSettings.sendWindow as SendWindow | undefined
  if (sendWindow !== 'inside_office_hours' && sendWindow !== 'outside_office_hours') return true
  if (ctx.officeHours === null || ctx.officeHours === undefined) return true
  return sendWindow === 'inside_office_hours' ? ctx.officeHours : !ctx.officeHours
}

/**
 * Whether a customer_facing run is already live (running or waiting) on the
 * conversation — the exclusive lock. Background runs never lock, so the join
 * filters to customer_facing.
 */
export async function hasActiveCustomerFacingRun(conversationId: ConversationId): Promise<boolean> {
  const [row] = await db
    .select({ id: workflowRuns.id })
    .from(workflowRuns)
    .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id))
    .where(
      and(
        eq(workflowRuns.conversationId, conversationId),
        inArray(workflowRuns.state, ['running', 'waiting']),
        eq(workflows.class, 'customer_facing')
      )
    )
    .limit(1)
  return Boolean(row)
}

// A prior AI outcome or close cannot answer a newer manual AI wait. Check
// the same boundary on interruption. With no event or cutoff, keep the
// usual behaviour for older jobs and runs.
export function unseenByManualRun(
  conversationId: ConversationId,
  type: 'message.created' | AssistantWaitEvent,
  eventId: string
) {
  return sql`NOT EXISTS (
    SELECT 1 FROM ${events}
    WHERE ${events.eventId} = ${eventId}
      AND ${events.entityId} = ${conversationId}
      AND ${events.type} = ${type}
      AND ${events.id} <= (${workflowRuns.cursor}->>'manualThroughEvent')::bigint
  )`
}

/**
 * A transfer commits before its classifier can publish the handoff event.
 * A handoff and a teammate close enqueue under the same row lock.
 * Compare their original jobs regardless of delivery order or retries.
 * Older closes have no dispatch job ID. Both rows then used the same
 * PostgreSQL transaction timestamp, which rules out a rebuilt job.
 */
export function savedHandoffBeforeClose(
  conversationId: ConversationId,
  closeEventId: string,
  wait: AssistantWait
) {
  return savedHandoffForWait(db, conversationId, { wait, closeEventId })
}

export async function savedHandoffForWait(
  executor: Executor,
  conversationId: ConversationId,
  options: { since?: Date; until?: Date; wait?: AssistantWait; closeEventId?: string }
) {
  const { since, until, wait, closeEventId } = options
  // A direct turn can finish before its wait is saved. Look up all transfers
  // on this chat, then use the queue's (queue, dedupe_key) index.
  const transfers = await executor
    .select({ id: assistantInvolvements.id, endedAt: assistantInvolvements.endedAt })
    .from(assistantInvolvements)
    .where(
      and(
        eq(assistantInvolvements.conversationId, conversationId),
        eq(assistantInvolvements.status, 'handed_off')
      )
    )
  if (!transfers.length) return false
  const beforeClose = closeEventId
    ? sql`${jobQueue.id} < (
        select j.id from job_queue j
        join events e on e.event_id = ${closeEventId}
          and coalesce(e.context->>'dispatchJobId' = j.job_id, e.occurred_at = j.created_at)
        where j.queue = 'event-dispatch' and j.dedupe_key = ${'event-dispatch:' + closeEventId}
          and e.entity_type = 'conversation' and e.entity_id = ${conversationId}
          and e.type = 'conversation.status_changed' and e.payload->>'newStatus' = 'closed'
      )`
    : undefined
  const jobs = await executor
    .select({
      key: jobQueue.dedupeKey,
      origin: sql<HandoffOrigin>`${jobQueue.payload}->'origin'`,
    })
    .from(jobQueue)
    .where(
      and(
        eq(jobQueue.queue, 'assistant-handoff'),
        inArray(
          jobQueue.dedupeKey,
          transfers.map((t) => t.id)
        ),
        beforeClose
      )
    )
  const origins = new Map(jobs.map((job) => [job.key, job.origin]))
  return transfers.some(({ id, endedAt }) => {
    const origin = origins.get(id)
    if (origin)
      return !!wait && origin.handoffRunId === wait.runId && origin.handoffWaitSeq === wait.waitSeq
    // Transfers can predate the queue. A close still needs both original jobs to prove order.
    return !closeEventId && !!since && !!endedAt && endedAt >= since && (!until || endedAt <= until)
  })
}

/**
 * The conversation's parked customer-facing run, or null — event-trigger.ts's
 * resume-vs-interrupt check (Phase C, slice C-1). Filters `state = 'waiting'`
 * only (a 'running' row has nothing parked to match a reply against) and
 * reads `workflowRuns.customerFacing` directly (denormalized at run-insert
 * time, per the schema doc) rather than joining `workflows` the way
 * hasActiveCustomerFacingRun does — the exclusive-lock partial index means at
 * most one row can ever match, so there is nothing a join could additionally
 * narrow here. Served by the existing `workflow_runs_conversation_state_idx`
 * (conversationId, state) index; the one indexed lookup the contract calls
 * for on every visitor message.created.
 *
 * Selects only `id` + `cursor` (not the full row, which includes the
 * multi-KB `graph` snapshot) — both call sites (event-trigger.ts's
 * tryResumeInputWait/tryResumeAssistantWait) only ever read `run.id` and
 * `readCursor(run)`, and readCursor's own parameter type
 * (`Pick<WorkflowRun, 'cursor'>`) already only needs the latter.
 */
export async function findWaitingCustomerFacingRun(
  conversationId: ConversationId,
  cause?: { id: string; type: AssistantWaitEvent },
  executor: Executor = db
): Promise<Pick<WorkflowRun, 'id' | 'cursor'> | null> {
  const [row] = await executor
    .select({ id: workflowRuns.id, cursor: workflowRuns.cursor })
    .from(workflowRuns)
    .where(
      and(
        eq(workflowRuns.conversationId, conversationId),
        eq(workflowRuns.state, 'waiting'),
        eq(workflowRuns.customerFacing, true),
        cause ? unseenByManualRun(conversationId, cause.type, cause.id) : undefined
      )
    )
    .limit(1)
  return row ?? null
}

/**
 * A message's stored structured reply, by primary key — the narrow second
 * read event-trigger.ts's resume-vs-interrupt check makes, and ONLY after
 * findWaitingCustomerFacingRun above found an actual candidate to match
 * against; an ordinary message.created event (the overwhelming majority, no
 * waiting customer_facing run on the conversation) never reaches this.
 */
export async function readMessageBlockReply(
  messageId: ConversationMessageId
): Promise<BlockReplyMetadata | null> {
  const [row] = await db
    .select({ metadata: conversationMessages.metadata })
    .from(conversationMessages)
    .where(eq(conversationMessages.id, messageId))
    .limit(1)
  return row?.metadata?.blockReply ?? null
}
