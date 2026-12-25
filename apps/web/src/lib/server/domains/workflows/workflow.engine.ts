/**
 * The workflow run engine (support platform §4.6, Slice 5d-i). runWorkflow takes
 * one workflow + a resolved condition snapshot, walks its graph, executes the
 * planned actions through the shared executor, and records the run + its timeline.
 * It is the single-workflow half of the dispatcher; the dispatcher (5d-ii) does
 * the human-actor gate, class split (customer_facing exclusive vs background
 * parallel), and frequency caps around it; durable-wait resume (5e) continues a
 * run from its cursor.
 *
 * Actions run under a service actor with admin authority — a workflow is
 * admin-configured automation acting on the workspace's behalf, mirroring the
 * full-API-key service principal. A failed action is logged on the timeline.
 * Action failures stop by default. Infrastructure retries have a separate
 * guard so a failed park cannot repeat a message or webhook.
 */
import {
  db,
  and,
  count,
  lte,
  conversationMessages,
  eq,
  ne,
  desc,
  events,
  inArray,
  sql,
  workflowRuns,
  workflows,
  isNull,
  conversations,
  type Transaction,
  type Conversation,
  type Workflow,
  type WorkflowRun,
} from '@/lib/server/db'
import type { ConversationId, PrincipalId } from '@quackback/ids'
import type { Actor } from '@/lib/server/policy/types'
import { conversationFilter } from '@/lib/server/policy/conversations'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { boundedServiceActor } from '@/lib/server/policy/service-actor'
import { logger } from '@/lib/server/logger'
import { isFeaturePaused } from '@/lib/server/domains/plan-limits/plan-limits.service'
import { runWithAuditAttribution, workflowAttribution } from '@/lib/server/audit/attribution'
import { isUniqueViolation } from '@/lib/server/utils'
import { watchTeam } from '../conversation/routing/team-watch'
import { humanReply } from '@/lib/server/messages/reply-rule'
import { earliestHumanReplyAfter } from '../sla/sla.messages'
import { routesIncomingEmail } from './email-routing'
import { mayStart, supersededDuringPause } from './workflow-pause'
import type { SlaApproachingBreachEvent } from '@/lib/server/events/types'
import { slaWarningSkipReason } from '@/lib/server/domains/sla/sla-warning-clock'
import {
  needsReminderReview,
  publicReplyCount,
  SilenceEnded,
  silenceSkipReason,
} from './workflow-silence'
import { captureMessageFacts, pinnedRunValues, withMessageFacts } from './workflow-values'
import { applyAction, type ResolvedBlockDeps } from './action.executor'
import { walkWorkflow, type WorkflowGraph, type WalkResult } from '@/lib/shared/workflows/graph'
import type {
  ConditionContext,
  BlockAnswer,
  AssistantOutcome,
} from '@/lib/shared/workflows/condition.evaluator'
import { getWorkflow } from './workflow.service'
import { resolveConditionContext } from './condition.context'
import { resolveWorkflowVariables } from './workflow-variables'
import { resolveCustomerLanguage, workflowMessagesTranslate } from './workflow-translation-language'
import {
  AssignmentOrder,
  assignmentField,
  teamWatchSeconds,
  guardsAssignments,
  finishAssignment,
  ownersAtStart,
  type AssignmentTurn,
} from './workflow-assignment'
import type { DispatchProgress } from './workflow-dispatch-progress'
import { logRunEvent } from './workflow-run-events'
import { failurePolicy, handleActionFailure, interruptWithReason } from './workflow-failure'
import {
  beginAction,
  checkpoint,
  continuePlan,
  finishAction,
  holdsClaim,
  runningClaim,
  settleRunning,
  ownsJob,
  startCheckpoint,
} from './workflow-checkpoint'
import { AUTOMATION_PERMISSIONS } from './workflow-actor-permissions'
import { ensureAssistantPrincipal } from '@/lib/server/domains/assistant/assistant.principal'
import { captureArrivingRating, ratingWindow, savedRating } from './workflow-rating'
import {
  scheduleWorkflowResume,
  readCursor,
  type WaitCursor,
  type InputWaitCursor,
  type WaitKind,
} from './workflow-wait-queue'
import {
  hasFrequencyCap,
  claimFrequencyCapSlot,
  findWaitingCustomerFacingRun,
} from './dispatcher.guards'
import { getWorkflowAbandonedAutoCloseSettings } from '@/lib/server/domains/settings/settings.workflows'

const log = logger.child({ component: 'workflow-engine' })

function workflowActor(): Actor {
  return boundedServiceActor(AUTOMATION_PERMISSIONS)
}

/** The conversation's visitor, as an Actor — for the one action
 *  (`record_csat`) that must run as the customer, not the run's own service
 *  actor: `recordCsat` requires its caller to BE the conversation's visitor
 *  (amendment 1), and the emitted csat_submitted event needs a human actor so
 *  it can legitimately trigger other workflows. `principalType: 'anonymous'`
 *  is a safe default here (an identified visitor's real type doesn't change
 *  the ownership check either path relies on — see assertConversationVisible /
 *  recordCsat's own `actor.principalId !== conversation.visitorPrincipalId`
 *  check), only `toEventActor` cares that it isn't 'service'. */
function visitorActor(visitorPrincipalId: PrincipalId | null): Actor {
  return {
    principalId: visitorPrincipalId,
    role: null,
    principalType: 'anonymous',
    segmentIds: new Set(),
  }
}

/** Read a stored graph defensively: a malformed shape becomes an empty graph
 *  (no nodes) so the walk simply produces nothing rather than throwing. Takes
 *  the raw jsonb value directly (a workflow's live graph, or a run's pinned
 *  snapshot of one) rather than a Workflow, so the same defensive handling
 *  covers both call sites in this module. */
function readGraph(graph: unknown): WorkflowGraph {
  const g = graph as Partial<WorkflowGraph> | null
  return {
    nodes: Array.isArray(g?.nodes) ? g!.nodes : [],
    edges: Array.isArray(g?.edges) ? g!.edges : [],
  }
}

/** Re-select a run by id. Used after a guarded settle update affects zero rows
 *  (someone else already moved the run on) to return its current row instead
 *  of the stale one the caller started from. Null when the row itself is gone
 *  (the conversation's cascade delete can remove it mid-settle). */
export async function currentRun(runId: WorkflowRun['id']): Promise<WorkflowRun | null> {
  const [row] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, runId)).limit(1)
  return row ?? null
}

/** Resolve the first segment against the event snapshot, before any sibling acts. */
export function planWorkflow(
  workflow: Workflow,
  ctx: ConditionContext,
  progress?: DispatchProgress
): WalkResult | null {
  const plan = walkWorkflow(
    readGraph(workflow.graph),
    ctx,
    undefined,
    undefined,
    progress?.decideFor(workflow.id)
  )
  return plan.actions.length || plan.status === 'waiting' ? plan : null
}

/** Resolve variables, sender and translation once for all blocks in a segment. */
async function prepareBlocks(
  plan: WalkResult,
  workflow: Workflow,
  conversationId: ConversationId,
  autoTranslate: boolean
): Promise<ResolvedBlockDeps | undefined> {
  if (!plan.actions.some((a) => a.type === 'send_block')) return undefined
  const [variables, assistant, language] = await Promise.all([
    resolveWorkflowVariables(conversationId),
    ensureAssistantPrincipal(),
    autoTranslate ? resolveCustomerLanguage(conversationId) : null,
  ])
  return {
    variables,
    assistant,
    translation: language?.translate
      ? {
          workflowId: workflow.id,
          sourceLocale: language.mainLanguage,
          targetLocale: language.locale,
        }
      : null,
  }
}

// Visitor writes update this conversation before inserting their outbox
// events. Serialize with that write until the manual run exists. Queue
// order, client timestamps and the order of message UUIDs can all differ.
async function manualStartCursor(tx: Transaction, conversationId: ConversationId) {
  await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .for('no key update')
  const [last] = await tx
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.entityType, 'conversation_message'), eq(events.entityId, conversationId)))
    .orderBy(desc(events.id))
    .limit(1)
  return last ? { manualThroughEvent: last.id.toString() } : {}
}

