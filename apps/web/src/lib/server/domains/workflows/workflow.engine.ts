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
  eq,
  gte,
  ne,
  events,
  inArray,
  sql,
  workflowRuns,
  workflowRunEvents,
  workflows,
  isNull,
  conversations,
  conversationMessages,
  type Transaction,
  type Conversation,
  type Workflow,
  type WorkflowRun,
} from '@/lib/server/db'
import type { ConversationId, ConversationMessageId, PrincipalId, TicketId } from '@quackback/ids'
import type { Actor } from '@/lib/server/policy/types'
import { conversationFilter } from '@/lib/server/policy/conversations'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { boundedServiceActor } from '@/lib/server/policy/service-actor'
import { logger } from '@/lib/server/logger'
import { isFeaturePaused } from '@/lib/server/domains/plan-limits/plan-limits.service'
import { runWithAuditAttribution, workflowAttribution } from '@/lib/server/audit/attribution'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { isUniqueViolation } from '@/lib/server/utils'
import { watchTeam } from '../conversation/routing/team-watch'
import { humanReply } from '@/lib/server/messages/reply-rule'
import { earliestHumanReplyAfter } from '../sla/sla.messages'
import { routesIncomingEmail } from './email-routing'
import { mayStart, supersededDuringPause } from './workflow-pause'
import type { SlaApproachingBreachEvent } from '@/lib/server/events/types'
import { recheckAfterSnooze } from './workflow-sla-warning'
import { slaWarningSkipReason } from '@/lib/server/domains/sla/sla-warning-clock'
import {
  olderTimer,
  upgradeTimer,
  publicReplyCount,
  SilenceEnded,
  silenceSkipReason,
} from './workflow-silence'
import { lockConversation } from './workflow-lock-order'
import { captureMessageFacts, pinnedRunValues, withMessageFacts } from './workflow-values'
import { needsTicket } from '@/lib/shared/workflows/skips'
import { applyAction, type ResolvedBlockDeps, type WorkflowContext } from './action.executor'
import { walkWorkflow, type WorkflowGraph, type WalkResult } from '@/lib/shared/workflows/graph'
import type {
  ConditionContext,
  BlockAnswer,
  AssistantOutcome,
} from '@/lib/shared/workflows/condition.evaluator'
import { getWorkflow } from './workflow.service'
import { resolveConditionContext, resolveTicketConditionContext } from './condition.context'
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
  applyTicketAction,
  lockTicket,
  ticketRunEnded,
  TicketRunEnded,
  ticketStepSkip,
  TicketStepSkipped,
} from './workflow-ticket'
import {
  adoptAttempt,
  beginAction,
  checkpoint,
  continuePlan,
  ratingFollowUpOf,
  finishAction,
  holdsClaim,
  runningClaim,
  settleRunning,
  ownsJob,
  startCheckpoint,
} from './workflow-checkpoint'
import { ASSISTANT_WAIT_EVENTS } from './workflow-assistant-wait'
import { AUTOMATION_PERMISSIONS } from './workflow-actor-permissions'
import { ensureAssistantPrincipal } from '@/lib/server/domains/assistant/assistant.principal'
import { captureArrivingRating, ratingWindow, savedRating } from './workflow-rating'
import {
  scheduleWorkflowResume,
  TICKET_WAIT_QUEUE,
  readCursor,
  type WaitCursor,
  type InputWaitCursor,
  type WaitKind,
} from './workflow-wait-queue'
import {
  hasFrequencyCap,
  claimFrequencyCapSlot,
  findWaitingCustomerFacingRun,
  savedHandoffForWait,
  unseenByManualRun,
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
  conversationId: ConversationId | null,
  autoTranslate: boolean
): Promise<ResolvedBlockDeps | undefined> {
  if (!conversationId || !plan.actions.some((a) => a.type === 'send_block')) return undefined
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

// Start means the durable insert, not the earlier eligibility check. Include
// messages and AI outcomes already saved when that insert takes the
// conversation lock. Later outcomes can still end a wait, even on retry.
async function manualStartCursor(tx: Transaction, conversationId: ConversationId) {
  // Inline only the fixed event names so generic plans can use their
  // selectivity. Both conversation IDs stay bound.
  const cause = inArray(events.type, [...ASSISTANT_WAIT_EVENTS]).inlineParams()
  // Two index probes keep the lock short on long conversations. An OR
  // across the two entity types can fetch and sort the entire transcript.
  const result = await tx.execute(sql`
    select greatest(
      (select ${events.id} from ${events}
       where ${events.entityType} = 'conversation_message' and ${events.entityId} = ${conversationId}
       order by ${events.id} desc limit 1),
      (select ${events.id} from ${events}
       where ${events.entityType} = 'conversation' and ${events.entityId} = ${conversationId}
         and ${cause}
       order by ${events.id} desc limit 1)
    )::text as through
  `)
  const [last] = getExecuteRows<{ through: string | null }>(result)
  if (!last) throw new Error('Could not read the manual workflow boundary')
  return { manualThroughEvent: last.through ?? '0' }
}

export interface RunWorkflowOptions {
  /** An explicit inbox action has no queue job to retry a failed send. */
  manual?: boolean
  /** Set by automatic dispatch only. A manual run has no opening event. */
  fromConversationCreated?: boolean
  visitorMessageId?: ConversationMessageId
  fromAssistantHandoff?: boolean
  claimDate?: (tx: Transaction, workflow: Workflow) => Promise<boolean>
  silenceSinceAt?: string
  slaWarning?: SlaApproachingBreachEvent
  progress?: DispatchProgress
  assignment?: AssignmentTurn
  /** A background plan prepared from this workflow and the same context. */
  plan?: WalkResult
  /** Null for a run on a ticket with no conversation, which `ticketId` names. */
  conversationId: ConversationId | null
  ticketId?: TicketId
  /** The person the run acts on, for per-person frequency caps. */
  subjectPrincipalId?: PrincipalId | null
}

/** Sign-in can move a guest's conversation and messages while a job is
 * queued. Read the same row sign-in updates and hold it until the run
 * and its frequency record commit. A group participant can be someone
 * other than the conversation's original visitor. */
async function startMessage(
  tx: Transaction,
  opts: RunWorkflowOptions,
  visitor: PrincipalId | undefined
) {
  const subject = opts.subjectPrincipalId ?? null
  if (opts.progress && opts.fromConversationCreated)
    return { subjectPrincipalId: subject ? (visitor ?? subject) : null }
  if (opts.visitorMessageId && opts.conversationId) {
    const [message] = await tx
      .select({
        author: conversationMessages.principalId,
        // Keep the order of messages written in the same millisecond.
        createdAt: sql<string>`${conversationMessages.createdAt}::text`,
      })
      .from(conversationMessages)
      .where(
        and(
          eq(conversationMessages.id, opts.visitorMessageId),
          eq(conversationMessages.conversationId, opts.conversationId),
          eq(conversationMessages.senderType, 'visitor')
        )
      )
      .for('share')
    return {
      subjectPrincipalId: subject ? (message?.author ?? subject) : null,
      visitorTurnAt: message?.createdAt ?? opts.progress?.occurredAt,
    }
  }

  return { subjectPrincipalId: subject }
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
  const { conversationId, ticketId } = opts
  const watchFor = conversationId ? teamWatchSeconds(readGraph(workflow.graph), plan) : 0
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
      const strength = watchFor || opts.manual || opts.claimDate ? 'no key update' : 'share'
      const chat = conversationId ? await lockConversation(tx, conversationId, strength) : undefined
      if (!conversationId) {
        if (!ticketId) throw new Error('A workflow run needs a conversation or a ticket')
        await lockTicket(tx, ticketId, strength)
        const ended = await ticketRunEnded(tx, ticketId)
        // Try again: the next attempt finds the conversation and runs there.
        if (ended === 'interrupted:conversation_linked') throw new TicketRunEnded(ended)
        if (ended) return null
      }
      if (conversationId && opts.silenceSinceAt !== undefined) {
        const reason = await silenceSkipReason(tx, workflow, conversationId, opts.silenceSinceAt)
        if (reason) {
          await opts.progress?.skipTarget(tx, workflow.id, reason)
          log.info({ workflowId: workflow.id, reason }, 'Skipped silence trigger')
          return null
        }
      }
      if (opts.slaWarning) {
        const reason = await slaWarningSkipReason(tx, opts.slaWarning)
        if (reason) {
          if (
            opts.progress &&
            (reason === 'sla_paused' || reason === 'sla_changed') &&
            (await recheckAfterSnooze(tx, opts.slaWarning, opts.progress))
          )
            return null
          await opts.progress?.skipWarning(tx, workflow.id, reason)
          return null
        }
      }
      const { subjectPrincipalId, visitorTurnAt } = await startMessage(tx, opts, chat?.visitor)
      if (subjectPrincipalId && hasFrequencyCap(workflow)) {
        if (!(await claimFrequencyCapSlot(tx, workflow, subjectPrincipalId))) return null
      }

      if (opts.claimDate && !(await opts.claimDate(tx, workflow))) return null
      const [inserted] = await tx
        .insert(workflowRuns)
        .values({
          workflowId: workflow.id,
          conversationId,
          ticketId: conversationId ? null : ticketId,
          subjectPrincipalId,
          state: 'running',
          customerFacing: workflow.class === 'customer_facing',
          // Pin the actual origin across edits and waits.
          cursor: {
            ...(autoTranslate ? { autoTranslate: true } : {}),
            ...messageFacts,
            ...(opts.progress?.cause ? { workflowCause: opts.progress.cause } : {}),
            ...(conversationId && opts.silenceSinceAt !== undefined
              ? {
                  silenceReplies: await publicReplyCount(tx, conversationId),
                  silenceReplyVersion: 2,
                }
              : plan.status === 'waiting' || plan.status === 'refresh'
                ? { reminderReview: 'unnecessary' }
                : {}),
            ...(opts.manual && conversationId ? await manualStartCursor(tx, conversationId) : {}),
            ...failurePolicy(workflow.triggerSettings),
            ...(owners ? { owners } : {}),
            ...(watchFor && conversationId
              ? { teamVersion: await watchTeam(tx, conversationId, watchFor) }
              : {}),
            ...(ctx.conversation.inboundAddress
              ? { initialTeamAssignment: routesIncomingEmail(workflow) }
              : {}),
            ...startCheckpoint(opts.progress?.jobId, plan),
            // A visitor's dispatch can start after the teammate has answered.
            // Keep its boundary through retries, only until the first wait.
            ...(visitorTurnAt != null && workflow.class === 'customer_facing'
              ? { visitorTurnAt }
              : {}),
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
      if (opts.claimDate)
        await logRunEvent(inserted.id, workflow.id, subjectPrincipalId, 'date_reached', tx)
      return inserted
    })
  } catch (err) {
    if (!isUniqueViolation(err)) throw err
    log.debug(
      { workflowId: workflow.id, conversationId },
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
    conversationId,
    run.subjectPrincipalId,
    ctx,
    {
      started: false,
      firstPass: true,
      // Page visits dispatch directly from the analytics beacon, inbox starts
      // from the request and dates from their sweep. None has a retry job.
      directStart: opts.manual || !!opts.claimDate || workflow.triggerType === 'page.visited',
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
  conversationId: ConversationId | null,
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
    !!saved?.jobId &&
    !!saved.plan &&
    !saved.inFlight &&
    (saved.next > 0 || saved.plan.actions.length === 0)
  )
}

// A teammate can start writing before the wait but commit afterwards.
// Compare just that older part of the transcript. Newer replies still
// interrupt by time, even if an older reply has since disappeared.
async function teammateRepliesThrough(
  executor: typeof db | Transaction,
  chat: ConversationId,
  through?: Date
) {
  const [row] = await executor
    .select({ replies: count() })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, chat),
        eq(conversationMessages.isInternal, false),
        humanReply,
        through && lte(conversationMessages.createdAt, through)
      )
    )
  return row!.replies
}

