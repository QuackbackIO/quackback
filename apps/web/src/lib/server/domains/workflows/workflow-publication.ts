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

// Check only when making a graph live. Drafts and saved versions must keep
// accepting unfinished templates, including ones saved before this check.
export async function assertTemplateReady(graph: Workflow['graph'], tx: Pick<Database, 'select'>) {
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
        throw new ValidationError('WORKFLOW_SETUP_REQUIRED', 'Choose a team for each assignment.')
      }
      if (action.type === 'apply_sla' && action.policyId === NEEDS_SETUP_POLICY) {
        throw new ValidationError(
          'WORKFLOW_SETUP_REQUIRED',
          'Choose an SLA policy for each deadline.'
        )
      }
      if (
        (action.type === 'add_tag' || action.type === 'remove_tag') &&
        action.tagId === NEEDS_SETUP_TAG
      ) {
        throw new ValidationError('WORKFLOW_SETUP_REQUIRED', 'Choose a tag for each tag action.')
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
      throw withRefusalValues(
        new ValidationError(
          'WORKFLOW_OPTION_REQUIRED',
          `Choose an option for ${label} or use “is empty”.`
        ),
        { field: label }
      )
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
    if (!existing) {
      throw new ValidationError('WORKFLOW_SETUP_REQUIRED', 'Choose where to save each answer.')
    }
  }
}