export interface RunWorkflowOptions {
  /** An explicit inbox action has no queue job to retry a failed send. */
  manual?: boolean
  /** Set by automatic dispatch only. A manual run has no opening event. */
  fromConversationCreated?: boolean
  fromAssistantHandoff?: boolean
  silenceSinceAt?: string
  slaWarning?: SlaApproachingBreachEvent
  progress?: DispatchProgress
  assignment?: AssignmentTurn
  /** A background plan prepared from this workflow and the same context. */
  plan?: WalkResult
  conversationId: ConversationId
  /** The person the run acts on, for per-person frequency caps. */
  subjectPrincipalId?: PrincipalId | null
}

/**
 * Run one workflow against a conversation. Walks the graph, runs the planned
 * actions, and records a workflow_run + timeline. Returns null when the walk
 * produces no actions and isn't waiting (an entry that matches nothing is a
 * silent no-op), OR when the customer_facing exclusive lock was lost, OR when
 * a frequency cap denied the run on its authoritative re-check (see below). On
 * a wait the run is left in state 'waiting' with the resume node in its
 * cursor; Slice 5e schedules the timer and resumes. The run also pins a copy
 * of the workflow's graph at insert time (see the `graph` field below), and a
 * resume later walks that snapshot rather than the workflow's live graph.
 *

 * customer_facing exclusive lock: the dispatcher's hasActiveCustomerFacingRun
 * is only a cheap pre-check, so two triggers can both pass it and race here —
 * the partial unique index on workflow_runs is the real lock, and losing that
 * race (a 23505) is treated the same as never having matched.
 *
 * Frequency cap: the dispatcher's frequencyCapAllows call is the same kind of
 * cheap pre-check (read-then-act), so two concurrent triggers for the same
 * (workflow, person) can both pass it before either's run is inserted,
 * over-running a 'once'/'once_per_days'/'n_total' cap. When the workflow has
 * a cap configured (hasFrequencyCap) and the trigger has a real subject to
 * key on, the run insert is preceded — inside the same transaction — by
 * dispatcher.guards.ts's claimFrequencyCapSlot: a pg_advisory_xact_lock keyed
 * on (workflowId, subjectPrincipalId) plus an authoritative re-check of the
 * cap. The lock serializes concurrent triggers for that exact pair
 * (session-reentrant, so it never self-deadlocks) and releases automatically
 * at commit or rollback. An uncapped workflow (the common case) skips the
 * lock entirely — nothing to race over, and paying a session-level lock on
 * every run would be pure overhead. The 'started' run event is logged inside
 * this same transaction (not after it, as before): a crash between the run
 * insert and the event insert used to leave a run the cap count couldn't
 * see, silently under-enforcing the cap.
 */
export async function runWorkflow(
  workflow: Workflow,
  ctx: ConditionContext,
  opts: RunWorkflowOptions
): Promise<WorkflowRun | null> {
  // Paused after the plan limits grace: no run starts, by trigger or by hand.
  if (await isFeaturePaused('workflows')) return null
  const plan = opts.plan ?? planWorkflow(workflow, ctx)
  if (!plan) return null

  // Read before the run's transaction, which holds the only pooled connection.
  const autoTranslate = await workflowMessagesTranslate()
  const messageFacts =
    plan.status === 'waiting' ? captureMessageFacts(readGraph(workflow.graph), ctx) : {}
  // A failed lookup has sent nothing. Leave the job free to retry, without
  // consuming a frequency-cap slot or the customer's exclusive run.
  const blocks = await prepareBlocks(plan, workflow, opts.conversationId, autoTranslate)
  const subjectPrincipalId = opts.subjectPrincipalId ?? null
  const gateOnFrequencyCap = subjectPrincipalId !== null && hasFrequencyCap(workflow)
  const watchFor = teamWatchSeconds(readGraph(workflow.graph), plan)
  // A human can take the handoff before this job even starts. The first
  // agent assignment must claim an empty slot. Reuse the same guarded
  // writes after a wait or retry, including for customer-facing rules.
  const original = opts.progress?.originalOwners ?? ownersAtStart(ctx)
  const owners = opts.fromAssistantHandoff
    ? { ...original, agent: null }
    : guardsAssignments(workflow)
      ? original
      : undefined

  let run: WorkflowRun | null
  try {
    // In its own transaction (a savepoint if the caller is already in one) so a
    // lost race here rolls back just this insert, not a surrounding transaction
    // (a caught unique violation would otherwise abort an enclosing one).
    run = await db.transaction(async (tx) => {
      if (!(await mayStart(tx, workflow, opts.progress?.occurredAt))) return null
      if (opts.silenceSinceAt !== undefined) {
        const reason = await silenceSkipReason(
          tx,
          workflow,
          opts.conversationId,
          opts.silenceSinceAt
        )
        if (reason) {
          await opts.progress?.skipTarget(tx, workflow.id, reason)
          log.info({ workflowId: workflow.id, reason }, 'Skipped silence trigger')
          return null
        }
      }
      if (opts.slaWarning) {
        const reason = await slaWarningSkipReason(tx, opts.slaWarning)
        if (reason) {
          await opts.progress?.skipWarning(tx, workflow.id, reason)
          return null
        }
      }
      if (gateOnFrequencyCap && subjectPrincipalId) {
        if (!(await claimFrequencyCapSlot(tx, workflow, subjectPrincipalId))) return null
      }

      const [inserted] = await tx
        .insert(workflowRuns)
        .values({
          workflowId: workflow.id,
          conversationId: opts.conversationId,
          subjectPrincipalId,
          state: 'running',
          customerFacing: workflow.class === 'customer_facing',
          // Pin the actual origin across edits and waits.
          cursor: {
            ...(autoTranslate ? { autoTranslate: true } : {}),
            ...messageFacts,
            ...(opts.silenceSinceAt !== undefined
              ? { silenceReplies: await publicReplyCount(tx, opts.conversationId) }
              : plan.status === 'waiting' && (plan.waitKind ?? 'timer') === 'timer'
                ? { reminderReview: 'unnecessary' }
                : {}),
            ...(opts.manual ? await manualStartCursor(tx, opts.conversationId) : {}),
            ...failurePolicy(workflow.triggerSettings),
            ...(owners ? { owners } : {}),
            ...(watchFor
              ? { teamVersion: await watchTeam(tx, opts.conversationId, watchFor) }
              : {}),
            ...(ctx.conversation.inboundAddress
              ? { initialTeamAssignment: routesIncomingEmail(workflow) }
              : {}),
            ...startCheckpoint(opts.progress?.jobId, plan),
            ...(opts.fromConversationCreated ? { fromConversationCreated: true } : {}),
            ...(opts.fromAssistantHandoff ? { fromAssistantHandoff: true } : {}),
          },
          // Pin the run to the graph as it exists right now. A resume later
          // walks this snapshot, not whatever the workflow has become by then
          // (see resumeWorkflowRun); it is identical to the live graph at this
          // instant, so the initial walk above needed no change.
          graph: workflow.graph,
        })
        .returning()
      // Same transaction as the run insert (see doc comment above) — not a
      // separate call after commit.
      await opts.progress?.recordStart(tx, workflow, inserted.id)
      await logRunEvent(inserted.id, workflow.id, subjectPrincipalId, 'started', tx)
      return inserted
    })
  } catch (err) {
    if (!isUniqueViolation(err)) throw err
    log.debug(
      { workflowId: workflow.id, conversationId: opts.conversationId },
      'customer_facing lock lost to a concurrent run, skipping'
    )
    return null
  }
  opts.assignment?.started()
  if (!run) return null // frequency cap denied on the authoritative re-check

  return applyPlanAndSettle(
    run,
    workflow,
    plan,
    opts.conversationId,
    subjectPrincipalId,
    ctx,
    {
      started: false,
      firstPass: true,
      // Page visits dispatch directly from the analytics beacon, just as
      // inbox starts dispatch from the request. Neither has a retry job.
      directStart: opts.manual || workflow.triggerType === 'page.visited',
      assignment: opts.assignment,
      order: opts.assignment?.order,
    },
    blocks
  )
}