// A decline skips the wait and its resume guard. Serialize the same decision
// with public replies, then release the chat before executing any fallback.
async function continueAfterDecline(
  run: WorkflowRun,
  chat: ConversationId | null,
  next: WalkResult,
  followUp: ReturnType<typeof ratingFollowUpOf>
) {
  if (!run.customerFacing || !chat) return continuePlan(run, next, followUp)
  const prior = readCursor(run)
  const { visitorTurnAt } = run.cursor
  const turn =
    typeof visitorTurnAt === 'string'
      ? sql`${visitorTurnAt}::timestamptz`
      : typeof visitorTurnAt === 'number'
        ? new Date(visitorTurnAt)
        : run.startedAt
  const since = prior.waitStartedAt
    ? new Date(prior.waitStartedAt)
    : prior.fromConversationCreated
      ? undefined
      : turn
  return db.transaction(async (tx) => {
    await lockConversation(tx, chat, 'no key update')
    const publicMessage = and(
      eq(conversationMessages.conversationId, chat),
      eq(conversationMessages.isInternal, false)
    )
    // A teammate can open a chat or file a ticket for a customer. Until
    // the customer writes, min is null and no message can be an answer. A
    // question they deleted since still counts as asked.
    const firstQuestion = tx
      .select({ at: sql`min(${conversationMessages.createdAt})` })
      .from(conversationMessages)
      .where(and(publicMessage, eq(conversationMessages.senderType, 'visitor')))
    const [answer] = await tx
      .select({ id: conversationMessages.id })
      .from(conversationMessages)
      .where(
        and(
          publicMessage,
          isNull(conversationMessages.deletedAt),
          humanReply,
          prior.fromConversationCreated
            ? gte(conversationMessages.createdAt, firstQuestion)
            : undefined,
          since && gte(conversationMessages.createdAt, since)
        )
      )
      .limit(1)
    if (!answer) return continuePlan(run, next, followUp, tx)
    const ended = await settleRunning(run, { state: 'interrupted', endedAt: new Date() }, tx)
    if (ended)
      await logRunEvent(
        run.id,
        run.workflowId,
        run.subjectPrincipalId,
        'interrupted:teammate_replied',
        tx
      )
    return false
  })
}

