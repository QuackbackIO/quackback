import type { PrincipalId, TeamId, WorkflowId } from '@quackback/ids'
import { db, type Workflow, type WorkflowRun } from '@/lib/server/db'
import type { ConditionContext } from '@/lib/shared/workflows/condition.evaluator'
import type { WalkResult, WorkflowGraph } from '@/lib/shared/workflows/graph'
import type { WorkflowAction, ActionResult } from './action.executor'
import { MAX_WAIT_SECONDS } from './workflow.schemas'
import { finishAction } from './workflow-checkpoint'
import type { DispatchProgress } from './workflow-dispatch-progress'
import { logRunEvent } from './workflow-run-events'

export type Owners = { team: TeamId | null; agent: PrincipalId | null }
export type Winners = Partial<Record<keyof Owners, WorkflowId>>

// Include a route after a wait even though it isn't in this segment's plan.
// A rule without assignments needs no owner data on its run or dispatch job.
export function guardsAssignments(workflow: Workflow) {
  const nodes = (workflow.graph as Partial<WorkflowGraph> | null)?.nodes
  return (
    workflow.class === 'background' &&
    Array.isArray(nodes) &&
    nodes.some((node) => node?.type === 'action' && node.action && assignmentField(node.action))
  )
}

export function ownersAtStart(ctx: ConditionContext): Owners {
  return {
    team: ctx.conversation.assignedTeamId as TeamId | null,
    agent: (ctx.conversation.assignedAgentPrincipalId ?? null) as PrincipalId | null,
  }
}

/** Register a team watch only for an unvisited assignment beyond a wait.
 * Allow the whole graph's timers plus one extra maximum wait for responses
 * or worker downtime. If the evidence expires, leave the current team alone. */
export function teamWatchSeconds(
  graph: WorkflowGraph,
  plan: { resumeNodeId?: string | null; visitedNodeIds?: string[] }
) {
  if (!plan.resumeNodeId) return 0
  if (
    !graph.nodes.some(
      (n) =>
        n?.type === 'action' &&
        n.action?.type === 'assign_team' &&
        !plan.visitedNodeIds?.includes(n.id)
    )
  )
    return 0
  return graph.nodes.reduce(
    (ttl, node) =>
      node?.type === 'wait' && Number.isSafeInteger(node.seconds) && node.seconds > 0
        ? ttl + node.seconds
        : ttl,
    MAX_WAIT_SECONDS
  )
}

export function assignmentField(action: WorkflowAction) {
  if (action.type === 'assign_team') return 'team'
  if (action.type === 'assign_agent') return 'agent'
  return null
}

/**
 * Order only contenders for this event. Start their runs in priority order
 * so crash recovery can use the same order from the job's receipt. Tags,
 * webhooks and other work can proceed until the first conflicting write.
 * Never hold a database connection while waiting for another rule.
 */
export class AssignmentOrder {
  private starts = Promise.resolve()
  private writes = Promise.resolve()
  readonly winners: Winners

  constructor(readonly progress?: DispatchProgress) {
    this.winners = progress?.winners ?? {}
  }

  reserve(plan: WalkResult) {
    const last = plan.actions.findLastIndex((action) => assignmentField(action) !== null)
    if (last < 0) return
    const start = this.starts
    const write = this.writes
    const started = Promise.withResolvers<void>()
    const finished = Promise.withResolvers<void>()
    // A capped or paused rule can drop out before its turn. Keep its
    // predecessors in both chains when releasing it early.
    this.starts = start.then(() => started.promise)
    this.writes = write.then(() => finished.promise)
    return {
      order: this,
      last,
      start,
      write,
      started: started.resolve,
      release() {
        started.resolve()
        finished.resolve()
      },
    }
  }
}

export type AssignmentTurn = ReturnType<AssignmentOrder['reserve']>

/** The assignment service returns only the fields this step actually owns.
 * Keep the job's winner, timeline reason and next action in one commit. */
export async function finishAssignment(
  run: WorkflowRun,
  index: number,
  order: AssignmentOrder | undefined,
  prior: Owners | undefined,
  result: Partial<Owners> | undefined,
  skipReason: NonNullable<ActionResult['assignmentSkipped']> | `priority:${WorkflowId}` = 'newer'
) {
  const owners = prior && result && { ...prior, ...result }
  const winners = { ...order?.winners }
  if (result?.team) winners.team = run.workflowId
  if (result?.agent) winners.agent = run.workflowId
  const committed = await db.transaction(async (tx) => {
    if (!(await finishAction(run, index, { owners }, tx))) return false
    if (result) {
      await order?.progress?.recordWinners(tx, winners)
    } else {
      await logRunEvent(
        run.id,
        run.workflowId,
        run.subjectPrincipalId,
        `assignment_skipped:${skipReason}`,
        tx
      )
    }
    return true
  })
  if (committed && order) Object.assign(order.winners, winners)
  return committed
}
