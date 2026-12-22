import type { ConversationAttributeItem } from '@/lib/client/queries/conversation-attributes'
import { HANDOFF_REASON_LABELS } from '@/lib/shared/conversation/types'

export type ConditionAttribute = Pick<
  ConversationAttributeItem,
  'key' | 'label' | 'fieldType' | 'options' | 'aiDetect'
> & { conditionOnly?: true }

// The first handoff creates this dropdown. Until then a rule can read the
// same options, but there is no field for an action or a reply to write to.
const firstHandoffReason: ConditionAttribute = {
  key: 'assistant_escalation_reason',
  label: 'Escalation reason',
  fieldType: 'select',
  options: Object.entries(HANDOFF_REASON_LABELS).map(([id, label]) => ({ id, label })),
  aiDetect: false,
  conditionOnly: true,
}

export function workflowAttributes(registry: ConversationAttributeItem[] | undefined) {
  const attributes = registry?.filter((field) => !field.archivedAt) ?? []
  // Keep the last successful registry during a failed refresh. Without
  // one we cannot rule out a custom or archived field with this key.
  const offerReason = registry && !registry.some((field) => field.key === firstHandoffReason.key)
  return {
    attributes,
    conditionAttributes: offerReason ? [...attributes, firstHandoffReason] : attributes,
  }
}
