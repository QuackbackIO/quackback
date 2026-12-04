import { describe, expect, it } from 'vitest'
import en from '@/locales/en.json'
import { BLOCK_PERSON_DESCRIPTION } from '../block-person-copy'

describe('the Block confirmation copy', () => {
  it("reads the same in the inbox's catalogue entry as on the people pages", () => {
    expect(en['admin.inbox.agentConversationThread.blockDescription']).toBe(
      BLOCK_PERSON_DESCRIPTION
    )
  })
})