// Shared by all continuations of a single claim, including an immediately
// declined assistant handoff and an already answered rating.
type EffectState = {
  started: boolean
  /**
   * True for the claim that started the run, before it first parks. Email
   * routing's fallback runs once the dispatch that started the run has
   * finished, so only a team assignment reached in this pass decides the
   * conversation's first owner. One reached after a wait still applies past
   * the agent the fallback picked, but keeps a team a teammate chose meanwhile.
   */
  firstPass: boolean
  directStart?: boolean
  assignment?: AssignmentTurn
  order?: AssignmentOrder
}

/**
 * Run the actions of a walk plan then settle the run. On a wait,
 * persist the resume cursor and, for a timer wait, schedule the durable timer;
 * else mark it done. Shared by a fresh run and a resumed one.
 *
 * Both settle paths are guarded on `state = 'running'`: interruptWaitingRuns can
 * flip a run to 'interrupted' while its actions are still executing (a reply or
 * close lands mid-run), and that must win over this settle rather than get
 * overwritten. When the guarded update affects zero rows, the run was
 * interrupted concurrently: skip the run event and, on the waiting path, skip
 * scheduling a timer for a run that is no longer parked, and return the run's
 * current row instead of the stale one this function started with.
 *
 * `ctx` (Phase C, slice C-1) is the same resolved snapshot the walk itself ran
 * against — passed through purely so a `record_csat` action can be applied as
 * the conversation's VISITOR (ctx.conversation.visitorPrincipalId) rather than
 * the run's own service actor (see visitorActor's doc); every other action is
 * unaffected.
 * A queued job can retry a failed transition once its last action has
 * a durable receipt. Without one, restoring the old wait could repeat
 * an effect, so an unexpected error after a send still stops the run.
 */
function applyPlanAndSettle(
  run: WorkflowRun,
  workflow: Workflow,
  plan: WalkResult,
  conversationId: ConversationId,
  subjectPrincipalId: PrincipalId | null,
  ctx: ConditionContext,
  effects: EffectState,
  blocks?: ResolvedBlockDeps
): Promise<WorkflowRun | null> {
  // A run's actions are the workflow's changes, attributed to it by name, not
  // to whatever request or job happened to start or resume it.
  return runWithAuditAttribution(workflowAttribution(workflow), async () => {
    try {
      return await runPlanAndSettle(
        run,
        workflow,
        plan,
        conversationId,
        subjectPrincipalId,
        ctx,
        effects,
        blocks
      )
    } catch (err) {
      // A committed answer must never be rolled back to its input wait.
      // A redelivery can resume at the checkpoint before the decision.
      if (
        !effects.started ||
        canRetryTransition(run) ||
        (plan.status === 'refresh' && checkpoint(run))
      )
        throw err
      log.error(
        { err, workflowId: workflow.id, runId: run.id },
        'Workflow failed after an action may have committed'
      )
      // Only end this claim. Another worker may have taken it over.
      const interrupted = await interruptWithReason(run, 'resume_failed_after_side_effects')
      if (!interrupted) throw err
      return interrupted
    }
  })
}

/** Retain the checkpoint on a failed commit. Restoring the previous
 * wait would run the whole segment again, including any sent reply. */
function canRetryTransition(run: WorkflowRun) {
  const saved = checkpoint(run)
  return (
    !!saved?.jobId && !!saved.plan && !saved.inFlight && saved.next === saved.plan.actions.length
  )
}

// A teammate can start writing before the wait but commit afterwards.
// Compare just that older part of the transcript. Newer replies still
// interrupt by time, even if an older reply has since disappeared.
async function teammateRepliesThrough(
  executor: typeof db | Transaction,
  chat: ConversationId,
  through: Date
) {
  const [row] = await executor
    .select({ replies: count() })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, chat),
        eq(conversationMessages.isInternal, false),
        humanReply,
        lte(conversationMessages.createdAt, through)
      )
    )
  return row!.replies
}

