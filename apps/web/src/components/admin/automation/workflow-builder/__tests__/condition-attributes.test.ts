import { createId } from '@quackback/ids'
import { describe, expect, it } from 'vitest'
import type { ConversationAttributeItem } from '@/lib/client/queries/conversation-attributes'
import { HANDOFF_REASON_LABELS } from '@/lib/shared/conversation/types'
import { englishIntl } from '@/test/english-intl'
import { EMPTY_BLOCK_BODY, collectReplySummary, toAttributeFieldDefs } from '../../workflow-graph'
import { workflowAttributes } from '../condition-attributes'

const key = 'assistant_escalation_reason'
const field: ConversationAttributeItem = {
  id: createId('conversation_attribute'),
  key,
  fieldType: 'select',
  label: 'Reason for transfer',
  options: [{ id: 'system_error', label: 'Service down' }],
  description: null,
  sourceHint: 'ai',
  requiredToClose: false,
  aiDetect: false,
  detectOnClose: false,
  archivedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
}

describe('workflow handoff conditions', () => {
  it('offers the same IDs, labels and order as the first handoff, for conditions only', () => {
    const { attributes, conditionAttributes } = workflowAttributes([], true)
    expect(attributes).toEqual([])
    expect(conditionAttributes).toHaveLength(1)
    expect(conditionAttributes[0]).toMatchObject({
      key,
      label: 'Escalation reason',
      fieldType: 'select',
      aiDetect: false,
      options: Object.entries(HANDOFF_REASON_LABELS).map(([id, label]) => ({ id, label })),
    })
    const labels = toAttributeFieldDefs(conditionAttributes)
    expect(labels.get(key)?.label).toBe('Escalation reason')
    const step = {
      id: 'capture',
      kind: 'collect_reply' as const,
      attributeKey: key,
      body: EMPTY_BLOCK_BODY,
    }
    expect(collectReplySummary(englishIntl, step, labels)).toBe('Save reply to ' + key)
    expect(collectReplySummary(englishIntl, step, toAttributeFieldDefs([field]))).toBe(
      'Save reply to Reason for transfer'
    )
  })

  it('waits for a successful registry read', () => {
    expect(workflowAttributes(undefined, false).conditionAttributes).toEqual([])
    expect(workflowAttributes([], false).conditionAttributes).toEqual([])
  })

  it('keeps archived keys hidden while preserving unrelated fields', () => {
    const active = { ...field, key: 'department', label: 'Department' }
    const registry = [{ ...field, archivedAt: new Date() }, active]
    expect(workflowAttributes(registry, true)).toEqual({
      attributes: [active],
      conditionAttributes: [active],
    })
  })

  it('keeps custom labels, option IDs and field types', () => {
    for (const item of [field, { ...field, fieldType: 'text' as const, options: null }]) {
      expect(workflowAttributes([item], true)).toEqual({
        attributes: [item],
        conditionAttributes: [item],
      })
    }
  })
})