/** A visible wait must already have both its history and its wake-up job. */
function parkRun(
  run: WorkflowRun,
  cursor: WaitCursor,
  deferAssistant = false,
  repliesBeforePreview?: number
) {
  return db.transaction(async (tx) => {
    if (readCursor({ cursor: { ...cursor } }).watchesRating && run.conversationId)
      await lockConversation(tx, run.conversationId)
    if (cursor.waitKind === 'assistant' && run.customerFacing && run.conversationId) {
      await lockConversation(tx, run.conversationId, 'no key update')
      const replies = await teammateRepliesThrough(tx, run.conversationId)
      if (repliesBeforePreview !== undefined && replies > repliesBeforePreview) {
        const ended = await settleRunning(run, { state: 'interrupted', endedAt: new Date() }, tx)
        if (ended)
          await logRunEvent(
            run.id,
            run.workflowId,
            run.subjectPrincipalId,
            'interrupted:teammate_replied',
            tx
          )
        return ended
      }
      cursor.teammateRepliesAtWait = replies
    }
    if (deferAssistant) {
      const { reserveWorkflowStep } = await import('./workflow-assistant-turn')
      await reserveWorkflowStep(tx, run, cursor.waitSeq)
    }
    const waiting = await settleRunning(run, { state: 'waiting', cursor: { ...cursor } }, tx)
    if (!waiting && deferAssistant) throw new Error('Lost workflow claim before recording AI wait')
    if (!waiting) return null
    await logRunEvent(run.id, run.workflowId, run.subjectPrincipalId, 'waiting', tx)
    if (cursor.waitKind === 'timer' || cursor.waitKind === 'ticket') {
      const queue: [string?] = cursor.waitKind === 'ticket' ? [TICKET_WAIT_QUEUE] : []
      await scheduleWorkflowResume(run.id, cursor.waitSeconds, cursor.waitSeq, tx, ...queue)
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

// An automated close can resume the assistant without starting a new
// customer turn. Keep the original count across that wait. Only a known
// ordinary start can opt out when an older worker left no count.
function reminderOrigin(prior: ReturnType<typeof readCursor>) {
  if (prior.silenceReplies !== undefined)
    return { silenceReplies: prior.silenceReplies, silenceReplyVersion: prior.silenceReplyVersion }
  if (prior.reminderReview === 'unnecessary') return { reminderReview: 'unnecessary' as const }
  return {}
}

/** The number this run will give its next wait. */
function nextWaitSeq(run: WorkflowRun) {
  return (readCursor(run).waitSeq ?? 0) + 1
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
      waitSeq: nextWaitSeq(run),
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
      : ({ ...base, waitKind: 'assistant', ...reminderOrigin(prior) } satisfies WaitCursor)
  }
}

class RatingSuperseded extends Error {}

class HandoffClosed extends Error {}

// A survey can thank the customer without reopening their conversation.
// Snooze, other handoff prompts, estimates and forms still need an open conversation.
function handoffStep(action: WalkResult['actions'][number], afterRating: boolean) {
  if (action.type === 'snooze') return 'snooze'
  if (action.type !== 'send_block') return null
  if (action.block.kind === 'buttons') return 'reply_buttons'
  if (action.block.kind === 'collect') return 'collect_data'
  if (action.block.kind === 'collectReply') return 'collect_reply'
  if (action.block.kind === 'replyTime') return 'show_reply_time'
  if (action.block.kind === 'ticketForm') return 'send_ticket_form'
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

// A field or a notification error can quote what a customer wrote.
function logActionFailure(action: WalkResult['actions'][number], workflow: Workflow, err: unknown) {
  const quotes = action.type === 'set_field' || action.type === 'notify_teammates'
  log.error(
    { err: quotes ? undefined : err, action: action.type, workflowId: workflow.id },
    'workflow action failed'
  )
}

async function runPlanAndSettle(
  run: WorkflowRun,
  workflow: Workflow,
  plan: WalkResult,
  conversationId: ConversationId | null,
  subjectPrincipalId: PrincipalId | null,
  ctx: ConditionContext,
  effects: EffectState,
  blocks?: ResolvedBlockDeps,
  ratingFollowUp = ratingFollowUpOf(run)
): Promise<WorkflowRun | null> {
  const { ticketId } = run
  if (!conversationId && !ticketId) return interruptRunning(run)
  const actor = workflowActor()
  // Set only when a send_block action posts a message — the one block kind
  // that also parks (status 'waiting', waitKind 'input') stamps it onto the
  // InputWaitCursor below as the correlation key a customer's reply matches.
  const saved = checkpoint(run)
  let blockMessageId: string | null = null
  let repliesBeforePreview: number | undefined
  let assistantDeclined = saved?.assistantDeclined ?? false
  // A skipped prompt posted nothing, so no answer can resume its wait.
  let parkedBlockSkipped = saved?.parkedBlockSkipped ?? false

  const prior = readCursor(run)
  const autoTranslate = prior.autoTranslate === true
  // The customer can talk to the assistant before the close. Only a
  // later reply cancels its immediate automated branch. A subsequent
  // timer still checks the original silence, even after a restart.
  const silenceReplies =
    prior.waitKind === 'assistant' ? prior.assistantCloseReplies : prior.silenceReplies
  const personalSince =
    prior.waitKind === 'assistant' || prior.silenceReplyVersion === 2
      ? undefined
      : (prior.waitStartedAt ?? run.startedAt.toISOString())
  const requireSilence =
    silenceReplies === undefined || !conversationId
      ? undefined
      : async (tx: Transaction) => {
          if ((await publicReplyCount(tx, conversationId, personalSince)) !== silenceReplies)
            throw new SilenceEnded()
        }
  // Record the skip and advance the checkpoint in one transaction. Don't
  // adopt the new cursor if a different worker has taken the claim.
  const recordSkip = async (tx: Transaction, skipped: WorkflowRun, index: number, kind: string) => {
    const outcome = {
      assistantDeclined,
      parkedBlockSkipped,
      effectsStarted: effects.started,
      onlySkips: true,
    }
    if (!(await finishAction(skipped, index, outcome, tx))) return false
    await logRunEvent(run.id, workflow.id, subjectPrincipalId, kind, tx)
    return true
  }
  const finishSkipped = async (index: number, kind: string, skipped = { ...run }) => {
    const committed = await db.transaction((tx) => recordSkip(tx, skipped, index, kind))
    if (committed) run.cursor = skipped.cursor
    return committed
  }
  const first = saved?.next ?? 0
  // A retry may have already committed the rating step. A declined AI
  // turn is a path selection, so the fallback can still be the first
  // follow-up. A prior action such as an explicit Reopen ends this check.
  const ratingIndex = plan.actions.findIndex((step) => step.type === 'record_csat')
  const firstFollowUp = ratingFollowUp === 'first' ? 0 : ratingIndex >= 0 ? ratingIndex + 1 : -1
  if (first < plan.actions.length) {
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
      let beforeWrite: WorkflowContext['beforeWrite']
      if (conversationId && rating != null && index <= firstFollowUp) {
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
          if (missingScore) {
            if (
              chat.status !== 'closed' ||
              chat.resolvedAt?.getTime() !== current.resolvedAt?.getTime() ||
              (chat.csatRating != null && chat.csatRating !== rating)
            )
              throw new RatingSuperseded()
            return
          }
          if (!ratingMatches(chat, rating, prior.expiresAt)) throw new RatingSuperseded()
        }
      }
      const afterRating = !!ratingFollowUp || (ratingIndex >= 0 && index > ratingIndex)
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
        conversationId &&
        silenceReplies !== undefined &&
        (await publicReplyCount(db, conversationId, personalSince)) !== silenceReplies
      ) {
        return interruptWithReason(run, 'silence_ended')
      }
      // An AI turn reserved by this visitor's dispatch has no side
      // effect until the wait commits. It is safe to retry up to then.
      const deferAssistant =
        !!conversationId &&
        action.type === 'let_assistant_answer' &&
        plan.waitKind === 'assistant' &&
        !!saved &&
        (await import('./workflow-assistant-turn').then((m) =>
          m.hasTurnForJob(conversationId, saved.jobId)
        ))
      const prepareAssistant = deferAssistant ? await prepareResponseWait(run, plan) : null
      const sla =
        saved &&
        action.type === 'apply_sla' &&
        action.target !== 'ticket' &&
        (prior.fromAssistantHandoff || prior.resumedHandoff)
          ? { ...run }
          : null
      // A crash during a target lookup or a skip has no unknown write to recover.
      const checkTarget = field !== null || needsTicket(action)
      // On a ticket every step but a request saves its progress with its write.
      const savesReceipt = !conversationId && action.type !== 'send_webhook'
      if (
        !(await (deferAssistant || sla || checkTarget || savesReceipt
          ? holdsClaim(run)
          : beginAction(run, action)))
      )
        return currentRun(run.id)
      if (field && owners) {
        const winner = effects.order?.winners[field]
        if (winner && winner !== workflow.id) {
          if (!(await finishSkipped(index, `assignment_skipped:priority:${winner}`)))
            return currentRun(run.id)
          if (effects.assignment?.last === index) effects.assignment.release()
          continue
        }
      }
      if (ticketId && !conversationId) {
        const release = () => {
          if (effects.assignment?.last === index) effects.assignment.release()
        }
        const ended = await ticketRunEnded(db, ticketId)
        if (ended) return interruptWithReason(run, ended)
        const unavailable = ticketStepSkip(action)
        if (unavailable) {
          // Nobody can answer, so take the path of a declined or unasked step.
          if (action.type === 'let_assistant_answer') assistantDeclined = true
          if (interactive) parkedBlockSkipped = true
          if (!(await finishSkipped(index, unavailable))) return currentRun(run.id)
          continue
        }
        const attempt = { ...run }
        if (action.type === 'send_webhook') effects.started = true
        try {
          await applyTicketAction(action, {
            run: attempt,
            workflow,
            ticketId,
            index,
            outcome: { assistantDeclined, parkedBlockSkipped },
            effectsStarted: effects.started,
            ...(owners ? { owners } : {}),
            order: effects.order,
          })
          run.cursor = attempt.cursor
          effects.started = true
        } catch (err) {
          if (err instanceof TicketRunEnded) return interruptWithReason(run, err.reason)
          if (err instanceof TicketStepSkipped) {
            if (!(await finishSkipped(index, err.reason))) return currentRun(run.id)
          } else if (!(await adoptAttempt(run, attempt))) {
            logActionFailure(action, workflow, err)
            const failure = await handleActionFailure(run, action.type, index, err, {
              effectsStarted: effects.started,
            })
            if (failure !== 'continue') return failure ?? currentRun(run.id)
          }
        }
        release()
        continue
      }
      if (!conversationId) return interruptRunning(run)
      // Keep provisional progress off the live cursor until the write commits.
      const staged =
        checkTarget ||
        action.type === 'set_field' ||
        action.type === 'notify_teammates' ||
        ((action.type === 'add_note' || action.type === 'convert_to_ticket') &&
          (saved || beforeWrite))
          ? { ...run }
          : null
      let missingTarget = false
      if (field && staged) {
        // A rotation retry may skip before it reaches the target check.
        const check = beforeWrite
        beforeWrite = (chat) => {
          staged.cursor = run.cursor
          missingTarget = false
          check?.(chat)
        }
      }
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
        if (action.type === 'let_assistant_answer' && run.customerFacing)
          repliesBeforePreview = await teammateRepliesThrough(db, conversationId)
        const result = await applyAction(action, {
          onTarget:
            checkTarget && staged
              ? async (tx, missing) => {
                  missingTarget = !!missing
                  const claimed = missing
                    ? await recordSkip(
                        tx,
                        staged,
                        index,
                        missing === 'no_ticket'
                          ? 'ticket_skipped:no_ticket'
                          : `assignment_skipped:${missing}`
                      )
                    : await beginAction(staged, action, tx)
                  if (!claimed)
                    throw new Error('Workflow lost its claim before the target decision')
                }
              : undefined,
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
          ...(prior.workflowCause ? { workflowCause: prior.workflowCause } : {}),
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
          lockFieldRun:
            action.type === 'set_field' && !saved
              ? async (tx) => {
                  const [claim] = await tx
                    .select({ id: workflowRuns.id })
                    .from(workflowRuns)
                    .where(runningClaim(run))
                    .for('update')
                  if (!claim) throw new Error('Workflow lost its claim before setting a field')
                }
              : undefined,
          ticketNotification:
            workflow.triggerType.startsWith('ticket.') ||
            (workflow.triggerType === 'date.reached' &&
              String(workflow.triggerSettings.dateField).startsWith('ticket_type.')),
          onNotification:
            action.type === 'notify_teammates' && staged
              ? async (tx, delivered) => {
                  if (
                    !(await finishAction(
                      staged,
                      index,
                      {
                        assistantDeclined,
                        parkedBlockSkipped,
                        effectsStarted: effects.started || delivered,
                        onlySkips: !delivered,
                      },
                      tx
                    ))
                  )
                    throw new Error('Workflow lost its claim before notifying teammates')
                }
              : undefined,
          onFieldDecision:
            action.type === 'set_field' && staged
              ? async (tx, skip) => {
                  const claimed = skip
                    ? await recordSkip(
                        tx,
                        staged,
                        index,
                        skip === 'empty'
                          ? 'field_skipped:empty'
                          : skip === 'no_ticket'
                            ? 'ticket_skipped:no_ticket'
                            : 'ticket_skipped:wrong_type'
                      )
                    : await finishAction(
                        staged,
                        index,
                        { assistantDeclined, parkedBlockSkipped, effectsStarted: true },
                        tx
                      )
                  if (!claimed) throw new Error('Workflow lost its claim before setting a field')
                }
              : undefined,
          onSlaDecision: sla
            ? async (tx, skipped) => {
                const claimed = skipped
                  ? await recordSkip(tx, sla, index, 'sla_skipped:closed')
                  : await finishAction(
                      sla,
                      index,
                      {
                        assistantDeclined,
                        parkedBlockSkipped,
                        effectsStarted: effects.started,
                      },
                      tx
                    )
                if (!claimed) throw new Error('Workflow lost its claim before applying an SLA')
              }
            : undefined,
          onActionInserted:
            staged && !checkTarget
              ? async (tx, current) => {
                  beforeWrite?.(current)
                  if (!(await finishAction(staged, index, { effectsStarted: true }, tx))) {
                    throw new Error('Workflow lost its claim before saving the action')
                  }
                }
              : undefined,
          deferAssistant,
          assistantWaitSeq: nextWaitSeq(run),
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
          return parkRun(run, prepareAssistant(null), true, repliesBeforePreview)
        }
        if ((action.type === 'set_field' || action.type === 'notify_teammates') && staged) {
          run.cursor = staged.cursor
          if (result.label) effects.started = true
          continue
        }
        if (checkTarget && staged) {
          run.cursor = staged.cursor
          if (missingTarget) {
            if (effects.assignment?.last === index) effects.assignment.release()
            continue
          }
        }
        const committed = staged && staged.cursor !== run.cursor ? staged : sla
        if (committed) {
          run.cursor = committed.cursor
          continue
        }
        if (owners || result.assignmentSkipped) {
          const finished = result.assigned
            ? await finishAssignment(run, index, effects.order, owners, result.assigned)
            : await finishSkipped(
                index,
                `assignment_skipped:${result.assignmentSkipped ?? 'newer'}`,
                staged ?? undefined
              )
          if (!finished) return currentRun(run.id)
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
          // An unanswered prompt cannot select a path, even if this step is retried.
          if (interactive) parkedBlockSkipped = true
          if (!(await finishSkipped(index, `handoff_skipped:closed:${handoff}`))) {
            return currentRun(run.id)
          }
          continue
        }
        // A reply supersedes this sequence even when action errors can continue.
        if (err instanceof RatingSuperseded) return interruptWithReason(run, 'rating_superseded')
        if (err instanceof SilenceEnded) return interruptWithReason(run, 'silence_ended')
        // A response can fail after commit. Only adopt this attempt's
        // token, and only move on if the step itself finished.
        const attempted = staged ?? sla
        if (attempted && (await adoptAttempt(run, attempted))) {
          if (effects.assignment?.last === index) effects.assignment.release()
          continue
        }
        logActionFailure(action, workflow, err)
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
    const updated = await runContext(run)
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
    // A declined turn selects a path without waiting for a new message.
    // Only the first action rechecks the score, but all immediate text
    // leaves the conversation status to an explicit Reopen.
    const followUp =
      ratingIndex < 0 && !ratingFollowUp
        ? null
        : firstFollowUp === plan.actions.length - 1
          ? 'first'
          : 'later'
    if (!(await continueAfterDecline(run, conversationId, next, followUp)))
      return currentRun(run.id)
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
      effects,
      undefined,
      followUp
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
    if (!conversationId) return completeRunning(run)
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
    const waiting = await parkRun(
      run,
      prepareWait(blockMessageId, watchesRating),
      false,
      repliesBeforePreview
    )
    return waiting ?? currentRun(run.id)
  }

  if (plan.status === 'waiting') {
    const waitSeconds = plan.waitSeconds ?? 0
    // Increments on every park in this run (starting from 0) so each wait gets
    // its own durable-timer job id instead of colliding with an earlier one.
    const waitSeq = nextWaitSeq(run)
    const cursor: WaitCursor = {
      waitKind: conversationId ? 'timer' : 'ticket',
      resumeNodeId: plan.resumeNodeId ?? null,
      visitedNodeIds: plan.visitedNodeIds,
      waitSeconds,
      waitSeq,
      waitStartedAt: new Date().toISOString(),
      // A skipped question or declined assistant alone does not
      // establish that the customer started a new turn.
      ...reminderOrigin(prior),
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
  if (!(await continuePlan(run, next, null, undefined, answer.rating))) return currentRun(run.id)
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

// v0.18.0 saved neither the handoff flag nor the visited nodes. Check
// how the wait ended and whether a transfer preceded the timer.
async function restoreTimerHandoff(
  executor: typeof db | Transaction,
  run: WorkflowRun,
  cursor: Record<string, unknown>
) {
  const { visitedNodeIds } = readCursor(run)
  if (!run.conversationId || cursor.resumedHandoff || typeof cursor.waitStartedAt !== 'string')
    return
  if (
    !readGraph(run.graph).nodes.some(
      (node) =>
        node.type === 'let_assistant_answer' &&
        (!visitedNodeIds || visitedNodeIds.includes(node.id))
    )
  )
    return
  const [ended] = await executor
    .select({ id: workflowRunEvents.id })
    .from(workflowRunEvents)
    .where(
      and(
        eq(workflowRunEvents.runId, run.id),
        inArray(workflowRunEvents.kind, ['block_engaged', 'swept_assistant_expired'])
      )
    )
    .limit(1)
  // A timer has no question to match. Only infer a missing flag for
  // transfers old enough to lack the recorded origin.
  if (
    ended &&
    (await savedHandoffForWait(executor, run.conversationId, {
      since: run.startedAt,
      until: new Date(cursor.waitStartedAt),
    }))
  )
    cursor.resumedHandoff = { waitStartedAt: run.startedAt.toISOString() }
}

/** Read what the run is on again, for a step after a wait, a retry or a write. */
async function runContext(
  run: WorkflowRun,
  opts?: { blockAnswer?: BlockAnswer; assistantOutcome?: AssistantOutcome }
) {
  if (run.conversationId) return resolveConditionContext(run.conversationId, opts)
  return run.ticketId ? resolveTicketConditionContext(run.ticketId) : null
}

/** The job already claimed this run. Finish the original plan without
 * entering the dispatcher again, spending the cap or selecting a new branch. */
export async function recoverConversationRun(
  run: WorkflowRun,
  workflow: Workflow,
  progress?: DispatchProgress
) {
  const saved = checkpoint(run)
  if (!saved?.plan || !(run.conversationId || run.ticketId)) return interruptRunning(run)
  if (readCursor(run).waitKind === 'timer') await restoreTimerHandoff(db, run, run.cursor)
  if (run.ticketId) {
    const ended = await ticketRunEnded(db, run.ticketId)
    if (ended) return interruptWithReason(run, ended)
  }
  const ctx = await runContext(run)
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
  if (!run.conversationId && !run.ticketId) return 'interrupted' as const
  if (run.ticketId && (await ticketRunEnded(db, run.ticketId))) return 'interrupted' as const
  const workflow = await getWorkflow(run.workflowId)
  if (workflow?.status !== 'live' || (await isFeaturePaused('workflows'))) {
    return 'interrupted' as const
  }
  if ((cursor.waitKind ?? 'timer') === 'timer') {
    if (await supersededDuringPause(run, workflow)) return 'interrupted' as const
  }

  const ctx = await runContext(run, {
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
    assistantCloseReplies?: number
    resumedHandoff?: boolean
    assistantConfirmationMessageId?: string
    /** null matches only a legacy wait with no sequence. */
    expectedWaitSeq?: number | null
    ratingSubmittedAt?: Date
    ratingReplyCreatedAt?: string
    progress?: DispatchProgress
    timerJob?: Pick<ClaimedJob, 'id' | 'leaseToken'>
    /** The timer of a run on a ticket with no conversation. */
    ticketTimer?: boolean
    /** Record the cause of the resume in the same transaction as the claim. */
    claimEvent?: 'block_engaged' | 'swept_assistant_expired'
  }
): Promise<WorkflowRun | null> {
  const kind: WaitKind = opts?.blockAnswer
    ? 'input'
    : opts?.assistantOutcome
      ? 'assistant'
      : opts?.ticketTimer
        ? 'ticket'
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
        : undefined,
      previous.blockMessageId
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
  const watchFor =
    typeof prepared === 'string' || !prepared.conversationId || previous.teamVersion
      ? 0
      : teamWatchSeconds(readGraph(waiting.graph ?? prepared.workflow.graph), previous)

  const resumeCursor = { ...waiting.cursor }
  // Only a confirmed handoff or expiry ends the assistant's original turn.
  // An automated close must neither drop the count nor reset it to today's.
  if (kind === 'assistant' && opts?.claimEvent) {
    delete resumeCursor.silenceReplies
    delete resumeCursor.silenceReplyVersion
  }
  if (
    kind === 'assistant' &&
    previous.silenceReplies !== undefined &&
    opts?.assistantCloseReplies !== undefined
  ) {
    resumeCursor.assistantCloseReplies = opts.assistantCloseReplies
  }
  if (resumeCursor.silenceReplies === undefined && (opts?.claimEvent || previous.ratingOnFile)) {
    resumeCursor.reminderReview = 'unnecessary'
  }

  // Keep the transaction short. No variable lookups, network calls or
  // message delivery under a row lock.
  const claim = async (executor: Transaction) => {
    // An automated close can run actions before the next timer gets
    // a chance to check a legacy reminder's transcript.
    const legacyClose =
      kind === 'assistant' &&
      opts?.assistantOutcome === 'escalated' &&
      !opts.claimEvent &&
      previous.silenceReplies === undefined &&
      previous.reminderReview !== 'unnecessary' &&
      typeof prepared !== 'string' &&
      prepared.plan.actions.length > 0
    if (legacyClose || (kind === 'timer' && prepared !== 'interrupted' && olderTimer(previous))) {
      const checked = await upgradeTimer(executor, waiting, and(...claimFilters))
      if (!checked) return []
      if (checked.state === 'interrupted' || checked.cursor.reminderHoldReason) return [checked]
      Object.assign(resumeCursor, checked.cursor)
      if (legacyClose && checked.cursor.silenceReplies !== undefined) {
        resumeCursor.assistantCloseReplies =
          opts?.assistantCloseReplies ?? checked.cursor.silenceReplies
      }
    }
    if (kind === 'timer') await restoreTimerHandoff(executor, waiting, resumeCursor)
    let resumedHandoff = opts?.resumedHandoff
    // Serialize with public replies and transfers before updating the run.
    if (kind === 'assistant' && waiting.customerFacing && waiting.conversationId) {
      await executor
        .select({ id: conversations.id })
        .from(conversations)
        .where(eq(conversations.id, waiting.conversationId))
        .for('no key update')
      if (previous.waitStartedAt) {
        const replySince = new Date(previous.waitStartedAt)
        const replies = previous.teammateRepliesAtWait
        if (
          (await earliestHumanReplyAfter(waiting.conversationId, replySince, executor)) ||
          (typeof replies === 'number' &&
            (await teammateRepliesThrough(executor, waiting.conversationId, replySince)) > replies)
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
      if (
        opts?.claimEvent === 'swept_assistant_expired' &&
        !previous.resumedHandoff &&
        typeof prepared !== 'string'
      ) {
        // Read after taking the lock. A timeout is still a timeout in the
        // timeline, but its actions need the same checks as a handoff.
        // An answer to the run's first wait can arrive before it is saved.
        const since = new Date(
          (previous.waitSeq ?? 1) > 1 && previous.waitStartedAt
            ? previous.waitStartedAt
            : waiting.startedAt
        )
        resumedHandoff = await savedHandoffForWait(executor, waiting.conversationId, {
          since,
          wait:
            previous.waitSeq == null ? undefined : { runId: waiting.id, waitSeq: previous.waitSeq },
        })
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
          ...resumeCursor,
          ...(kind === 'assistant' && resumedHandoff && !previous.resumedHandoff
            ? {
                resumedHandoff: {
                  waitStartedAt: previous.waitStartedAt ?? waiting.startedAt.toISOString(),
                },
              }
            : {}),
          ...(watchFor && typeof prepared !== 'string' && prepared.conversationId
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
          ...(opts?.assistantConfirmationMessageId
            ? { assistantConfirmationMessageId: opts.assistantConfirmationMessageId }
            : {}),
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
    if (prepared === 'interrupted' && run.ticketId) {
      const ended = await ticketRunEnded(executor, run.ticketId)
      if (ended) await logRunEvent(run.id, run.workflowId, run.subjectPrincipalId, ended, executor)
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
    teammateEventId?: string
    closeEventId?: string
    visitorMessageId?: string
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
  if (opts?.visitorMessageId) {
    // The close can reach the queue first. Compare the message on the
    // current row so this protection survives a concurrent wait claim.
    filters.push(
      sql`${workflowRuns.cursor}->>'assistantConfirmationMessageId' IS DISTINCT FROM ${opts.visitorMessageId}`
    )
  }
  if (opts?.visitorEventId) {
    // The score or expiry job may already have consumed this exact answer.
    // Check the current row so a concurrent claim cannot be interrupted.
    filters.push(
      sql`${workflowRuns.cursor}->>'ratingMessageEventId' IS DISTINCT FROM ${opts.visitorEventId}`
    )
  }
  const messageId = opts?.visitorEventId ?? opts?.teammateEventId
  if (messageId) filters.push(unseenByManualRun(conversationId, 'message.created', messageId))
  if (opts?.closeEventId) {
    filters.push(
      unseenByManualRun(conversationId, 'conversation.status_changed', opts.closeEventId)
    )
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