async function parkAssistant(run: WorkflowRun, create: () => WaitCursor, deferAssistant = false) {
  const chat = run.conversationId
  if (!run.customerFacing || !chat) return parkRun(run, create(), deferAssistant)

  // BEGIN alone takes no snapshot. Pin it before stamping the wait so a
  // teammate reply committed while the count is blocked still interrupts.
  const saved = await db.transaction(
    async (tx) => {
      await tx.execute(sql`select 1`)
      const cursor = create()
      const replies = await teammateRepliesThrough(tx, chat, new Date(cursor.waitStartedAt))
      return { ...cursor, teammateRepliesAtWait: replies }
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' }
  )
  // The reply can hold the chat lock. Reserve the turn using a fresh view.
  return parkRun(run, saved, deferAssistant)
}

/** A visible wait must already have both its history and its wake-up job. */
function parkRun(run: WorkflowRun, cursor: WaitCursor, deferAssistant = false) {
  return db.transaction(async (tx) => {
    if (deferAssistant) {
      const { reserveWorkflowStep } = await import('./workflow-assistant-turn')
      await reserveWorkflowStep(tx, run, cursor.waitSeq)
    }
    const waiting = await settleRunning(run, { state: 'waiting', cursor: { ...cursor } }, tx)
    if (!waiting && deferAssistant) throw new Error('Lost workflow claim before recording AI wait')
    if (!waiting) return null
    await logRunEvent(run.id, run.workflowId, run.subjectPrincipalId, 'waiting', tx)
    if (cursor.waitKind === 'timer') {
      await scheduleWorkflowResume(run.id, cursor.waitSeconds, cursor.waitSeq, tx)
    } else if (readCursor(waiting).watchesRating && waiting.conversationId) {
      const picked = await captureArrivingRating(tx, waiting, waiting.conversationId, 'park')
      if (typeof picked !== 'string') return picked
    }
    return waiting
  })
}

/** Publish completion only if this worker still owns the run. */
export async function completeRunning(run: WorkflowRun, cycleStopped = false) {
  const done = await db.transaction(async (tx) => {
    const ended = await settleRunning(run, { state: 'done', endedAt: new Date() }, tx)
    if (!ended) return null
    if (cycleStopped)
      await logRunEvent(run.id, run.workflowId, run.subjectPrincipalId, 'cycle_stopped', tx)
    await logRunEvent(run.id, run.workflowId, run.subjectPrincipalId, 'completed', tx)
    return ended
  })
  return done ?? currentRun(run.id)
}

/** Read settings before opening a message transaction. Start the expiry
 * clock at the actual park, including after a slow translation. */
async function prepareResponseWait(run: WorkflowRun, plan: WalkResult) {
  const autoClose = await getWorkflowAbandonedAutoCloseSettings()
  const minutes = autoClose.enabled
    ? autoClose.waitMinutes
    : plan.waitKind === 'assistant'
      ? 10
      : null
  const prior = readCursor(run)
  return (blockMessageId: string | null, watchesRating = false) => {
    const now = Date.now()
    const base = {
      resumeNodeId: plan.resumeNodeId!,
      visitedNodeIds: plan.visitedNodeIds,
      expiresAt: minutes === null ? null : new Date(now + minutes * 60_000).toISOString(),
      waitSeconds: 0,
      waitSeq: (prior.waitSeq ?? 0) + 1,
      waitStartedAt: new Date(now).toISOString(),
      ...pinnedRunValues(prior),
    }
    return plan.waitKind === 'input'
      ? ({
          ...base,
          waitKind: 'input',
          blockMessageId: blockMessageId ?? '',
          blockKind: plan.blockKind!,
          allowTypingInterrupt: plan.allowTypingInterrupt ?? false,
          ...(watchesRating ? { watchesRating: true } : {}),
        } satisfies InputWaitCursor)
      : ({ ...base, waitKind: 'assistant' } satisfies WaitCursor)
  }
}

class RatingSuperseded extends Error {}

class HandoffClosed extends Error {}

// A survey can thank the customer without reopening their conversation.
// A new menu needs an open chat, including directly after the rating.
function handoffStep(action: WalkResult['actions'][number], afterRating: boolean) {
  if (action.type === 'snooze') return afterRating ? null : 'snooze'
  if (action.type !== 'send_block') return null
  if (action.block.kind === 'buttons') return 'reply_buttons'
  if (action.block.kind === 'message' && !afterRating) return 'message'
  return null
}

/** A correction keeps the first submission time. Check the score, the
 * close and the deadline, both before work and under the chat write lock. */
function ratingMatches(
  chat: Pick<Conversation, 'status' | 'resolvedAt' | 'csatRating' | 'csatSubmittedAt'>,
  rating: number,
  expiresAt?: string | null
) {
  const submitted = chat.csatSubmittedAt
  return (
    !!submitted &&
    chat.status === 'closed' &&
    chat.csatRating === rating &&
    (!chat.resolvedAt || chat.resolvedAt <= submitted) &&
    (!expiresAt || submitted.getTime() <= Date.parse(expiresAt))
  )
}

async function runPlanAndSettle(
  run: WorkflowRun,
  workflow: Workflow,
  plan: WalkResult,
  conversationId: ConversationId,
  subjectPrincipalId: PrincipalId | null,
  ctx: ConditionContext,
  effects: EffectState,
  blocks?: ResolvedBlockDeps
): Promise<WorkflowRun | null> {
  const actor = workflowActor()
  // Set only when a send_block action posts a message — the one block kind
  // that also parks (status 'waiting', waitKind 'input') stamps it onto the
  // InputWaitCursor below as the correlation key a customer's reply matches.
  const saved = checkpoint(run)
  let blockMessageId: string | null = null
  let assistantDeclined = saved?.assistantDeclined ?? false
  // A skipped prompt posted nothing, so no answer can resume its wait.
  let parkedBlockSkipped = saved?.parkedBlockSkipped ?? false

  const prior = readCursor(run)
  const autoTranslate = prior.autoTranslate === true
  const { silenceReplies } = prior
  const requireSilence =
    silenceReplies === undefined
      ? undefined
      : async (tx: Transaction) => {
          if ((await publicReplyCount(tx, conversationId)) !== silenceReplies)
            throw new SilenceEnded()
        }
  // Record the skip and advance the checkpoint in one transaction. Don't
  // adopt the new cursor if a different worker has taken the claim.
  const finishSkipped = async (index: number, kind: string) => {
    const skipped = { ...run }
    const outcome = { assistantDeclined, parkedBlockSkipped, effectsStarted: effects.started }
    const committed = await db.transaction(async (tx) => {
      if (!(await finishAction(skipped, index, outcome, tx))) return false
      await logRunEvent(run.id, workflow.id, subjectPrincipalId, kind, tx)
      return true
    })
    if (committed) run.cursor = skipped.cursor
    return committed
  }
  const first = saved?.next ?? 0
  if (first < plan.actions.length) {
    // A retry can start after the score was committed. Use the whole
    // segment, including completed steps. A later wait starts a new plan.
    const ratingIndex = plan.actions.findIndex((step) => step.type === 'record_csat')
    const resolvedBlockDeps =
      blocks ?? (await prepareBlocks(plan, workflow, conversationId, autoTranslate))
    for (let index = first; index < plan.actions.length; index++) {
      const action = plan.actions[index]!
      let skippedSla = false
      const interactive =
        action.type === 'send_block' &&
        plan.waitKind === 'input' &&
        action.nodeId === plan.resumeNodeId
      // A queue job can retry a failed lookup before touching its checkpoint.
      const queuedWait = interactive && saved ? await prepareResponseWait(run, plan) : null
      // The rating was already recorded with the wait. Check again at the
      // first follow-up, including on restart after the record_csat no-op.
      // Later actions can deliberately change the state of this chat.
      const rating = prior.ratingOnFile
      let beforeWrite: ((current: Conversation) => void) | undefined
      // A declined assistant can continue with a different plan. Its first
      // step must not mistake this workflow's own reopen for a new close.
      if (rating != null && ratingIndex >= 0 && index <= ratingIndex + 1) {
        const [current] = await db
          .select({
            status: conversations.status,
            resolvedAt: conversations.resolvedAt,
            csatRating: conversations.csatRating,
            csatSubmittedAt: conversations.csatSubmittedAt,
          })
          .from(conversations)
          .where(and(eq(conversations.id, conversationId), conversationFilter(actor)))
        // A crash can leave a committed reply awaiting its separate score
        // write. Only record_csat can repair it, and only on the same close.
        const missingScore =
          action.type === 'record_csat' &&
          current?.status === 'closed' &&
          current.csatRating == null &&
          !current.csatSubmittedAt &&
          prior.waitStartedAt &&
          (!current.resolvedAt || current.resolvedAt.getTime() <= Date.parse(prior.waitStartedAt))
        if (!current || (!missingScore && !ratingMatches(current, rating, prior.expiresAt))) {
          const late =
            current?.csatSubmittedAt && ratingWindow(prior, current.csatSubmittedAt) === 'late'
          return interruptWithReason(run, late ? 'rating_after_deadline' : 'rating_superseded')
        }
        beforeWrite = (chat) => {
          if (!ratingMatches(chat, rating, prior.expiresAt)) throw new RatingSuperseded()
        }
      }
      const afterRating = ratingIndex >= 0 && index > ratingIndex
      const handoff =
        prior.fromAssistantHandoff || prior.resumedHandoff ? handoffStep(action, afterRating) : null
      if (handoff) {
        // Take the status at the write, even if the plan was already running
        // when a teammate closed the chat. An explicit reopen still works.
        const check = beforeWrite
        beforeWrite = (chat) => {
          check?.(chat)
          if (chat.status === 'closed') throw new HandoffClosed()
        }
      }
      const field = assignmentField(action)
      const owners = field ? readCursor(run).owners : undefined
      if (owners && effects.assignment) await effects.assignment.write
      // A reply can still win after this read, so check again under
      // the conversation lock before committing a notice or close.
      if (
        silenceReplies !== undefined &&
        (await publicReplyCount(db, conversationId)) !== silenceReplies
      ) {
        return interruptWithReason(run, 'silence_ended')
      }
      // An AI turn reserved by this visitor's dispatch has no side
      // effect until the wait commits. It is safe to retry up to then.
      const deferAssistant =
        action.type === 'let_assistant_answer' &&
        plan.waitKind === 'assistant' &&
        !!saved &&
        (await import('./workflow-assistant-turn').then((m) =>
          m.hasTurnForJob(conversationId, saved.jobId)
        ))
      const prepareAssistant = deferAssistant ? await prepareResponseWait(run, plan) : null
      if (!(await (deferAssistant ? holdsClaim(run) : beginAction(run, action))))
        return currentRun(run.id)
      if (field && owners) {
        const winner = effects.order?.winners[field]
        if (winner && winner !== workflow.id) {
          if (
            !(await finishAssignment(
              run,
              index,
              effects.order,
              owners,
              undefined,
              `priority:${winner}`
            ))
          )
            return currentRun(run.id)
          if (effects.assignment?.last === index) effects.assignment.release()
          continue
        }
      }
      // Keep provisional progress off the live cursor until the note commits.
      const note = action.type === 'add_note' && saved ? { ...run } : null
      // A block and its checkpoint can commit before a later failure.
      let committedSend: WorkflowRun | null = null
      let insertedBlockId: string | null = null
      const previousEffects = effects.started
      try {
        // For a direct start, handle a settings failure as an action failure
        // before showing a question or leaving the run holding the chat.
        const prepareWait =
          queuedWait ??
          (interactive && effects.directStart ? await prepareResponseWait(run, plan) : null)
        // A prompt and its wait commit together even without a checkpoint.
        // Adopt any new cursor only after the message transaction commits.
        const sending = action.type === 'send_block' && (saved || prepareWait) ? { ...run } : null
        if (sending && !prepareWait) committedSend = sending
        if (
          !deferAssistant &&
          [
            'send_block',
            'add_note',
            'record_csat',
            'send_webhook',
            'let_assistant_answer',
          ].includes(action.type)
        ) {
          // Mark before the call, which may commit and then throw.
          effects.started = true
        }
        const actionActor =
          action.type === 'record_csat'
            ? visitorActor((ctx.conversation.visitorPrincipalId ?? null) as PrincipalId | null)
            : actor
        const agentWinner = effects.order?.winners.agent
        const result = await applyAction(action, {
          ...(afterRating ? { afterRating: true } : {}),
          ...(owners
            ? {
                assignment: {
                  expected: owners,
                  keepAgent: !!agentWinner && agentWinner !== workflow.id,
                },
              }
            : {}),
          conversationId,
          actor: actionActor,
          runId: run.id,
          workflowId: workflow.id,
          workflowName: workflow.name,
          ...(field && (prior.resumedHandoff || (owners && prior.fromAssistantHandoff))
            ? { guardClosedAssignment: true }
            : {}),
          ...(prior.fromAssistantHandoff || prior.resumedHandoff
            ? { fromAssistantHandoff: true }
            : {}),
          ...(action.type === 'assign_team' && prior.teamVersion
            ? {
                teamWatch: {
                  version: prior.teamVersion,
                  runId: run.id,
                  afterWait: !effects.firstPass,
                },
              }
            : {}),
          ...(action.type === 'assign_team' &&
          (prior.initialTeamAssignment ??
            (ctx.conversation.inboundAddress &&
              routesIncomingEmail({ ...workflow, graph: run.graph ?? workflow.graph })))
            ? effects.firstPass
              ? { initialTeamAssignment: true }
              : { keepTeam: true }
            : {}),
          subjectPrincipalId,
          resolvedBlockDeps,
          beforeWrite,
          onNoteInserted: note
            ? async (tx, current) => {
                beforeWrite?.(current)
                if (!(await finishAction(note, index, { effectsStarted: true }, tx))) {
                  throw new Error('Workflow lost its claim before saving a note')
                }
              }
            : undefined,
          deferAssistant,
          beforeClose: requireSilence,
          onBlockInserted: sending
            ? async (tx, id) => {
                await requireSilence?.(tx)
                // A visitor may answer a visible block before the job retries.
                // Make the prompt and its input wait visible in the same commit.
                const committed = prepareWait
                  ? await settleRunning(sending, { state: 'waiting', cursor: prepareWait(id) }, tx)
                  : await finishAction(sending, index, { effectsStarted: true }, tx)
                if (!committed) throw new Error('Workflow lost its claim before posting')
                insertedBlockId = id
                await logRunEvent(run.id, workflow.id, subjectPrincipalId, 'block_sent', tx)
                if (prepareWait)
                  await logRunEvent(run.id, workflow.id, subjectPrincipalId, 'waiting', tx)
              }
            : requireSilence,
        })
        if (prepareAssistant && !result.assistantDeclined) {
          return parkAssistant(run, () => prepareAssistant(null), true)
        }
        if (note) {
          run.cursor = note.cursor
          continue
        }
        if (owners || result.assignmentSkipped) {
          if (
            !(await finishAssignment(
              run,
              index,
              effects.order,
              owners,
              result.assigned,
              result.assignmentSkipped
            ))
          )
            return currentRun(run.id)
          if (effects.assignment?.last === index) effects.assignment.release()
          continue
        }
        if (action.type === 'set_attribute' && action.src === 'customer') effects.started = true
        if (result.blockMessageId) {
          blockMessageId = result.blockMessageId
          if (sending) {
            if (prepareWait) return currentRun(run.id)
            run.cursor = sending.cursor
            continue
          }
        }
        // Only the block the plan parks on (an input wait resumes at itself).
        const parksHere = plan.waitKind === 'input' && plan.resumeNodeId
        if (result.blockSkipped && 'nodeId' in action && action.nodeId === parksHere) {
          parkedBlockSkipped = true
        }
        skippedSla = result.slaSkipped === 'closed'
        if (result.assistantDeclined) assistantDeclined = true
      } catch (err) {
        if (handoff && err instanceof HandoffClosed) {
          effects.started = previousEffects
          // An unanswered menu cannot select a path, even if this step is retried.
          if (interactive) parkedBlockSkipped = true
          if (!(await finishSkipped(index, `handoff_skipped:closed:${handoff}`))) {
            return currentRun(run.id)
          }
          continue
        }
        // A reply supersedes this sequence even when action errors can continue.
        if (err instanceof RatingSuperseded) return interruptWithReason(run, 'rating_superseded')
        if (err instanceof SilenceEnded) return interruptWithReason(run, 'silence_ended')
        // The inbox response is built after commit. If that read failed,
        // trust only the checkpoint actually persisted by this attempt.
        if (note && note.cursor !== run.cursor) {
          const current = await currentRun(run.id)
          if (current && checkpoint(current)?.token === checkpoint(note)?.token) {
            run.cursor = current.cursor
            continue
          }
        }
        log.error({ err, action: action.type, workflowId: workflow.id }, 'workflow action failed')
        const failure = await handleActionFailure(run, action.type, index, err, {
          requiresAnswer: interactive,
          effectsStarted: effects.started,
        })
        if (failure === 'continue') {
          if (action.type === 'let_assistant_answer') assistantDeclined = true
          if (effects.assignment?.last === index) effects.assignment.release()
          continue
        }
        if (failure) return failure
        // The message and its checkpoint committed before the failure, so the
        // old claim no longer matches. The block was sent: carry on from the
        // committed checkpoint rather than leave the run stuck in 'running'.
        if (committedSend && insertedBlockId && (await holdsClaim(committedSend))) {
          blockMessageId = insertedBlockId
          run.cursor = committedSend.cursor
          continue
        }
        return currentRun(run.id)
      }
      const outcome = { assistantDeclined, parkedBlockSkipped, effectsStarted: effects.started }
      if (parkedBlockSkipped || skippedSla) {
        const kind = skippedSla ? 'sla_skipped:closed' : 'block_skipped'
        if (!(await finishSkipped(index, kind))) return currentRun(run.id)
      } else if (!(await finishAction(run, index, outcome))) {
        return currentRun(run.id)
      }
    }
  }

  if (plan.status === 'refresh') {
    // The write has succeeded and its checkpoint is durable. Read the
    // normalized attribute, consume the answer only once and save the
    // chosen path before attempting any action on it.
    const updated = await resolveConditionContext(conversationId)
    if (!updated) return interruptRunning(run)
    const next = walkPinned(run, updated, plan)
    if (!(await continuePlan(run, next))) return currentRun(run.id)
    return runPlanAndSettle(
      run,
      workflow,
      next,
      conversationId,
      subjectPrincipalId,
      updated,
      effects
    )
  }

  if (
    assistantDeclined &&
    plan.status === 'waiting' &&
    plan.waitKind === 'assistant' &&
    plan.resumeNodeId
  ) {
    const next = walkPinned(run, { ...ctx, assistantOutcome: 'escalated' }, plan, workflow.graph)
    if (!(await continuePlan(run, next))) return currentRun(run.id)
    return runPlanAndSettle(
      run,
      workflow,
      next,
      conversationId,
      subjectPrincipalId,
      {
        ...ctx,
        assistantOutcome: 'escalated',
      },
      effects
    )
  }

  // A skipped ask posted nothing. A csat step on a closed conversation was
  // skipped because this close was already asked (by the closing message, one
  // ask per close) or is already rated: it still branches on the rating,
  // taking the one on file now, or waiting for this close's rating however it
  // arrives (watchesRating). Any other skipped ask (an open conversation, a
  // non-csat block) ends the run: its paths hang off an answer nobody was
  // asked for, and a park would hold the customer-facing lock until it expired.
  let watchesRating = false
  if (parkedBlockSkipped) {
    const rating = plan.blockKind === 'csat' ? await readRatingOnFile(conversationId) : null
    if (rating?.closed && rating.answer) {
      return continueWithRating(
        run,
        workflow,
        plan,
        conversationId,
        subjectPrincipalId,
        ctx,
        {
          ...rating.answer,
        },
        effects
      )
    }
    if (!rating?.closed) return completeRunning(run)
    watchesRating = true
  }

  if (plan.status === 'waiting' && (plan.waitKind === 'input' || plan.waitKind === 'assistant')) {
    // Assistant turns, ratings requested elsewhere and legacy resumes
    // can wait without posting a new prompt in this transaction.
    const prepareWait = await prepareResponseWait(run, plan)
    const create = () => prepareWait(blockMessageId, watchesRating)
    const waiting =
      plan.waitKind === 'assistant'
        ? await parkAssistant(run, create)
        : await parkRun(run, create())
    return waiting ?? currentRun(run.id)
  }

  if (plan.status === 'waiting') {
    const waitSeconds = plan.waitSeconds ?? 0
    // Increments on every park in this run (starting from 0) so each wait gets
    // its own durable-timer job id instead of colliding with an earlier one.
    const waitSeq = (readCursor(run).waitSeq ?? 0) + 1
    const cursor: WaitCursor = {
      waitKind: 'timer',
      resumeNodeId: plan.resumeNodeId ?? null,
      visitedNodeIds: plan.visitedNodeIds,
      waitSeconds,
      waitSeq,
      waitStartedAt: new Date().toISOString(),
      // A skipped question or declined assistant alone does not
      // establish that the customer started a new turn.
      ...(silenceReplies !== undefined
        ? { silenceReplies }
        : prior.reminderReview === 'unnecessary'
          ? { reminderReview: 'unnecessary' as const }
          : {}),
      ...pinnedRunValues(readCursor(run)),
    }
    return (await parkRun(run, cursor)) ?? currentRun(run.id)
  }

  return completeRunning(run, plan.cycleStopped)
}

/** The conversation's status and the rating on file, as a csat answer. */
async function readRatingOnFile(
  conversationId: ConversationId
): Promise<{ closed: boolean; answer: Extract<BlockAnswer, { kind: 'csat' }> | null } | null> {
  const [row] = await db
    .select({
      status: conversations.status,
      rating: conversations.csatRating,
      comment: conversations.csatComment,
    })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1)
  if (!row) return null
  return {
    closed: row.status === 'closed',
    answer:
      row.rating == null
        ? null
        : { kind: 'csat', rating: row.rating, ...(row.comment ? { comment: row.comment } : {}) },
  }
}

