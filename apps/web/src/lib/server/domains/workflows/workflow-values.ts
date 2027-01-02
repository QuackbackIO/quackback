import {
  evaluateCondition,
  type ConditionContext,
  type ConditionLeaf,
  type WorkflowCondition,
} from '@/lib/shared/workflows/condition.evaluator'
import type { WorkflowGraph } from '@/lib/shared/workflows/graph'
import type { WaitCursor } from './workflow-wait-queue'

/**
 * The run owns an immutable graph. Its node, branch and group arrays keep
 * their order across JSONB round trips. Record only the results of the
 * trigger comparisons in that order. Never copy a message or field into a wait.
 * A mixed group must still read its other fields when the branch is reached.
 */
function messageTests(graph: WorkflowGraph) {
  const tests: ConditionLeaf[] = []
  function visit(condition: WorkflowCondition) {
    if ('field' in condition) {
      if (
        condition.field === 'message.body' ||
        condition.field === 'message.sender' ||
        condition.field === 'ticket.new_value'
      ) {
        tests.push(condition)
      }
      return
    }
    condition.all?.forEach(visit)
    condition.any?.forEach(visit)
  }
  for (const node of graph.nodes) {
    if (node.type === 'condition') visit(node.condition)
    if (node.type === 'branch') node.branches.forEach((path) => visit(path.condition))
  }
  return tests
}

export function captureMessageFacts(graph: WorkflowGraph, ctx: ConditionContext) {
  if (!ctx.message && ctx.ticketNewValue === undefined) return {}
  const tests = messageTests(graph)
  return tests.length ? { messageFacts: tests.map((test) => evaluateCondition(test, ctx)) } : {}
}

export function withMessageFacts(
  graph: WorkflowGraph,
  ctx: ConditionContext,
  facts?: boolean[]
): ConditionContext {
  if (!Array.isArray(facts) || !facts.length) return ctx
  const tests = messageTests(graph)
  if (tests.length !== facts.length || facts.some((value) => typeof value !== 'boolean')) return ctx
  return { ...ctx, messageMatches: new Map(tests.map((test, index) => [test, facts[index]!])) }
}

/** Carry only settings and facts that outlive an individual wait. */
export function pinnedRunValues(cursor: Partial<WaitCursor>) {
  return {
    ...(cursor.autoTranslate ? { autoTranslate: true } : {}),
    ...(cursor.onActionFailure === 'continue' ? { onActionFailure: 'continue' as const } : {}),
    ...(cursor.fromConversationCreated ? { fromConversationCreated: true } : {}),
    ...(cursor.fromAssistantHandoff ? { fromAssistantHandoff: true } : {}),
    ...(cursor.resumedHandoff ? { resumedHandoff: cursor.resumedHandoff } : {}),
    ...(cursor.ratingMessageEventId ? { ratingMessageEventId: cursor.ratingMessageEventId } : {}),
    ...(cursor.assistantConfirmationMessageId
      ? { assistantConfirmationMessageId: cursor.assistantConfirmationMessageId }
      : {}),
    ...(cursor.manualThroughEvent ? { manualThroughEvent: cursor.manualThroughEvent } : {}),
    ...(cursor.owners ? { owners: cursor.owners } : {}),
    ...(cursor.teamVersion ? { teamVersion: cursor.teamVersion } : {}),
    ...(cursor.workflowCause ? { workflowCause: cursor.workflowCause } : {}),
    ...(cursor.messageFacts ? { messageFacts: cursor.messageFacts } : {}),
    ...(typeof cursor.initialTeamAssignment === 'boolean'
      ? { initialTeamAssignment: cursor.initialTeamAssignment }
      : {}),
  }
}
