import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { TicketId, PrincipalId } from '@quackback/ids'

const mockTicketFindFirst = vi.fn()
const mockInsertValues = vi.fn()
const mockOnConflictDoUpdate = vi.fn().mockResolvedValue(undefined)

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: {
    query: {
      tickets: {
        findFirst: (...args: unknown[]) => mockTicketFindFirst(...args),
      },
    },
    insert: vi.fn(() => ({
      values: (...args: unknown[]) => {
        mockInsertValues(...args)
        return { onConflictDoUpdate: (...a: unknown[]) => mockOnConflictDoUpdate(...a) }
      },
    })),
  },
}))

const mockConfig = vi.hoisted(() => ({
  openaiApiKey: 'test-key' as string | undefined,
  openaiBaseUrl: 'http://localhost:9999/v1' as string | undefined,
}))
vi.mock('@/lib/server/config', () => ({ config: mockConfig }))

const mockChat = vi.fn()
vi.mock('@tanstack/ai', () => ({
  chat: (...args: unknown[]) => mockChat(...args),
}))
vi.mock('@tanstack/ai-openai/compatible', () => ({
  openaiCompatibleText: (...args: unknown[]) => ({ kind: 'text', args }),
}))

vi.mock('@/lib/server/domains/ai/config', () => ({
  isAiClientConfigured: (apiKey?: string, baseUrl?: string) => Boolean(apiKey) && Boolean(baseUrl),
  structuredOutputProviderOptions: () => ({}),
}))

vi.mock('@/lib/server/domains/ai/usage-middleware', () => ({
  createUsageLoggingMiddleware: () => ({ name: 'ai-usage-logging' }),
}))

const mockGetChatModel = vi.fn(() => 'test-model' as string | null)
vi.mock('@/lib/server/domains/ai/models', () => ({
  getChatModel: () => mockGetChatModel(),
  getEmbeddingModel: () => 'test-embedding-model',
}))

const mockEnforceAiTokenBudget = vi.fn().mockResolvedValue(undefined)
vi.mock('@/lib/server/domains/settings/tier-enforce', () => ({
  enforceAiTokenBudget: (...args: unknown[]) => mockEnforceAiTokenBudget(...args),
}))

const mockGenerateEmbedding = vi.fn()
vi.mock('@/lib/server/domains/embeddings/embedding.service', () => ({
  generateEmbedding: (...args: unknown[]) => mockGenerateEmbedding(...args),
}))

const mockListTicketMessages = vi.fn()
vi.mock('@/lib/server/domains/tickets/ticket-message.service', () => ({
  listTicketMessages: (...args: unknown[]) => mockListTicketMessages(...args),
}))

const mockBuildTicketTranscript = vi.fn()
vi.mock('../transcript', () => ({
  buildTicketTranscript: (...args: unknown[]) => mockBuildTicketTranscript(...args),
  GROUNDING_CHAR_BUDGET: 10000,
}))

const mockLogError = vi.fn()
const mockLogWarn = vi.fn()
vi.mock('@/lib/server/logger', () => ({
  logger: {
    child: () => ({
      error: (...args: unknown[]) => mockLogError(...args),
      warn: (...args: unknown[]) => mockLogWarn(...args),
      info: vi.fn(),
      debug: vi.fn(),
    }),
  },
}))

// The binding to the triggering close runs against the real database in
// close-summary.test.ts; here it always holds, and the write goes to this
// suite's db double.
vi.mock('../close-summary', () => ({
  isCurrentClose: async () => true,
  upToClose: <T>(messages: T[]) => messages,
  writeForCurrentClose: async (
    _entity: unknown,
    _id: unknown,
    _close: unknown,
    _signal: unknown,
    write: (tx: unknown) => Promise<void>
  ) => {
    await write((await import('@/lib/server/db')).db)
    return true
  },
}))

import { summarizeTicketOnClose } from '../ticket-summary.service'

const CLOSE = { eventId: 'event_close_1', at: new Date('2026-01-01T01:00:00Z') }

const TICKET_ID = 'ticket_1' as TicketId
const REQUESTER_ID = 'principal_requester_1' as PrincipalId

beforeEach(() => {
  vi.clearAllMocks()
  mockConfig.openaiApiKey = 'test-key'
  mockConfig.openaiBaseUrl = 'http://localhost:9999/v1'
  mockGetChatModel.mockReturnValue('test-model')
  mockTicketFindFirst.mockResolvedValue({ requesterPrincipalId: REQUESTER_ID })
  mockListTicketMessages.mockResolvedValue({ messages: [{ id: 'm1' }] })
  mockBuildTicketTranscript.mockReturnValue('Customer: SSO broke\nAgent: fixed it')
  mockGenerateEmbedding.mockResolvedValue(null)
})

