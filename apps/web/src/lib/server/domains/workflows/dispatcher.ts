/**
 * The workflow dispatcher (support platform §4.6, Slice 5d-ii). One entry point,
 * dispatchWorkflowTrigger, turns a trigger into runs: it gates on a human actor
 * (automated actors never re-trigger workflows — the single most important guard
 * against loops), loads the live workflows for the trigger, resolves the condition
 * snapshot once, then applies the two execution classes:
 *
 *   - customer_facing = EXCLUSIVE per conversation: evaluated in drag order, the
 *     first that actually runs locks the conversation and the rest are skipped;
 *     if a run is already live on the conversation, none start.
 *   - background = PARALLEL: every cap-permitted workflow runs independently.
 *
 * A workflow scoped to specific trigger channels, an audience condition
 * (triggerSettings.audience — dispatcher.guards.ts's audienceAllows) or a
 * send window (triggerSettings.sendWindow — sendWindowAllows) is filtered
 * out before the (costlier) per-person frequency cap is checked. Both read
 * the SAME resolved `ctx` every graph condition in the run reads, so an
 * audience predicate never re-queries. The event-bus handler (Slice 5d-iii)
 * constructs the trigger from a dispatched event and calls this.
 *
 * `opts.targetWorkflowId` narrows the whole flow above to exactly one
 * pre-selected workflow instead of every live workflow for the trigger type —
 * event-trigger.ts's dispatchWorkflowsForEvent uses this for the two
 * timer-driven unresponsive triggers (see DispatchWorkflowTriggerOpts' doc);
 * every guard (channel, audience, send window, frequency cap, the
 * customer_facing exclusive lock) still applies exactly as it would in the
 * generic fan-out, since `live` is just a differently-populated array of the
 * same shape either way.
 */
import {
  AssignmentOrder,
  guardsAssignments,
  ownersAtStart,
  type AssignmentTurn,
} from './workflow-assignment'
import type { SlaApproachingBreachEvent } from '@/lib/server/events/types'
import { dueWarnings, recheckAfterSnooze } from './workflow-sla-warning'
import type { DispatchProgress } from './workflow-dispatch-progress'
import type {
  ConversationId,
  ConversationMessageId,
  PrincipalId,
  TicketId,
  WorkflowId,
} from '@quackback/ids'
import type { PrincipalType } from '@/lib/server/policy/types'
import { db, type Workflow } from '@/lib/server/db'
import type { TicketStatusCategory } from '@/lib/shared/db-types'
import { logger } from '@/lib/server/logger'
import { isFeaturePaused } from '@/lib/server/domains/plan-limits/plan-limits.service'
import { listLiveWorkflowsForTrigger, getWorkflow } from './workflow.service'
import { resolveConditionContext, resolveTicketConditionContext } from './condition.context'
import { safeOnEmailRelease } from './email-routing'
import { planWorkflow, runWorkflow, type RunWorkflowOptions } from './workflow.engine'
import {
  channelAllows,
  audienceAllows,
  sendWindowAllows,
  frequencyCapAllows,
  hasActiveCustomerFacingRun,
  ticketStatusCategoryAllows,
  pagePathAllows,
} from './dispatcher.guards'
import {
  someConditionField,
  PERSON_ATTRIBUTE_FIELD_PREFIX,
  COMPANY_ATTRIBUTE_FIELD_PREFIX,
  type WorkflowCondition,
} from '@/lib/shared/workflows/condition.evaluator'
import type { WorkflowNode } from '@/lib/shared/workflows/graph'

const log = logger.child({ component: 'workflow-dispatcher' })

/** Whether `field` names one of the fields condition.context.ts's
 *  person/company join (resolvePersonCompanyContext) is the only resolver
 *  for. Deliberately excludes `person.segments` — that's a separate,
 *  unconditional resolution (segmentIdsForPrincipal), not part of what this
 *  gate controls. */