/** Walk on from a csat step that did not ask, down the branch of `answer`. */
async function continueWithRating(
  run: WorkflowRun,
  workflow: Workflow,
  plan: WalkResult,
  conversationId: ConversationId,
  subjectPrincipalId: PrincipalId | null,
  ctx: ConditionContext,
  answer: Extract<BlockAnswer, { kind: 'csat' }>,
  effects: EffectState
): Promise<WorkflowRun | null> {
  const answered: ConditionContext = { ...ctx, blockAnswer: answer }
  const next = walkPinned(run, answered, plan, workflow.graph)
  if (!(await continuePlan(run, next))) return currentRun(run.id)
  return runPlanAndSettle(
    run,
    workflow,
    next,
    conversationId,
    subjectPrincipalId,
    answered,
    effects
  )
}

/**
 * A rating was recorded on the conversation, however it arrived (the closing
 * message's links, the rating page, the Messenger): resume the run whose csat
 * step is waiting for it, down the branch the rating picks. Called from the
 * conversation.csat_submitted event (event-trigger.ts).
 *
 * A step that did not ask (watchesRating, the closing message asked this close)
 * takes a rating saved for this wait. A step that asked takes a rating given after it asked, so a
 * rating from its own rating email's link answers it; an in-thread answer to
 * its block resumes it from the reply too, and the claim lets only one win.
 * Returns the resumed run, or null when nothing was waiting for a rating.
 */
