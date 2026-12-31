import { HANDOFF_REASON_ATTRIBUTE } from '@/lib/shared/conversation/types'
import { ATTRIBUTE_FIELD_PREFIX, type WorkflowCondition } from './condition.evaluator'

// A draft can be saved before the author picks workspace-specific values.
// Keep these strings stable. They are part of previously saved graphs.
export const NEEDS_SETUP_PREFIX = 'needs-setup-'
export const NEEDS_SETUP_TEAM = `${NEEDS_SETUP_PREFIX}team`
export const NEEDS_SETUP_POLICY = `${NEEDS_SETUP_PREFIX}sla-policy`
export const NEEDS_SETUP_TAG = `${NEEDS_SETUP_PREFIX}tag`
export const NEEDS_SETUP_ATTRIBUTE = `${NEEDS_SETUP_PREFIX}attribute`

export function missingActionChoice(action: {
  type: string
  teamId?: string
  policyId?: string
  tagId?: string
}) {
  if (action.type === 'assign_team' && action.teamId === NEEDS_SETUP_TEAM) return action.type
  if (action.type === 'apply_sla' && action.policyId === NEEDS_SETUP_POLICY) return action.type
  if (
    (action.type === 'add_tag' || action.type === 'remove_tag') &&
    action.tagId === NEEDS_SETUP_TAG
  )
    return action.type
}

const templateSelects = new Map([
  ['issue_type', 'Issue type'],
  [HANDOFF_REASON_ATTRIBUTE.key, HANDOFF_REASON_ATTRIBUTE.label],
  ['urgency', 'Urgency'],
  ['sentiment', 'Sentiment'],
])

export function blankTemplateSelect(condition: WorkflowCondition) {
  if (!condition || typeof condition !== 'object' || !('field' in condition)) return
  if (condition.op !== 'eq' || condition.value !== '' || typeof condition.field !== 'string') return
  if (!condition.field.startsWith(ATTRIBUTE_FIELD_PREFIX)) return
  const key = condition.field.slice(ATTRIBUTE_FIELD_PREFIX.length)
  const label = templateSelects.get(key)
  if (label) return { key, label }
}