function needsPersonOrCompanyJoin(field: string): boolean {
  return (
    field === 'person.email' ||
    field === 'person.country' ||
    field === 'person.locale' ||
    field === 'person.plan' ||
    field.startsWith(PERSON_ATTRIBUTE_FIELD_PREFIX) ||
    field.startsWith(COMPANY_ATTRIBUTE_FIELD_PREFIX)
  )
}

/** Whether `field` names one of the fields condition.context.ts's paired-
 *  ticket lookup (resolveTicketContext) is the only resolver for. */
function needsTicketLookup(field: string): boolean {
  return field === 'ticket.type'
}

/** Read a stored graph defensively, same "malformed shape contributes
 *  nothing" convention workflow.service.ts's own readGraphNodes follows —
 *  duplicated locally (a two-line function) rather than imported, to avoid
 *  reaching into that module for a helper this is its only other user of. */
function readGraphNodes(graph: unknown): WorkflowNode[] {
  const nodes = (graph as { nodes?: unknown } | null)?.nodes
  return Array.isArray(nodes) ? (nodes as WorkflowNode[]) : []
}

/** Whether ANY node in `graph` (a standalone `condition` gate, or any branch
 *  of a `branch` node) references a field `predicate` names. */
function graphReferencesField(graph: unknown, predicate: (field: string) => boolean): boolean {
  for (const node of readGraphNodes(graph)) {
    if (node.type === 'condition' && someConditionField(node.condition, predicate)) return true
    if (
      node.type === 'branch' &&
      node.branches.some((b) => someConditionField(b.condition, predicate))
    ) {
      return true
    }
  }
  return false
}

/**
 * Whether resolving THIS batch of live workflows ever reads a field
 * `predicate` names — walked once per dispatch (not cached: `live` is already
 * a fresh, small, per-trigger read) across each workflow's audience condition
 * and its graph's condition/branch nodes. Each optional piece of the
 * condition snapshot costs its own query, so a workflow that never names one
 * of its fields must not pay for it; this is how the dispatcher decides to
 * skip a resolution entirely when NONE of the live workflows for a trigger
 * reads it.
 */
function anyWorkflowReferencesField(
  live: readonly Workflow[],
  predicate: (field: string) => boolean
): boolean {
  return live.some((wf) => {
    const audience = wf.triggerSettings?.audience
    if (
      audience !== undefined &&
      audience !== null &&
      typeof audience === 'object' &&
      !Array.isArray(audience) &&
      someConditionField(audience as WorkflowCondition, predicate)
    ) {
      return true
    }
    return graphReferencesField(wf.graph, predicate)
  })
}

/**
 * The single live workflow named by `workflowId`, as a length-1 (or empty)
 * array so the caller can treat a targeted dispatch identically to the
 * generic multi-workflow fan-out below — looked up fresh (never trusted from
 * the sweep that decided to target it) and only kept when it's still live
 * and still subscribed to `triggerType`. A stale/deleted/paused/edited
 * workflow (the sweep and this dispatch are not atomic — a workflow can be
 * edited or paused in between) is simply skipped, same as a channel/cap/lock
 * miss would be.
 */
async function loadTargetedWorkflow(
  workflowId: WorkflowId,
  triggerType: string,
  subjectId: ConversationId | TicketId | null | undefined
): Promise<Workflow[]> {
  const workflow = await getWorkflow(workflowId)
  if (!workflow || workflow.status !== 'live' || workflow.triggerType !== triggerType) {
    log.debug(
      { workflowId, subjectId, triggerType },
      'targeted dispatch workflow no longer live/matching; skipping'
    )
    return []
  }
  return [workflow]
}