describe('summarizeTicketOnClose', () => {
  it('no-ops without touching the model when AI is unconfigured', async () => {
    mockConfig.openaiApiKey = undefined
    await summarizeTicketOnClose(TICKET_ID, CLOSE)
    expect(mockChat).not.toHaveBeenCalled()
    expect(mockInsertValues).not.toHaveBeenCalled()
  })

  it('excludes internal notes when loading the ticket thread', async () => {
    mockChat.mockResolvedValue({ summary: 'resolved' })
    await summarizeTicketOnClose(TICKET_ID, CLOSE)
    expect(mockListTicketMessages).toHaveBeenCalledWith(TICKET_ID, { includeInternal: false })
  })

  it('no-ops when nothing customer-visible happened (empty transcript)', async () => {
    mockBuildTicketTranscript.mockReturnValue('')
    await summarizeTicketOnClose(TICKET_ID, CLOSE)
    expect(mockChat).not.toHaveBeenCalled()
    expect(mockInsertValues).not.toHaveBeenCalled()
  })

  it('upserts a summary row keyed on ticketId with the denormalized requester', async () => {
    mockChat.mockResolvedValue({
      summary: 'SSO redirect_uri mismatch; fixed by re-adding the callback URL.',
    })
    await summarizeTicketOnClose(TICKET_ID, CLOSE)

    expect(mockInsertValues).toHaveBeenCalledTimes(1)
    const values = mockInsertValues.mock.calls[0][0]
    expect(values).toMatchObject({
      ticketId: TICKET_ID,
      requesterPrincipalId: REQUESTER_ID,
      summary: 'SSO redirect_uri mismatch; fixed by re-adding the callback URL.',
    })
    // No embedding available in this run: the embedding columns stay absent.
    expect(values).not.toHaveProperty('embedding')
    expect(mockOnConflictDoUpdate).toHaveBeenCalledTimes(1)
  })

  it('persists the embedding columns when an embedding is generated', async () => {
    mockGenerateEmbedding.mockResolvedValue([0.1, 0.2, 0.3])
    mockChat.mockResolvedValue({ summary: 'resolved' })
    await summarizeTicketOnClose(TICKET_ID, CLOSE)

    const values = mockInsertValues.mock.calls[0][0]
    expect(values).toHaveProperty('embedding')
    expect(values.embeddingModel).toBe('test-embedding-model')
    expect(values.embeddingUpdatedAt).toBeInstanceOf(Date)
  })

  it(
    'an aborted signal cancels the in-flight provider call and writes nothing',
    { timeout: 2_000 },
    async () => {
      // The provider honours the controller it is given, as fetch does.
      let callStarted!: () => void
      const started = new Promise<void>((resolve) => (callStarted = resolve))
      mockChat.mockImplementation(({ abortController }: { abortController?: AbortController }) => {
        callStarted()
        return new Promise((_, reject) => {
          const signal = abortController?.signal
          if (signal?.aborted) reject(signal.reason)
          signal?.addEventListener('abort', () => reject(signal.reason))
        })
      })
      const deadline = new AbortController()

      const run = summarizeTicketOnClose(TICKET_ID, CLOSE, { signal: deadline.signal })
      await started
      deadline.abort(new Error('event reactions passed their deadline'))

      await expect(run).resolves.toBeUndefined()
      expect(mockInsertValues).not.toHaveBeenCalled()
    }
  )

  it('swallows a malformed model response (never throws, writes nothing)', async () => {
    // With outputSchema, chat() validates and rejects on a non-conforming
    // response; the outer best-effort catch logs and swallows it.
    mockChat.mockRejectedValue(new Error('response did not match schema'))
    await expect(summarizeTicketOnClose(TICKET_ID, CLOSE)).resolves.toBeUndefined()
    expect(mockInsertValues).not.toHaveBeenCalled()
    expect(mockLogError).toHaveBeenCalled()
    expect(mockLogError.mock.calls[0][0]).not.toHaveProperty('err')
  })

  it('swallows a missing ticket (never throws, writes nothing)', async () => {
    mockTicketFindFirst.mockResolvedValue(undefined)
    await expect(summarizeTicketOnClose(TICKET_ID, CLOSE)).resolves.toBeUndefined()
    expect(mockInsertValues).not.toHaveBeenCalled()
  })
})
