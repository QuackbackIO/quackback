/**
 * Runs the status subject's workflows (lib/shared/workflow-trigger-types.ts's
 * STATUS_TRIGGER_TYPES). A status trigger is about a monitor or an incident,
 * never a conversation, so this sits beside the conversation dispatcher
 * rather than inside it:
 *
 * - Every live workflow for the trigger whose monitor, group and impact
 *   filters (`triggerSettings.status`) match runs, each on its own: status
 *   workflows are background workflows, with nothing to hold exclusively and
 *   no person to cap runs for.
 * - A run walks the trigger's line of action steps (workflow-subject.ts keeps
 *   a status workflow to those) and applies each with
 *   status-action.executor.ts. A failing step follows the same policy as a
 *   conversation workflow. The run is recorded with no conversation.
 * - The facts every filter and step reads (the monitors, their groups, the
 *   impact) are read once per dispatch, from the team's view (hidden monitors
 *   included).
 */
import type { DispatchProgress } from './workflow-dispatch-progress'
import type { StatusComponentGroupId, StatusComponentId, StatusIncidentId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  inArray,
  statusComponents,
  statusIncidentComponents,
  statusIncidents,
  workflowRuns,
  isNull,
  type StatusComponentStatus,
  type Workflow,
  type WorkflowRun,
} from '@/lib/server/db'
import { logger } from '@/lib/server/logger'
import { isFeaturePaused } from '@/lib/server/domains/plan-limits/plan-limits.service'
import { runWithAuditAttribution, workflowAttribution } from '@/lib/server/audit/attribution'
import { componentReadFilter } from '@/lib/server/policy/status'
import { deriveImpact } from '@/lib/server/domains/status/status.calc'
import { listLiveWorkflowsForTrigger } from './workflow.service'
import { logRunEvent } from './workflow-run-events'
import { completeRunning, currentRun } from './workflow.engine'
import { mayStart } from './workflow-pause'
import { failurePolicy, handleActionFailure } from './workflow-failure'
import { beginAction, checkpoint, finishAction, startCheckpoint } from './workflow-checkpoint'
import { commitStatusEffect } from './status-publication'
import { applyStatusAction, isStatusRunAction } from './status-action.executor'
import { statusTriggerFilterSchema, type StatusTriggerFilter } from './workflow.schemas'
import type { WorkflowAction } from './action.executor'
import type { StatusTrigger } from './status-trigger'

const log = logger.child({ component: 'workflow-status-dispatcher' })

/** What a status trigger is about, as its filters and steps read it. */
export interface StatusFacts {
  componentIds: StatusComponentId[]
  /** Each monitor's name, for the run's own records and webhook payload. */
  monitors: { id: StatusComponentId; name: string; groupId: StatusComponentGroupId | null }[]
  groupIds: StatusComponentGroupId[]
  /** The incident's impact, or for a monitor, the impact its incident has when posted. */
  impact: string | null
  incident: { id: StatusIncidentId; title: string; impact: string } | null
}

/**
 * Read what the trigger is about. Null when its monitor or incident no longer
 * exists: there is nothing left to act on.
 */
export async function resolveStatusFacts(trigger: StatusTrigger): Promise<StatusFacts | null> {
  let incident: StatusFacts['incident'] = null
  let componentIds = trigger.componentIds
  if (trigger.incidentId) {
    const [row] = await db
      .select({
        id: statusIncidents.id,
        title: statusIncidents.title,
        impact: statusIncidents.impact,
      })
      .from(statusIncidents)
      .where(and(eq(statusIncidents.id, trigger.incidentId), isNull(statusIncidents.deletedAt)))
    if (row) incident = row
    else if (trigger.triggerType !== 'status.monitor_up') return null
    if (row && componentIds.length === 0) {
      const links = await db
        .select({ componentId: statusIncidentComponents.componentId })
        .from(statusIncidentComponents)
        .where(eq(statusIncidentComponents.incidentId, row.id))
      componentIds = links.map((l) => l.componentId)
    }
  }

  const monitors =
    componentIds.length === 0
      ? []
      : await db
          .select({
            id: statusComponents.id,
            name: statusComponents.name,
            groupId: statusComponents.groupId,
            downStatus: statusComponents.downStatus,
          })
          .from(statusComponents)
          .where(and(inArray(statusComponents.id, componentIds), componentReadFilter('team')))
  const monitorTrigger = trigger.downtimeId !== null
  if (monitorTrigger && monitors.length === 0) return null

  const impact = incident
    ? incident.impact
    : monitors[0]
      ? deriveImpact([monitors[0].downStatus as StatusComponentStatus])
      : null
  return {
    componentIds,
    monitors: monitors.map(({ id, name, groupId }) => ({ id, name, groupId })),
    groupIds: [...new Set(monitors.flatMap((m) => (m.groupId ? [m.groupId] : [])))],
    impact,
    incident,
  }
}

/** The workflow's monitor, group and impact filters; a malformed one restricts nothing. */
function readFilter(workflow: Workflow): StatusTriggerFilter {
  const parsed = statusTriggerFilterSchema.safeParse(workflow.triggerSettings?.status)
  return parsed.success ? parsed.data : {}
}

/** Whether the trigger's facts pass the workflow's filters: each non-empty list must match. */
export function statusFilterAllows(workflow: Workflow, facts: StatusFacts): boolean {
  const filter = readFilter(workflow)
  const anyOf = (wanted: readonly string[] | undefined, have: readonly string[]) =>
    !wanted?.length || have.some((v) => wanted.includes(v))
  return (
    anyOf(filter.monitorIds, facts.componentIds) &&
    anyOf(filter.groupIds, facts.groupIds) &&
    anyOf(filter.impacts, facts.impact ? [facts.impact] : [])
  )
}