export interface WorkflowTrigger {
  triggerType: string
  /** Null for a ticket with no conversation, which `ticketId` names. */
  conversationId: ConversationId | null
  ticketId?: TicketId
  /** The triggering actor's type, reported truthfully; 'service' (automated)
   *  is gated out below unless the trigger opts out via allowServiceActor. */
  actorType: PrincipalType
  /** Exempts this trigger from the automated-actor gate. Only for a
   *  service-authored event that is a terminal, one-time signal (the AI
   *  assistant's hand-off) — never for an event a workflow action can itself
   *  produce, which would reopen the loop the gate exists to stop. */
  allowServiceActor?: boolean
  /**
   * Subject for per-person limits. Omit to use the conversation's
   * customer for changes, ratings, linked tickets and silence timers.
   * Explicit null leaves events such as teammate messages and SLA
   * warnings outside the per-person limit.
   */
  subjectPrincipalId?: PrincipalId | null
  visitorMessageId?: ConversationMessageId
  slaWarning?: SlaApproachingBreachEvent
  /** The triggering message (body + sender), if the trigger carried one. */
  message?: { body: string; senderType?: 'visitor' | 'agent' } | null
  /**
   * `ticket.status_changed` only (ticket triggers extension): the category
   * the ticket ENTERED on this event — a genuine crossing, resolved once by
   * event-trigger.ts off the event's own previous/new category fields — or
   * null when this status_changed event is same-category churn. Undefined
   * for every other trigger type. `ticketStatusCategoryAllows` below compares
   * a live workflow's own `triggerSettings.ticketStatusCategory` against
   * this, never against a raw event payload.
   */
  ticketStatusCategory?: TicketStatusCategory | null
  ticketField?: string
  ticketNewValue?: string | null
  /**
   * `page.visited` only (page-visit trigger): the visited URL's pathname,
   * carried from the beacon by track.service.ts's dispatchPageVisitWorkflows.
   * `pagePathAllows` below compares a live workflow's own
   * `triggerSettings.pagePath` against this, never against the raw beacon
   * URL. Undefined for every other trigger type.
   */
  pagePath?: string
}

export interface DispatchWorkflowTriggerOpts {
  /** On first release only, permit immediate, team-only routing graphs. */
  releasedEmail?: boolean
  /**
   * The caller (dispatchWorkflowsForEvent) may already know whether a
   * customer-facing run is active on this conversation — it just resumed one
   * (still active) or just settled every waiting run via interruptWaitingRuns
   * (nothing left) earlier in the SAME dispatch cycle. Passing that answer
   * here skips this function's own hasActiveCustomerFacingRun SELECT, which
   * would otherwise just re-read what the caller already learned.
   *
   * Only ever a hint, never authoritative: the partial unique index on
   * workflow_runs is still the real exclusive lock (runWorkflow's insert
   * catches a 23505 the same way regardless of this hint), so a stale value
   * — a resumed run settling to terminal a moment later, or an interrupt call
   * that excluded one run — only costs an extra no-op insert attempt at
   * worst, never lets a second customer-facing run actually land. Omitted
   * (undefined) falls back to the original query, unchanged.
   */
  activeCustomerFacingRunHint?: boolean
  /**
   * Target exactly one workflow instead of fanning out to every live workflow
   * subscribed to `trigger.triggerType` — for the two timer-driven
   * unresponsive triggers (support platform §4.6), whose per-workflow
   * `inactivityMinutes` threshold means workflow-sweep.ts has already decided
   * WHICH ONE workflow this firing is for (scanUnresponsiveForWorkflow scans
   * each live workflow with ITS OWN threshold; the generic fan-out below has
   * no concept of that per-workflow setting, so it can't be used directly).
   * Everything downstream — the guard loop, the exclusive lock, the
   * frequency cap — runs exactly as it would for a single-element `live`
   * array from the generic path; only how `live` is populated differs. See
   * loadTargetedWorkflow for what happens when the named workflow no longer
   * qualifies.
   */
  targetWorkflowId?: WorkflowId
  claimDate?: RunWorkflowOptions['claimDate']
  /** The original silence, even if the same customer has since gone quiet again. */
  silenceSinceAt?: string
  progress?: DispatchProgress
}