export async function resumeRunWaitingOnRating(
  conversationId: ConversationId,
  rating: {
    rating: number
    comment?: string | null
    submittedAt: Date
    progress?: DispatchProgress
  }
): Promise<WorkflowRun | null> {
  const run = await findWaitingCustomerFacingRun(conversationId)
  if (!run) return null
  const cursor = readCursor(run)
  if (cursor.waitKind !== 'input' || cursor.blockKind !== 'csat') return null
  // The wait job queued with that score owns the follow-up.
  if (cursor.ratingOnFile != null) return null
  return resumeWorkflowRun(run.id, {
    ratingSubmittedAt: rating.submittedAt,
    blockAnswer: {
      kind: 'csat',
      rating: rating.rating,
      ...(rating.comment ? { comment: rating.comment } : {}),
    },
    expectedWaitSeq: cursor.waitSeq,
    progress: rating.progress,
    claimEvent: 'block_engaged',
  })
}

/** A concurrent interruption or takeover wins over this claim. */
async function interruptRunning(run: WorkflowRun): Promise<WorkflowRun | null> {
  const settled = await settleRunning(run, { state: 'interrupted', endedAt: new Date() })
  return settled ?? (await currentRun(run.id))
}

/** Bind the saved comparisons to the exact graph being walked. A claim
 * reads the same JSONB graph back as new objects, even in the same worker. */
function walkPinned(
  run: WorkflowRun,
  ctx: ConditionContext,
  position: Parameters<typeof walkWorkflow>[2],
  legacyGraph?: unknown
) {
  const graph = readGraph(run.graph ?? legacyGraph)
  return walkWorkflow(graph, withMessageFacts(graph, ctx, readCursor(run).messageFacts), position)
}

/** The job already claimed this run. Finish the original plan without
 * entering the dispatcher again, spending the cap or selecting a new branch. */
export async function recoverConversationRun(
  run: WorkflowRun,
  workflow: Workflow,
  progress?: DispatchProgress
) {
  const saved = checkpoint(run)
  if (!saved?.plan || !run.conversationId) return interruptRunning(run)
  const ctx = await resolveConditionContext(run.conversationId)
  if (!ctx) return interruptRunning(run)
  return applyPlanAndSettle(
    run,
    workflow,
    saved.plan,
    run.conversationId,
    run.subjectPrincipalId,
    ctx,
    {
      started: saved.effectsStarted ?? false,
      // Only a wait claim stamps resumedAt. Retrying the original dispatch
      // must still respect a claim or close made before the worker restarted.
      firstPass: readCursor(run).resumedAt === undefined,
      order: progress && new AssignmentOrder(progress),
    }
  )
}

/** Resolve the next step while a crash can still leave this wait untouched. */
async function prepareResume(
  run: WorkflowRun,
  opts?: { blockAnswer?: BlockAnswer; assistantOutcome?: AssistantOutcome }
) {
  const cursor = readCursor(run)
  if (!cursor.resumeNodeId) return 'done' as const
  if (!run.conversationId) return 'interrupted' as const
  const workflow = await getWorkflow(run.workflowId)
  if (workflow?.status !== 'live' || (await isFeaturePaused('workflows'))) {
    return 'interrupted' as const
  }
  if ((cursor.waitKind ?? 'timer') === 'timer') {
    if (await supersededDuringPause(run, workflow)) return 'interrupted' as const
    const review = await needsReminderReview(run, workflow, cursor)
    if (review) return review
  }

  const ctx = await resolveConditionContext(run.conversationId, {
    blockAnswer: opts?.blockAnswer,
    assistantOutcome: opts?.assistantOutcome,
  })
  if (!ctx) return 'interrupted' as const

  // Edits apply to new runs. This visitor continues on the original graph.
  const plan = walkPinned(run, ctx, cursor)
  const blocks = await prepareBlocks(
    plan,
    workflow,
    run.conversationId,
    cursor.autoTranslate === true
  )
  return { workflow, plan, conversationId: run.conversationId, ctx, blocks }
}

