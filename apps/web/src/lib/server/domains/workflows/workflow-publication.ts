import {
  conversationAttributeDefinitions,
  eq,
  inArray,
  type Database,
  type Workflow,
} from '@/lib/server/db'
import { HANDOFF_REASON_ATTRIBUTE } from '@/lib/shared/conversation/types'
import { ValidationError, withRefusalValues } from '@/lib/shared/errors'
import {
  NEEDS_SETUP_ATTRIBUTE,
  NEEDS_SETUP_POLICY,
  NEEDS_SETUP_TAG,
  NEEDS_SETUP_TEAM,
} from '@/lib/shared/workflows/template-references'
import {
  ATTRIBUTE_FIELD_PREFIX,
  type WorkflowCondition,
} from '@/lib/shared/workflows/condition.evaluator'
import {
  possibleSuccessorIds,
  type WorkflowGraph,
  type WorkflowNode,
} from '@/lib/shared/workflows/graph'
import type { ValidatedWorkflowGraph } from './workflow.schemas'

const templateSelects = new Map([
  ['issue_type', 'Issue type'],
  [HANDOFF_REASON_ATTRIBUTE.key, HANDOFF_REASON_ATTRIBUTE.label],
  ['urgency', 'Urgency'],
  ['sentiment', 'Sentiment'],
])

const choiceMessages = {
  assign_team: 'Choose a team for each assignment.',
  apply_sla: 'Choose an SLA policy for each deadline.',
  add_tag: 'Choose a tag for each tag action.',
  remove_tag: 'Choose a tag for each tag action.',
  attribute: 'Choose where to save each answer.',
}

export type TemplateIssue =
  | { code: 'WORKFLOW_SETUP_REQUIRED'; choice: keyof typeof choiceMessages; message: string }
  | { code: 'WORKFLOW_OPTION_REQUIRED'; values: { field: string }; message: string }

function missingChoice(choice: keyof typeof choiceMessages): TemplateIssue {
  return { code: 'WORKFLOW_SETUP_REQUIRED', choice, message: choiceMessages[choice] }
}

export async function findTemplateIssue(
  graph: Workflow['graph'],
  tx: Pick<Database, 'select'>
): Promise<TemplateIssue | undefined> {
  const { nodes, edges } = (graph ?? {}) as Partial<ValidatedWorkflowGraph>
  if (!Array.isArray(nodes) || !Array.isArray(edges)) return

  // Older saved graphs were not always validated.
  const steps = nodes.filter(Boolean)
  const graphToWalk = { nodes: steps, edges: edges.filter(Boolean) } as WorkflowGraph
  // Imported graphs can contain disconnected steps, cycles and repeated IDs.
  // Like the walker, start at the first trigger and use the first step with an ID.
  const trigger = steps.find((node) => node.type === 'trigger')
  if (!trigger) return
  const reachable = new Set<(typeof steps)[number]>([trigger])
  for (const node of reachable) {
    for (const id of possibleSuccessorIds(graphToWalk, node as WorkflowNode)) {
      const next = steps.find((step) => step.id === id)
      if (next) reachable.add(next)
    }
  }

  // Check standalone comparisons only. Leave grouped rules, trigger
  // audiences and the {} default path in older graphs unchanged.
  const blank = new Map<string, string>()
  function checkChoice(condition: WorkflowCondition) {
    if (!condition || typeof condition !== 'object' || !('field' in condition)) return
    if (condition.op !== 'eq' || condition.value !== '' || typeof condition.field !== 'string')
      return
    if (!condition.field.startsWith(ATTRIBUTE_FIELD_PREFIX)) return
    const key = condition.field.slice(ATTRIBUTE_FIELD_PREFIX.length)
    const label = templateSelects.get(key)
    if (label) blank.set(key, label)
  }

  let checkAttribute = false
  for (const node of reachable) {
    if (node.type === 'condition') checkChoice(node.condition)
    if (node.type === 'branch' && Array.isArray(node.branches)) {
      for (const path of node.branches) if (path && !path.otherwise) checkChoice(path.condition)
    }
    if (node.type === 'action' && node.action) {
      const action = node.action
      if (action.type === 'assign_team' && action.teamId === NEEDS_SETUP_TEAM) {
        return missingChoice(action.type)
      }
      if (action.type === 'apply_sla' && action.policyId === NEEDS_SETUP_POLICY) {
        return missingChoice(action.type)
      }
      if (
        (action.type === 'add_tag' || action.type === 'remove_tag') &&
        action.tagId === NEEDS_SETUP_TAG
      ) {
        return missingChoice(action.type)
      }
    }
    if (
      (node.type === 'collect_data' || node.type === 'collect_reply') &&
      node.attributeKey === NEEDS_SETUP_ATTRIBUTE
    ) {
      checkAttribute = true
    }
  }

  if (blank.size) {
    const attrs = conversationAttributeDefinitions
    // The handoff reason dropdown only exists after the first handoff.
    // Treat a missing built-in as a dropdown, but respect a workspace that
    // already uses the same key for another field type.
    // Workflow managers may lack permission to see workspace labels.
    const definitions = await tx
      .select({ key: attrs.key, fieldType: attrs.fieldType })
      .from(attrs)
      .where(inArray(attrs.key, [...blank.keys()]))
    for (const [key, label] of blank) {
      const field = definitions.find((row) => row.key === key)
      if (field && field.fieldType !== 'select') continue
      return {
        code: 'WORKFLOW_OPTION_REQUIRED',
        message: `Choose an option for ${label} or use “is empty”.`,
        values: { field: label },
      }
    }
  }

  // Attribute keys are free text. Even this exact key can belong to a real
  // definition, including one that has since been archived.
  if (checkAttribute) {
    const [existing] = await tx
      .select({ id: conversationAttributeDefinitions.id })
      .from(conversationAttributeDefinitions)
      .where(eq(conversationAttributeDefinitions.key, NEEDS_SETUP_ATTRIBUTE))
      .limit(1)
    if (!existing) return missingChoice('attribute')
  }
}

export async function assertTemplateReady(graph: Workflow['graph'], tx: Pick<Database, 'select'>) {
  const issue = await findTemplateIssue(graph, tx)
  if (!issue) return
  const error = new ValidationError(issue.code, issue.message)
  throw issue.code === 'WORKFLOW_OPTION_REQUIRED' ? withRefusalValues(error, issue.values) : error
}
