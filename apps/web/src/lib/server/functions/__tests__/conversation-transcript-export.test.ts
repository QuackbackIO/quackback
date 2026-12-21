/**
 * Tests for exportConversationTranscriptFn (Phase 7 Messenger parity: transcript
 * export). The fn is thin orchestration over the pure renderer, so these pin the
 * two things the wrapper owns: the agent-only gate (internal notes must never
 * leak to a non-team principal) and full oldest-first paging of the history.
 * The renderer itself is left real (covered by conversation-transcript.test.ts).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

// createServerFn → directly-callable fns (mirrors conversation-bulk.test.ts).
vi.mock('@tanstack/react-start', () => ({
  createServerOnlyFn: <T>(fn: T) => fn,
  createServerFn: () => {
    let handler: ((args: { data: unknown }) => Promise<unknown>) | null = null
    const fn = (args: { data: unknown }) => {
      if (!handler) throw new Error('handler not registered')
      return handler(args)
    }
    fn.validator = () => fn
    fn.handler = (h: (args: { data: unknown }) => Promise<unknown>) => {
      handler = h
      return fn
    }
    return fn
  },
}))

const hoisted = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  policyActorFromAuth: vi.fn(),
  assertConversationVisible: vi.fn(),
  listMessages: vi.fn(),
  log: {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
  },
}))

vi.mock('@/lib/server/logger', () => {
  const child = () => ({ ...hoisted.log, child })
  return { logger: { ...hoisted.log, child }, createLogger: () => ({ ...hoisted.log, child }) }
})
vi.mock('@/lib/server/functions/auth-helpers', () => ({
  requireAuth: hoisted.requireAuth,
  policyActorFromAuth: hoisted.policyActorFromAuth,
}))
vi.mock('@/lib/server/domains/conversation/conversation.service', () => ({}))
vi.mock('@/lib/server/domains/conversation/conversation-visibility', () => ({
  assertConversationVisible: hoisted.assertConversationVisible,
}))
vi.mock('@/lib/server/domains/conversation/conversation.query', () => ({
  listMessages: hoisted.listMessages,
}))

import { exportConversationTranscriptFn } from '../conversation'

type Msg = {
  id: string
  senderType: string
  content: string
  createdAt: string
  author: { displayName: string } | null
  isInternal: boolean
  isAssistant: boolean
  attachments: unknown[]
}
const message = (over: Partial<Msg>): Msg => ({
  id: 'message_one',
  senderType: 'visitor',
  content: 'hi',
  createdAt: '2026-07-04T09:15:30.000Z',
  author: { displayName: 'Alice' },
  isInternal: false,
  isAssistant: false,
  attachments: [],
  ...over,
})
const page = (messages: Msg[], over: { hasMore?: boolean; nextCursor?: string | null } = {}) => ({
  messages,
  hasMore: false,
  nextCursor: null,
  postSuggestions: new Map(),
  ...over,
})

const conversation = {
  id: 'conversation_1',
  subject: 'Billing',
  status: 'closed',
  channel: 'messenger',
  createdAt: new Date('2026-07-04T09:15:30.000Z'),
}

beforeEach(() => {
  vi.clearAllMocks()
  hoisted.requireAuth.mockResolvedValue({ principal: { id: 'principal_agent', role: 'admin' } })
  hoisted.policyActorFromAuth.mockResolvedValue({ principalId: 'principal_agent', role: 'admin' })
  hoisted.assertConversationVisible.mockResolvedValue(conversation)
  hoisted.listMessages.mockResolvedValue(page([message({})]))
})

describe('exportConversationTranscriptFn', () => {
  it('renders the transcript with conversation metadata and a download filename', async () => {
    const res = (await exportConversationTranscriptFn({
      data: { conversationId: 'conversation_1' },
    })) as { filename: string; mimeType: string; content: string }

    expect(res.filename).toBe('conversation-conversation_1.md')
    expect(res.mimeType).toBe('text/markdown')
    expect(res.content).toContain('# Conversation conversation_1')
    expect(res.content).toContain('- Subject: Billing')
    expect(res.content).toContain('Alice (visitor): hi')
    // Agent scope always pages with internal notes included.
    expect(hoisted.listMessages).toHaveBeenCalledWith(
      'conversation_1',
      expect.objectContaining({ includeInternal: true })
    )
  })

  it('refuses a non-team principal so internal notes cannot leak', async () => {
    hoisted.requireAuth.mockResolvedValue({ principal: { id: 'principal_visitor', role: 'user' } })
    await expect(
      exportConversationTranscriptFn({ data: { conversationId: 'conversation_1' } })
    ).rejects.toThrow(/team members/i)
    // Bailed before touching the message history.
    expect(hoisted.listMessages).not.toHaveBeenCalled()
  })

  it('rejects an empty first page that claims an older page exists', async () => {
    hoisted.listMessages.mockResolvedValueOnce(page([], { hasMore: true }))
    await expect(
      exportConversationTranscriptFn({ data: { conversationId: 'conversation_1' } })
    ).rejects.toMatchObject({ code: 'INVALID_CURSOR' })
    expect(hoisted.listMessages).toHaveBeenCalledOnce()
  })

  it('refuses an apparently complete transcript when the server restarts pagination', async () => {
    const row = message({ content: 'duplicate' })
    hoisted.listMessages
      .mockResolvedValueOnce(page([row], { hasMore: true, nextCursor: row.id }))
      .mockResolvedValueOnce(page([row]))
    await expect(
      exportConversationTranscriptFn({ data: { conversationId: 'conversation_1' } })
    ).rejects.toMatchObject({ code: 'INVALID_CURSOR' })
  })

  it('stops as soon as the serialized pages exceed 32 MiB across reads', async () => {
    // Each page is just over 16 MiB in UTF-8. The two pages fit if counted as characters.
    const content = 'é'.repeat(8 * 1024 * 1024)
    hoisted.listMessages
      .mockResolvedValueOnce(page([message({ id: 'first', content })], { hasMore: true }))
      .mockResolvedValueOnce(page([message({ id: 'second', content })], { hasMore: true }))
    await expect(
      exportConversationTranscriptFn({ data: { conversationId: 'conversation_1' } })
    ).rejects.toMatchObject({ code: 'TRANSCRIPT_TOO_LARGE' })
    expect(hoisted.listMessages).toHaveBeenCalledTimes(2)
  })
  it('refuses the rendered file above 12 MiB even when the page fits', async () => {
    hoisted.listMessages.mockResolvedValueOnce(
      page([message({ content: 'é'.repeat(6 * 1024 * 1024) })])
    )
    await expect(
      exportConversationTranscriptFn({ data: { conversationId: 'conversation_1' } })
    ).rejects.toMatchObject({ code: 'TRANSCRIPT_TOO_LARGE' })
    expect(hoisted.listMessages).toHaveBeenCalledTimes(1)
  })
  it('pages the full history oldest-first across multiple pages', async () => {
    hoisted.listMessages
      .mockResolvedValueOnce(
        page(
          [
            message({
              id: 'cursor_older',
              content: 'middle message',
              createdAt: '2026-07-04T10:00:00.000Z',
            }),
            message({
              id: 'cursor_latest',
              content: 'newer',
              createdAt: '2026-07-04T10:15:00.000Z',
            }),
          ],
          {
            hasMore: true,
            nextCursor: null,
          }
        )
      )
      .mockResolvedValueOnce(
        page([message({ content: 'older', createdAt: '2026-07-04T09:00:00.000Z' })])
      )

    const res = (await exportConversationTranscriptFn({
      data: { conversationId: 'conversation_1' },
    })) as { content: string }

    expect(hoisted.listMessages).toHaveBeenCalledTimes(2)
    // The second page walks back from the first page's oldest cursor.
    expect(hoisted.listMessages).toHaveBeenNthCalledWith(
      2,
      'conversation_1',
      expect.objectContaining({ before: 'cursor_older', strictCursor: true })
    )
    // Older block assembled before the newer block.
    expect(res.content).toMatch(/older[\s\S]*middle message[\s\S]*newer/)
  })
})