interface StatusStep {
  nodeId: string
  action: WorkflowAction
}

/** The action steps in order from the trigger: a status workflow is a line. */
export function statusSteps(graph: unknown): StatusStep[] {
  const g = (graph ?? {}) as { nodes?: unknown; edges?: unknown }
  const nodes = Array.isArray(g.nodes)
    ? (g.nodes as { id: string; type: string; action?: WorkflowAction }[])
    : []
  const edges = Array.isArray(g.edges) ? (g.edges as { from: string; to: string }[]) : []
  const steps: StatusStep[] = []
  const seen = new Set<string>()
  let node = nodes.find((n) => n.type === 'trigger')
  while (node && !seen.has(node.id)) {
    seen.add(node.id)
    if (node.type === 'action' && node.action) steps.push({ nodeId: node.id, action: node.action })
    const next = edges.find((e) => e.from === node!.id)?.to
    node = next ? nodes.find((n) => n.id === next) : undefined
  }
  return steps
}

/** Run one status workflow for a trigger. Returns the settled run, or null when it has no steps. */
export async function runStatusWorkflow(
  workflow: Workflow,
  trigger: StatusTrigger,
  facts: StatusFacts,
  progress?: DispatchProgress
): Promise<WorkflowRun | null> {
  const steps = statusSteps(workflow.graph)
  if (steps.length === 0) return null

  const run = await db.transaction(async (tx) => {
    if (!(await mayStart(tx, workflow, progress?.occurredAt))) return null
    const [inserted] = await tx
      .insert(workflowRuns)
      .values({
        workflowId: workflow.id,
        conversationId: null,
        subjectPrincipalId: null,
        state: 'running',
        customerFacing: false,
        cursor: {
          ...startCheckpoint(progress?.jobId),
          ...failurePolicy(workflow.triggerSettings),
        },
        graph: workflow.graph,
      })
      .returning()
    await progress?.recordStart(tx, workflow, inserted.id)
    await logRunEvent(inserted.id, workflow.id, null, 'started', tx)
    return inserted
  })

  return run ? continueStatusRun(run, workflow, trigger, facts, progress, steps) : null
}

export async function continueStatusRun(
  run: WorkflowRun,
  workflow: Workflow,
  trigger: StatusTrigger,
  facts: StatusFacts,
  progress?: DispatchProgress,
  steps = statusSteps(run.graph)
) {
  const finished = await runWithAuditAttribution(workflowAttribution(workflow), async () => {
    const saved = checkpoint(run)
    let previousUpdateId = saved?.statusUpdateId
    // Only a retry immediately after publication has this step's receipt.
    // Consume it with the skip so another restart cannot log it twice.
    // Older workers kept the last update ID across later steps. Only
    // infer its position when no earlier publication could own it.
    let posted = saved?.statusUpdateIndex
    if (
      saved &&
      posted === undefined &&
      saved.next > 0 &&
      !steps
        .slice(0, saved.next - 1)
        .some((step) => step.action.type === 'add_status_incident_update')
    )
      posted = saved.next - 1
    if (
      previousUpdateId &&
      posted != null &&
      saved?.next === posted + 1 &&
      steps[posted]?.action.type === 'add_status_incident_update'
    ) {
      const skipped = await commitStatusEffect(run, posted, async () => ({
        skipped: 'already_posted',
      }))
      if (!skipped) return
      run.cursor = skipped.cursor
    }
    for (let index = saved?.next ?? 0; index < steps.length; index++) {
      const step = steps[index]!
      if (!(await beginAction(run, step.action))) return
      try {
        if (!isStatusRunAction(step.action)) {
          throw new Error(`${step.action.type} needs a conversation`)
        }
        const result = await applyStatusAction(step.action, {
          trigger,
          facts,
          workflow,
          run,
          index,
          retryPost: saved?.inFlight === 'post_status_incident' && saved.next === index,
          previousUpdateId,
          progress,
          nodeId: step.nodeId,
        })
        if (result === null) return
        if (typeof result !== 'string') {
          run.cursor = result.cursor
          previousUpdateId = result.updateId ?? previousUpdateId
          continue
        }
      } catch (err) {
        log.warn(
          { err, action: step.action.type, workflowId: workflow.id, runId: run.id },
          'status workflow action failed'
        )
        const result = await handleActionFailure(run, step.action.type, index, err)
        if (result !== 'continue') return
        continue
      }
      if (!(await finishAction(run, index))) return
    }
    return true
  })

  if (!finished) return currentRun(run.id)
  return completeRunning(run)
}

/**
 * Run matching status workflows independently. A queued dispatch waits for
 * all siblings before reporting a failure so it can retry unfinished work.
 */
export async function dispatchStatusWorkflows(
  trigger: StatusTrigger,
  progress?: DispatchProgress
): Promise<void> {
  const candidates = await listLiveWorkflowsForTrigger(trigger.triggerType)
  const live = progress?.pending(candidates) ?? candidates
  if (live.length === 0) return
  // Paused after the plan limits grace, as for every workflow.
  if (await isFeaturePaused('workflows')) return
  const facts = await resolveStatusFacts(trigger)
  if (!facts) return

  const matches = live.filter((wf) => wf.class === 'background' && statusFilterAllows(wf, facts))
  progress?.selectBackground(matches)
  let failure: unknown
  await Promise.all(
    matches.map(async (workflow) => {
      try {
        await runStatusWorkflow(workflow, trigger, facts, progress)
      } catch (err) {
        failure ??= err
        log.error(
          { err, workflowId: workflow.id, triggerType: trigger.triggerType },
          'status workflow run failed; continuing with the others'
        )
      }
    })
  )
  if (progress && failure) throw failure
}
