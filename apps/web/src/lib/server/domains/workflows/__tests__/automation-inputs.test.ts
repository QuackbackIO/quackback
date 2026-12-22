import { describe, expect, it } from 'vitest'
import { createMacroSchema, updateMacroSchema } from '@/lib/shared/schemas/macros'
import { createSchema as createSla, updateSchema as updateSla } from '../../sla/sla-input'
import { reorderSchema } from '../workflow-input'

describe('automation inputs', () => {
  it('rejects extra fields instead of acknowledging an incomplete change', () => {
    const macro = { name: 'Triage', body: 'Thanks' }
    const sla = { name: 'Inbox', firstResponseTargetSecs: 60 }
    for (const [schema, values] of [
      [createMacroSchema, macro],
      [updateMacroSchema, { ...macro, id: 'macro' }],
      [createSla, sla],
      [updateSla, { ...sla, id: 'policy' }],
      [reorderSchema, { ids: ['workflow'] }],
    ] as const) {
      expect(schema.safeParse(values).success).toBe(true)
      expect(schema.safeParse({ ...values, extra: false }).success).toBe(false)
    }
  })

  it('also validates the fields inside each macro action', () => {
    const macro = { name: 'Welcome', body: 'Hi' }
    for (const action of [
      { type: 'assign_agent', principalId: 'p' },
      { type: 'assign_team', teamId: 't' },
      { type: 'add_tag', tagId: 'label' },
      { type: 'close' },
      { type: 'set_priority', priority: 'high' },
      { type: 'snooze', preset: 'tomorrow' },
      { type: 'set_attribute', key: 'segment', value: 'new' },
    ]) {
      expect(createMacroSchema.safeParse({ ...macro, actions: [action] }).success).toBe(true)
      const actions = [{ ...action, extra: false }]
      expect(createMacroSchema.safeParse({ ...macro, actions }).success).toBe(false)
      expect(updateMacroSchema.safeParse({ id: 'macro', actions }).success).toBe(false)
    }
  })
})
