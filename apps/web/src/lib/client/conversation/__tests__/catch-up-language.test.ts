import { describe, expect, it } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import type { ConversationId } from '@quackback/ids'
import { conversationKeys } from '@/lib/client/queries/conversation-keys'
import { catchUpLanguage } from '../catch-up-language'

const id = 'conversation_1' as ConversationId

function refetches(detectedCustomerLanguage: string | null): boolean {
  const client = new QueryClient()
  const queryKey = conversationKeys.agentThread(id)
  client.setQueryData(queryKey, {
    conversation: { translation: { detectedCustomerLanguage } },
    messages: [],
  })
  catchUpLanguage(client, id)
  return client.getQueryState(queryKey)!.isInvalidated
}

describe('a thread whose language may have been detected before the stream opened', () => {
  it('is read again when it was loaded without one', () => {
    expect(refetches(null)).toBe(true)
  })

  it.each(['fr', 'und'])('is left alone once it has one (%s)', (language) => {
    expect(refetches(language)).toBe(false)
  })
})