/**
 * The timer, answer or assistant outcome has to match the parked step.
 * Resolve its inputs before taking the wait. A worker killed during a lookup
 * leaves no claim for a retry to mistake for a completed action. Preparation
 * can race a visitor reply, a pause or another worker. Only a transaction
 * that still sees the exact cursor may change the run or apply the plan.
 *
 * Stamp resumedAt on the claim so a delayed timer gets its full stale-run
 * grace period. A failed claim can return to the same wait until an action
 * may have committed. After that, the stale-run sweep can release the slot
 * without replaying a customer reply.
 *
 * Conditions receive the answer or assistant outcome. Only a survey score
 * captured during the wait save needs to cross the queue in the cursor.
 */
export async function resumeWorkflowRun(
  runId: WorkflowRun['id'],
  opts?: {
    blockAnswer?: BlockAnswer
    assistantOutcome?: AssistantOutcome
    resumedHandoff?: boolean
    /** null matches only a legacy wait with no sequence. */
    expectedWaitSeq?: number | null
    ratingSubmittedAt?: Date
    ratingReplyCreatedAt?: string
    progress?: DispatchProgress
    timerJob?: Pick<ClaimedJob, 'id' | 'leaseToken'>
    /** Record the cause of the resume in the same transaction as the claim. */
    claimEvent?: 'block_engaged' | 'swept_assistant_expired'
  }
): Promise<WorkflowRun | null> {
  const kind: WaitKind = opts?.blockAnswer
    ? 'input'
    : opts?.assistantOutcome
      ? 'assistant'
      : 'timer'
  const claimFilters = [
    eq(workflowRuns.id, runId),
    eq(workflowRuns.state, 'waiting'),
    sql`coalesce(${workflowRuns.cursor}->>'waitKind', 'timer') = ${kind}`,
  ]
  if (opts?.timerJob) claimFilters.push(ownsJob(opts.timerJob))
  if (opts?.expectedWaitSeq === null) {
    claimFilters.push(sql`${workflowRuns.cursor}->>'waitSeq' IS NULL`)
  } else if (opts?.expectedWaitSeq !== undefined) {
    claimFilters.push(sql`(${workflowRuns.cursor}->>'waitSeq')::int = ${opts.expectedWaitSeq}`)
  }
  const [waiting] = await db
    .select()
    .from(workflowRuns)
    .where(and(...claimFilters))
  if (!waiting) return null
  const previous = readCursor(waiting)
  if (previous.reminderReview === 'held' || previous.reminderReview === 'verify_trigger')
    return null
  let acceptedRating: number | undefined
  let ratingMessageEventId: string | undefined
  if (opts?.claimEvent === 'block_engaged' && opts.blockAnswer?.kind === 'csat') {
    // The survey link and an in-thread reply may both deliver this answer.
    // A separately queued follow-up already owns it, even if this event's
    // earlier lookup still saw the unanswered wait.
    if (previous.ratingOnFile != null || previous.blockKind !== 'csat' || !waiting.conversationId)
      return null
    const saved = await savedRating(
      db,
      waiting.conversationId,
      opts.ratingSubmittedAt
        ? { rating: opts.blockAnswer.rating, submittedAt: opts.ratingSubmittedAt }
        : undefined
    )
    ratingMessageEventId = saved?.messageEventId
    if (saved && ratingWindow(previous, saved.submittedAt) !== 'accepted') return null
    if (!saved && previous.watchesRating) {
      // This wait shares a survey, so its block ID cannot identify the
      // close. Do not repair a message that predates the current close.
      const [chat] = await db
        .select({ resolvedAt: conversations.resolvedAt })
        .from(conversations)
        .where(eq(conversations.id, waiting.conversationId))
      const repliedAt = Date.parse(opts.ratingReplyCreatedAt ?? '')
      if (!chat?.resolvedAt || !(repliedAt >= chat.resolvedAt.getTime())) return null
    }
    // A server-confirmed in-thread answer is durable before the survey
    // write. If that write was lost, its existing record_csat action can
    // still save the answer. Check the actual save before following up.
    acceptedRating = saved?.rating ?? opts.blockAnswer.rating
    opts = { ...opts, blockAnswer: { ...opts.blockAnswer, rating: acceptedRating } }
  }
  const prepared = await prepareResume(waiting, opts)
  if (prepared === 'held' || prepared === 'verify_trigger') {
    // Consume this timer once. A sweep must not rearm it until a reviewer
    // has checked the original wait and transcript.
    return db.transaction(async (tx) => {
      const [held] = await tx
        .update(workflowRuns)
        .set({ cursor: { ...waiting.cursor, reminderReview: prepared } })
        .where(and(...claimFilters, eq(workflowRuns.cursor, waiting.cursor)))
        .returning()
      if (!held) return null
      await logRunEvent(
        held.id,
        held.workflowId,
        held.subjectPrincipalId,
        'reminder_review_required',
        tx
      )
      return held
    })
  }
  const watchFor =
    typeof prepared === 'string' || previous.teamVersion
      ? 0
      : teamWatchSeconds(readGraph(waiting.graph ?? prepared.workflow.graph), previous)

  // Keep the transaction short. No variable lookups, network calls or
  // message delivery under a row lock.
  const claim = async (executor: typeof db | Transaction) => {
    // The reply can already be public while its interrupt job is waiting
    // behind the handoff. Serialize with the reply's conversation update,
    // then read the committed transcript before claiming either branch.
    if (
      kind === 'assistant' &&
      waiting.customerFacing &&
      waiting.conversationId &&
      previous.waitStartedAt
    ) {
      // Sign-in moves the conversation before its runs. Lock in that
      // order too. Each UPDATE below can claim only this exact wait.
      await executor
        .select({ id: conversations.id })
        .from(conversations)
        .where(eq(conversations.id, waiting.conversationId))
        .for('no key update')
      const since = new Date(previous.waitStartedAt)
      const replies = previous.teammateRepliesAtWait
      if (
        (await earliestHumanReplyAfter(waiting.conversationId, since, executor)) ||
        (typeof replies === 'number' &&
          (await teammateRepliesThrough(executor, waiting.conversationId, since)) > replies)
      ) {
        const stopped = await executor
          .update(workflowRuns)
          .set({ state: 'interrupted', endedAt: new Date() })
          .where(and(...claimFilters, eq(workflowRuns.cursor, waiting.cursor)))
          .returning()
        if (stopped[0])
          await logRunEvent(
            stopped[0].id,
            stopped[0].workflowId,
            stopped[0].subjectPrincipalId,
            'interrupted:teammate_replied',
            executor
          )
        return stopped
      }
    }

    // A wait without another step has no plan to recover. Finish it
    // inside the claim so a crash cannot strand it in 'running'.
    const [run] = await executor
      .update(workflowRuns)
      .set({
        ...(typeof prepared === 'string'
          ? { state: prepared, endedAt: new Date() }
          : { state: 'running' as const }),
        cursor: {
          ...waiting.cursor,
          ...(kind === 'assistant' && opts?.resumedHandoff && !previous.resumedHandoff
            ? {
                resumedHandoff: {
                  waitStartedAt: previous.waitStartedAt ?? waiting.startedAt.toISOString(),
                },
              }
            : {}),
          // Timer checks ran during preparation. For an older interactive
          // wait require an actual engagement or expiry, recorded with
          // this claim (or earlier, alongside a saved rating).
          ...(previous.silenceReplies === undefined &&
          (kind === 'timer' || opts?.claimEvent || previous.ratingOnFile)
            ? { reminderReview: 'unnecessary' }
            : {}),
          ...(watchFor && typeof prepared !== 'string'
            ? {
                teamVersion: await watchTeam(
                  executor,
                  prepared.conversationId,
                  watchFor,
                  waiting.startedAt
                ),
              }
            : {}),
          ...(acceptedRating != null ? { ratingOnFile: acceptedRating } : {}),
          ...(ratingMessageEventId ? { ratingMessageEventId } : {}),
          resumedAt: new Date().toISOString(),
          ...(typeof prepared === 'string'
            ? {}
            : startCheckpoint(opts?.progress?.jobId ?? opts?.timerJob?.id, prepared.plan)),
        },
      })
      .where(and(...claimFilters, eq(workflowRuns.cursor, waiting.cursor)))
      .returning()
    if (!run) return []
    if (opts?.claimEvent) {
      await logRunEvent(run.id, run.workflowId, run.subjectPrincipalId, opts.claimEvent, executor)
    }
    if (prepared === 'done') {
      await logRunEvent(run.id, run.workflowId, run.subjectPrincipalId, 'completed', executor)
    }
    if (typeof prepared === 'string') return [run]

    // A teammate may have paused the workflow during preparation, even
    // while this transaction was waiting for the row.
    const [live] = await executor
      .select({ id: workflows.id })
      .from(workflows)
      .where(
        and(
          eq(workflows.id, run.workflowId),
          eq(workflows.status, 'live'),
          isNull(workflows.deletedAt)
        )
      )
    if (live) return [run]

    // A restart must never recover a plan this claim already refused.
    // We still hold the run lock. Roll back the claim if we cannot stop it.
    const stopped = await settleRunning(
      run,
      { state: 'interrupted', endedAt: new Date() },
      executor
    )
    if (!stopped) throw new Error('Workflow lost its claim while stopping a paused run')
    return [stopped]
  }
  // A blocked autocommit UPDATE can still take a wait after the worker
  // disconnects. Require the worker to receive the claim and commit it.
  // Dispatch jobs already do this alongside their progress receipt.
  const [claimed] = await (opts?.progress
    ? opts.progress.transition(runId, claim)
    : db.transaction(claim))
  if (!claimed) return null
  if (typeof prepared === 'string' || claimed.state !== 'running') return claimed

  const effects = { started: false, firstPass: false }
  try {
    return await applyPlanAndSettle(
      claimed,
      prepared.workflow,
      prepared.plan,
      prepared.conversationId,
      claimed.subjectPrincipalId,
      prepared.ctx,
      effects,
      prepared.blocks
    )
  } catch (err) {
    if (
      effects.started ||
      canRetryTransition(claimed) ||
      // A retry must keep an accepted reply and its engagement together.
      ((opts?.claimEvent || prepared.plan.status === 'refresh') && checkpoint(claimed))
    )
      throw err
    const release = (executor: typeof db | Transaction) =>
      executor
        .update(workflowRuns)
        .set({ state: 'waiting', cursor: waiting.cursor })
        .where(runningClaim(claimed))
        .returning({ id: workflowRuns.id })
    await (opts?.progress ? opts.progress.transition(null, release) : release(db))
    throw err
  }
}

