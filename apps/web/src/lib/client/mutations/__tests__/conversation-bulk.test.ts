import { expect, it, vi } from 'vitest'

vi.mock('@/lib/server/functions/conversation', () => ({ bulkUpdateConversationsFn: vi.fn() }))

import { unsentReplies } from '../conversation-bulk'

it('offers a macro again only where its reply was not sent', () => {
  expect(
    unsentReplies({
      succeeded: ['conversation_a'],
      failed: [
        { id: 'conversation_b', reason: 'Reply sent', replySent: true },
        { id: 'conversation_c', reason: 'Conversation is closed' },
      ],
    })
  ).toEqual(['conversation_c'])
})
