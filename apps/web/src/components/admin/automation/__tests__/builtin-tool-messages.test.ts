import { describe, expect, it } from 'vitest'
import { ASSISTANT_TOOL_SPECS } from '@/lib/server/domains/assistant/assistant.toolspec'
import { BUILTIN_TOOL_MESSAGES } from '../builtin-tool-messages'

describe('the built-in actions worded in the page language', () => {
  it('words every write action the settings list', () => {
    const writes = Object.values(ASSISTANT_TOOL_SPECS)
      .filter((spec) => spec.risk === 'write')
      .map((spec) => spec.name)
      .sort()
    expect(Object.keys(BUILTIN_TOOL_MESSAGES).sort()).toEqual(writes)
  })

  it("keeps each action's English equal to the server's catalogue", () => {
    for (const [name, words] of Object.entries(BUILTIN_TOOL_MESSAGES)) {
      const spec = ASSISTANT_TOOL_SPECS[name]
      expect(words.label.defaultMessage, name).toBe(spec?.label)
      expect(words.description.defaultMessage, name).toBe(spec?.description)
    }
  })
})
