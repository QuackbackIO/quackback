/**
 * P2-D.1: sendAgentMessage attaches translatedFrom to the DTO returned to the
 * sending agent, and to a NEW inbox-only message_updated broadcast for every
 * other open agent thread — without ever widening the shared
 * publishConversationEvent payload the visitor's own widget also receives on
 * the same conversation channel.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrincipalId, ConversationId } from '@quackback/ids'
import type { Actor } from '@/lib/server/policy/types'

const insertedMessages: Record<string, unknown>[] = []
const publishConversationEvent = vi.fn()
const publishConversationMessage = vi.fn()
const publishAgentConversationEvent = vi.fn()
const publishConversationUpdate = vi.fn()

const emit = vi.hoisted(() => ({
  emitConversationCreated: vi.fn(),
  emitMessageCreated: vi.fn(),
  emitMessageNoteCreated: vi.fn(),
  emitMessageDeleted: vi.fn(),
  emitConversationStatusChanged: vi.fn(),
  emitConversationAssigned: vi.fn(),
  emitConversationPriorityChanged: vi.fn(),
  emitConversationCsatSubmitted: vi.fn(),
  emitConversationCsatCommentAdded: vi.fn(),
}))
vi.mock('../conversation.webhooks', () => emit)
vi.mock('../../tickets/ticket-reply', () => ({
  pairedTicketForReply: vi.fn(async () => undefined),
}))

vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishConversationEvent: (...args: unknown[]) => publishConversationEvent(...args),
  publishConversationMessage: (...args: unknown[]) => publishConversationMessage(...args),
  publishAgentConversationEvent: (...args: unknown[]) => publishAgentConversationEvent(...args),
  publishConversationUpdate: (...args: unknown[]) => publishConversationUpdate(...args),
}))

// sendAgentMessage fires a (fire-and-forget) reply notification — stub it so
// no real notify pipeline runs.
vi.mock('../conversation.notify', () => ({
  notifyVisitorMessage: vi.fn(),
  notifyAgentReply: vi.fn(),
}))

vi.mock('@/lib/server/config', () => ({
  config: { s3PublicUrl: undefined, baseUrl: 'http://localhost:3000' },
  getBaseUrl: () => 'http://localhost:3000',
}))

// Reply authors are preloaded before the write. These translation tests stub
// both DTOs below and never need a real principal or user table.
vi.mock('../../principals/principal-display', () => ({
  loadReplyProfiles: vi.fn(async () => ({
    audiences: new Map(),
    authors: new Map(),
    removedTeammates: new Set(),
  })),
}))

vi.mock('../conversation.query', () => ({
  conversationToDTO: vi.fn(async (c: { id: string; status: string }) => ({
    id: c.id,
    status: c.status,
  })),
  toMessageDTO: vi.fn((m: Record<string, unknown>, author: unknown) => ({
    id: m.id,
    conversationId: m.conversationId,
    senderType: m.senderType,
    content: m.content,
    contentJson: m.contentJson ?? null,
    author,
  })),
  resolveAuthor: vi.fn(async (a: { principalId: string }) => ({
    principalId: a.principalId,
    displayName: null,
    avatarUrl: null,
  })),
  resolveAuthorAudiences: vi.fn(async (a: { principalId: string; displayName?: string | null }) => {
    const author = {
      principalId: a.principalId,
      displayName: a.displayName ?? null,
      avatarUrl: null,
    }
    return {
      publicAuthor: author,
      supportAuthor: { ...author, displayName: 'Private agent' },
      customerAuthor: { ...author, displayName: 'Support team' },
      shownAsTeam: false,
    }
  }),
}))

// An agent reply starts the launch plan's try-out bookkeeping in the
// background; left real, its import reaches the database after the file ends.
vi.mock('@/lib/server/domains/onboarding/try-it', () => ({
  markTriedForTestConversation: vi.fn(async () => {}),
}))

vi.mock('@/lib/server/db', () => {
  const conversationRow = {
    id: 'conversation_1' as unknown as ConversationId,
    visitorPrincipalId: 'principal_visitor',
    assignedAgentPrincipalId: null,
    status: 'open',
    subject: null,
    lastMessagePreview: null,
    lastMessageAt: new Date(),
    visitorLastReadAt: null,
    agentLastReadAt: null,
    createdAt: new Date(),
    updatedAt: null,
  }

  function chain(label: string) {
    const c: Record<string, unknown> = {}
    c.values = vi.fn((row: Record<string, unknown>) => {
      if (label === 'conversation_messages') insertedMessages.push(row)
      return c
    })
    c.set = vi.fn(() => c)
    c.from = vi.fn(() => c)
    c.where = vi.fn(() => c)
    c.limit = vi.fn(async () => [conversationRow])
    c.for = c.limit
    c.orderBy = vi.fn(() => c)
    c.returning = vi.fn(async () => {
      if (label === 'conversation_messages') {
        const last = insertedMessages.at(-1) ?? {}
        return [{ ...last, id: 'conversation_msg_new', createdAt: new Date() }]
      }
      if (label === 'conversations') return [{ ...conversationRow }]
      return []
    })
    return c
  }

  const tx = {
    select: () => chain('select'),
    insert: (table: { __name?: string }) => chain(table?.__name ?? 'unknown'),
    update: (table: { __name?: string }) => chain(table?.__name ?? 'unknown'),
  }

  return {
    db: {
      transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
      select: vi.fn(() => chain('select')),
      insert: vi.fn((table: { __name?: string }) => chain(table?.__name ?? 'unknown')),
      update: vi.fn((table: { __name?: string }) => chain(table?.__name ?? 'unknown')),
    },
    eq: vi.fn(),
    and: vi.fn(),
    or: vi.fn(),
    sql: vi.fn(),
    conversations: { __name: 'conversations', id: 'id' },
    conversationMessages: { __name: 'conversation_messages', id: 'id' },
  }
})

import { conversationToDTO } from '../conversation.query'
import { appendAssistantReply, sendAgentMessage } from '../conversation.service'

const conversationId = 'conversation_1' as ConversationId
const agentPrincipalId = 'principal_agent' as PrincipalId
const agent = { principalId: agentPrincipalId, displayName: 'Jane', avatarUrl: null }
const agentActor: Actor = {
  principalId: agentPrincipalId,
  role: 'admin',
  principalType: 'user',
  segmentIds: new Set(),
}

const translatedFrom = { originalContent: 'Hi there', sourceLocale: 'en', targetLocale: 'fr' }

beforeEach(() => {
  insertedMessages.length = 0
  vi.clearAllMocks()
})

describe('sendAgentMessage — translatedFrom propagation (P2-D.1)', () => {
  it('attaches translatedFrom to the DTO returned to the sending agent', async () => {
    const result = await sendAgentMessage(
      conversationId,
      'Bonjour',
      agent,
      agentActor,
      undefined,
      null,
      { translatedFrom }
    )
    expect(result.message.translatedFrom).toEqual(translatedFrom)
  })

  it('never widens the shared (visitor-reachable) message event with translatedFrom', async () => {
    await sendAgentMessage(conversationId, 'Bonjour', agent, agentActor, undefined, null, {
      translatedFrom,
    })

    expect(publishConversationMessage).toHaveBeenCalledTimes(1)
    const [, shared] = publishConversationMessage.mock.calls[0] as [
      unknown,
      { visitor: Record<string, unknown>; agent: Record<string, unknown> },
    ]
    expect(shared.visitor.translatedFrom).toBeUndefined()
    expect(shared.agent.translatedFrom).toBeUndefined()
  })

  it('broadcasts translatedFrom on an inbox-only message_updated event', async () => {
    await sendAgentMessage(conversationId, 'Bonjour', agent, agentActor, undefined, null, {
      translatedFrom,
    })

    expect(publishAgentConversationEvent).toHaveBeenCalledTimes(1)
    const [inboxEvent] = publishAgentConversationEvent.mock.calls[0] as [
      { kind: string; message: Record<string, unknown> },
    ]
    expect(inboxEvent.kind).toBe('message_updated')
    expect(inboxEvent.message.translatedFrom).toEqual(translatedFrom)
  })

  it('does not fire the extra broadcast, and returns translatedFrom null, when the reply was not translated', async () => {
    const result = await sendAgentMessage(conversationId, 'Hi', agent, agentActor)
    expect(result.message.translatedFrom).toBeNull()
    expect(publishAgentConversationEvent).not.toHaveBeenCalled()
  })
})

describe('sendAgentMessage: the inbox list signal', () => {
  // A reply writes the message and the conversation row together, and sends
  // the row as its own event; the inbox list refreshes on that one, so the
  // message event says it need not.
  it('marks the message event as sent alongside the conversation update', async () => {
    await sendAgentMessage(conversationId, 'Hi', agent, agentActor)

    expect(publishConversationUpdate).toHaveBeenCalledTimes(1)
    expect(publishConversationMessage).toHaveBeenCalledTimes(1)
    expect(publishConversationMessage.mock.calls[0]![2]).toEqual({ conversationUpdated: true })
  })
})

describe('appendAssistantReply: a translated workflow message reaches an open inbox thread', () => {
  const bot = { principalId: 'principal_bot' as PrincipalId, displayName: 'Bot', avatarUrl: null }

  it.each(['healthy', 'details unavailable', 'update unavailable'])(
    'keeps translatedFrom on the inbox-only event (%s)',
    async (state) => {
      const failure = new Error('Conversation display failed')
      if (state === 'details unavailable')
        vi.mocked(conversationToDTO).mockRejectedValueOnce(failure)
      if (state === 'update unavailable') publishConversationUpdate.mockRejectedValueOnce(failure)
      await appendAssistantReply(conversationId, 'Bonjour', bot, {
        waiting: false,
        metadata: {
          block: { v: 1, kind: 'message', nodeId: 'welcome', runId: 'run_1', waiting: false },
          translatedFrom,
        },
      })
      expect(emit.emitMessageCreated).toHaveBeenCalledTimes(1)
      expect(emit.emitMessageCreated).toHaveBeenCalledWith(
        expect.anything(),
        bot,
        expect.objectContaining({ content: 'Bonjour' }),
        expect.objectContaining({ id: conversationId }),
        false,
        expect.any(Function)
      )

      expect(publishConversationMessage).toHaveBeenCalledTimes(1)
      const [, shared, flags] = publishConversationMessage.mock.calls[0] as [
        unknown,
        { visitor: Record<string, unknown>; agent: Record<string, unknown> },
        { conversationUpdated?: boolean } | undefined,
      ]
      expect(shared.visitor.author).toMatchObject({ displayName: 'Support team' })
      expect(shared.agent.author).toMatchObject({ displayName: 'Private agent' })
      expect(shared.visitor.translatedFrom).toBeUndefined()
      expect(shared.agent.translatedFrom).toBeUndefined()
      expect(!!flags?.conversationUpdated).toBe(state === 'healthy')

      expect(publishAgentConversationEvent).toHaveBeenCalledTimes(1)
      const [inboxEvent] = publishAgentConversationEvent.mock.calls[0] as [
        { kind: string; message: Record<string, unknown> },
      ]
      expect(inboxEvent.kind).toBe('message_updated')
      expect(inboxEvent.message.id).toBe('conversation_msg_new')
      expect(inboxEvent.message.translatedFrom).toEqual(translatedFrom)
    }
  )

  it('still surfaces a failed conversation lookup for an ordinary AI reply', async () => {
    const failure = new Error('Conversation display failed')
    vi.mocked(conversationToDTO).mockRejectedValueOnce(failure)
    await expect(appendAssistantReply(conversationId, 'Hi', bot, { waiting: false })).rejects.toBe(
      failure
    )
    expect(publishConversationMessage).not.toHaveBeenCalled()
    expect(emit.emitMessageCreated).toHaveBeenCalledTimes(1)
  })

  it('does not advance or broadcast a workflow reply when its event fails', async () => {
    const checkpoint = vi.fn()
    const failure = new Error('Could not save message event')
    emit.emitMessageCreated.mockRejectedValueOnce(failure)
    await expect(
      appendAssistantReply(conversationId, 'Bonjour', bot, {
        waiting: false,
        metadata: {
          block: { v: 1, kind: 'message', nodeId: 'welcome', runId: 'run_1', waiting: false },
          translatedFrom,
        },
        onInserted: checkpoint,
      })
    ).rejects.toBe(failure)

    expect(checkpoint).not.toHaveBeenCalled()
    expect(publishConversationMessage).not.toHaveBeenCalled()
    expect(publishConversationUpdate).not.toHaveBeenCalled()
    expect(publishAgentConversationEvent).not.toHaveBeenCalled()
  })

  it('sends no extra event for a message that was not translated', async () => {
    await appendAssistantReply(conversationId, 'Hi', bot, { waiting: false })
    expect(emit.emitMessageCreated).toHaveBeenCalledTimes(1)
    expect(emit.emitMessageCreated).toHaveBeenCalledWith(
      expect.anything(),
      bot,
      expect.objectContaining({ content: 'Hi' }),
      expect.objectContaining({ id: conversationId }),
      false,
      expect.any(Function)
    )
    expect(publishAgentConversationEvent).not.toHaveBeenCalled()
  })
})