/**
 * End every waiting run on a conversation (a reply or close interrupts pending
 * waits, per §4.6). Returns how many were interrupted. Wired into the reply/close
 * paths as a follow-up; the wait worker also re-checks state, so a late timer on
 * an interrupted run is already a no-op.
 *
 * The opening message spares the runs started by conversation.created. A
 * workflow close spares the run that issued it. These can be independent of
 * the run resumed by a reply or an assistant outcome.
 *
 *  - `excludeWaitKind` — event-trigger.ts passes `'assistant'` ONLY on a
 *    VISITOR message.created: a multi-turn conversation with Quackback AI is normal,
 *    so a visitor's message must never end a parked let_assistant_answer
 *    wait. A teammate message passes no exclusion (a human taking over ends
 *    the assistant's turn same as everything else); neither does a close (see
 *    the next bullet — a parked assistant-wait resumes on close instead).
 *    Typed as the full `WaitKind` union (matching the sweeper's own
 *    future-proof style, see workflow-sweep.ts's isTimerWait) rather than the
 *    single literal any call site happens to pass today, so a future wait
 *    kind is excludable here without widening this signature again.
 *  - `excludeRunId` — event-trigger.ts passes the specific run id it just
 *    resumed (via tryResumeAssistantWait on a close event, or tryResumeInputWait
 *    on a matched structured reply) so THIS interrupt call — which still
 *    needs to end every OTHER waiting run on the conversation, exactly as
 *    before — doesn't also undo that resume, whether the resumed run already
 *    settled or re-parked at a new wait in the same call.
 */
export async function interruptWaitingRuns(
  conversationId: ConversationId,
  opts?: {
    excludeRunId?: WorkflowRun['id']
    excludeWaitKind?: WaitKind
    closingRunId?: WorkflowRun['id']
    openingMessage?: boolean
    teammateReply?: boolean
    visitorEventId?: string
    progress?: DispatchProgress
  }
): Promise<number> {
  const filters = [
    eq(workflowRuns.conversationId, conversationId),
    inArray(workflowRuns.state, ['running', 'waiting']),
  ]
  if (opts?.excludeRunId) filters.push(ne(workflowRuns.id, opts.excludeRunId))
  if (opts?.closingRunId) filters.push(ne(workflowRuns.id, opts.closingRunId))
  if (opts?.openingMessage) {
    filters.push(sql`${workflowRuns.cursor}->>'fromConversationCreated' IS DISTINCT FROM 'true'`)
  }
  if (opts?.visitorEventId) {
    // The score or expiry job may already have consumed this exact answer.
    // Check the current row so a concurrent claim cannot be interrupted.
    filters.push(
      sql`${workflowRuns.cursor}->>'ratingMessageEventId' IS DISTINCT FROM ${opts.visitorEventId}`
    )
    // Protect only the manual runs that already saw this message. A
    // missing event or an older cursor keeps the usual interruption rule.
    filters.push(sql`NOT EXISTS (
      SELECT 1 FROM ${events}
      WHERE ${events.eventId} = ${opts.visitorEventId}
        AND ${events.entityId} = ${conversationId}
        AND ${events.type} = 'message.created'
        AND ${events.id} <= (${workflowRuns.cursor}->>'manualThroughEvent')::bigint
    )`)
  }
  if (opts?.excludeWaitKind) {
    filters.push(
      sql`coalesce(${workflowRuns.cursor}->>'waitKind', 'timer') <> ${opts.excludeWaitKind}`
    )
  }
  const interrupt = async (executor: typeof db | Transaction) => {
    const rows = await executor
      .update(workflowRuns)
      .set({
        state: 'interrupted',
        endedAt: new Date(),
        cursor: sql`${workflowRuns.cursor} - 'checkpoint'`,
      })
      .where(and(...filters))
      .returning({
        id: workflowRuns.id,
        workflowId: workflowRuns.workflowId,
        subject: workflowRuns.subjectPrincipalId,
        assistant: sql<boolean>`${workflowRuns.customerFacing} AND ${workflowRuns.cursor}->>'waitKind' = 'assistant'`,
        rated: sql<boolean>`${workflowRuns.cursor}->>'ratingOnFile' IS NOT NULL`,
      })
    // Only the winner can explain a stopped follow-up. A later retry
    // finds an interrupted run and cannot write the missing history.
    for (const row of rows) {
      if (row.assistant && opts?.teammateReply)
        await logRunEvent(
          row.id,
          row.workflowId,
          row.subject,
          'interrupted:teammate_replied',
          executor
        )
      if (row.rated)
        await logRunEvent(row.id, row.workflowId, row.subject, 'rating_superseded', executor)
    }
    return rows
  }
  const interrupted = await (opts?.progress
    ? opts.progress.transition('handled', interrupt)
    : db.transaction(interrupt))
  return interrupted.length
}