export async function dispatchWorkflowTrigger(
  trigger: WorkflowTrigger,
  opts?: DispatchWorkflowTriggerOpts
): Promise<void> {
  // Human-caused only: an automated (service) actor never re-triggers workflows
  // unless the trigger's mapping explicitly vouched for it (allowServiceActor).
  if (trigger.actorType === 'service' && !trigger.allowServiceActor) return

  const { conversationId, ticketId } = trigger
  const subjectId = conversationId ?? ticketId
  const candidates = opts?.targetWorkflowId
    ? await loadTargetedWorkflow(opts.targetWorkflowId, trigger.triggerType, subjectId)
    : await listLiveWorkflowsForTrigger(trigger.triggerType)
  const live = opts?.releasedEmail
    ? candidates.filter(safeOnEmailRelease)
    : conversationId
      ? candidates
      : // Nobody is there to talk to, so a customer-facing workflow never runs.
        candidates.filter((wf) => wf.class === 'background')
  const progress = opts?.progress
  const remaining = progress?.pending(live) ?? live
  if (remaining.length === 0) return
  // Paused after the plan limits grace: live workflows keep their status and
  // start again on upgrade. Asked only once a live workflow would run.
  if (await isFeaturePaused('workflows')) {
    log.debug(
      { triggerType: trigger.triggerType },
      'workflows paused on this plan; not dispatching'
    )
    return
  }

  const { pending, warning } = trigger.slaWarning
    ? await dueWarnings(trigger.slaWarning, remaining, progress)
    : { pending: remaining, warning: undefined }
  if (!pending.length) return
  const customerFacing = pending.filter((w) => w.class === 'customer_facing')

  // Resolve the snapshot once (every condition reads the same instant) and, only
  // when there are customer_facing workflows, probe the exclusive lock — both are
  // independent, so run them together. The hint (see DispatchWorkflowTriggerOpts)
  // skips the probe entirely when the caller already knows the answer. Whether
  // to pay for the person/company join and the paired-ticket lookup is decided
  // off THIS batch of live workflows (see anyWorkflowReferencesField) — cheap
  // and pure, so neither needs to join the Promise.all below.
  const resolvePersonCompany = anyWorkflowReferencesField(pending, needsPersonOrCompanyJoin)
  const resolveTicket = anyWorkflowReferencesField(pending, needsTicketLookup)
  const [ctx, alreadyLocked] = await Promise.all([
    conversationId
      ? resolveConditionContext(conversationId, {
          message: trigger.message,
          resolvePersonCompany,
          resolveTicket,
        })
      : ticketId
        ? resolveTicketConditionContext(ticketId, { resolvePersonCompany })
        : null,
    customerFacing.length === 0 || !conversationId
      ? Promise.resolve(false)
      : opts?.activeCustomerFacingRunHint !== undefined
        ? Promise.resolve(opts.activeCustomerFacingRunHint)
        : hasActiveCustomerFacingRun(conversationId),
  ])
  if (!ctx) return
  if (trigger.triggerType === 'ticket.updated') ctx.ticketNewValue = trigger.ticketNewValue
  // A snooze can also hide a rule by changing what its audience or branches
  // read. Check the clock after those facts and before judging any rule.
  if (warning && progress) {
    if (await db.transaction((tx) => recheckAfterSnooze(tx, warning, progress))) return
  }

  // Only a missing subject falls back to the customer. Preserve explicit null.
  const subject =
    trigger.subjectPrincipalId !== undefined
      ? trigger.subjectPrincipalId
      : ((ctx.conversation.visitorPrincipalId ?? null) as PrincipalId | null)
  const eligible = (wf: Workflow) =>
    // A ticket with no conversation came by no channel, so no list names it.
    channelAllows(wf, ctx.conversation.channel ?? 'none') &&
    ticketStatusCategoryAllows(wf, trigger) &&
    (trigger.triggerType !== 'ticket.updated' ||
      wf.triggerSettings.ticketField === undefined ||
      wf.triggerSettings.ticketField === trigger.ticketField) &&
    pagePathAllows(wf, trigger) &&
    audienceAllows(wf, ctx) &&
    sendWindowAllows(wf, ctx)

  // Decide which background graphs match before a customer or sibling run
  // can change the facts. Otherwise a retry might escalate the event because
  // a sibling raised its priority, even though the original event did not.
  const background = new Map<Workflow, NonNullable<ReturnType<typeof planWorkflow>>>()
  const failures = new Map<Workflow, unknown>()
  const failed = (wf: Workflow, err: unknown) => {
    failures.set(wf, err)
    log.error(
      { err, workflowId: wf.id, subjectId },
      'background workflow run failed; continuing other background workflows'
    )
  }
  for (const wf of pending) {
    if (wf.class !== 'background') continue
    try {
      if (!eligible(wf)) continue
      const plan = planWorkflow(wf, ctx, progress)
      if (plan) background.set(wf, plan)
    } catch (err) {
      failed(wf, err)
    }
  }
  progress?.selectBackground([...background.keys()], [...failures.keys()])

  const order = new AssignmentOrder(progress)
  if (progress && [...background.keys()].some(guardsAssignments))
    progress.originalOwners ??= ownersAtStart(ctx)
  const start = (wf: Workflow, assignment?: AssignmentTurn) =>
    runWorkflow(wf, ctx, {
      conversationId,
      ...(conversationId ? {} : { ticketId }),
      ...(trigger.triggerType === 'conversation.created' ? { fromConversationCreated: true } : {}),
      ...(trigger.triggerType === 'assistant.handed_off' ? { fromAssistantHandoff: true } : {}),
      subjectPrincipalId: subject,
      ...(progress && trigger.visitorMessageId
        ? { visitorMessageId: trigger.visitorMessageId }
        : {}),
      ...(opts?.claimDate ? { claimDate: opts.claimDate } : {}),
      ...(warning ? { slaWarning: warning } : {}),
      ...(opts?.silenceSinceAt !== undefined ? { silenceSinceAt: opts.silenceSinceAt } : {}),
      progress,
      plan: background.get(wf),
      ...(assignment ? { assignment } : {}),
    })

  // Customer-facing: exclusive. Skip entirely if one is already locked on this
  // conversation; otherwise the first that actually runs wins. A workflow the
  // channel guard rejects is never matched — the loop just moves on, so it
  // never consumes the exclusive first-match slot. frequencyCapAllows here is
  // only a cheap pre-check (skips an obviously-capped-out workflow before
  // paying for a transaction) — runWorkflow re-checks it authoritatively
  // under an advisory lock right before inserting the run, which is what
  // actually decides under concurrency.
  if (customerFacing.length > 0 && !alreadyLocked) {
    for (const wf of customerFacing) {
      if (!eligible(wf)) continue
      if (!(await frequencyCapAllows(wf, subject))) continue
      const run = await start(wf)
      if (progress?.recheckWarning) return
      if (run) break // locked + ran; the rest are excluded for this conversation
    }
  }

  // Background: parallel, every cap-permitted workflow. Same pre-check-only
  // caveat as above — runWorkflow's transaction-scoped re-check is authoritative.
  //
  // Finish siblings before reporting a failure to the queue. Only a job
  // with durable progress can safely retry this batch.
  await Promise.all(
    Array.from(background, async ([wf, plan]) => {
      // Reserve in list order, before any asynchronous cap or target check.
      const turn = order.reserve(plan)
      try {
        if (!(await frequencyCapAllows(wf, subject))) return
        if (turn) await turn.start
        await start(wf, turn)
      } catch (err) {
        failed(wf, err)
      } finally {
        turn?.release()
      }
    })
  )
  // A date start keeps its own receipt, so its sweep can also try again.
  if ((progress || opts?.claimDate) && failures.size) throw failures.values().next().value
}
