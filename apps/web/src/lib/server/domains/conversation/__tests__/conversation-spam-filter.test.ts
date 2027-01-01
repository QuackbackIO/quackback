/**
 * Inbound spam classification (conversation.spam-filter): a conservative
 * one-shot verdict over a new conversation's first message. Gates covered:
 * trusted-sender bypass (no model call at all); AI client or model
 * unconfigured -> not spam; token-budget exhaustion -> not spam; model
 * failure / malformed output -> not spam (the filter only ever ADDS a spam
 * filing, so every failure degrades to the triage queue). Pure unit test —
 * the post-autotag mocking idiom.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TierLimitError } from '@/lib/server/errors/tier-limit-error'
import { lines } from '../../ai/__tests__/capture-logs'

vi.mock('@/lib/server/logger', () => import('../../ai/__tests__/capture-logs'))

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

const mockGetChatModel = vi.fn((_feature?: string): string | null => 'test-classify-model')
vi.mock('@/lib/server/domains/ai/models', () => ({
  getChatModel: (feature: string) => mockGetChatModel(feature),
}))

const mockEnforceAiTokenBudget = vi.fn()
vi.mock('@/lib/server/domains/settings/tier-enforce', () => ({
  enforceAiTokenBudget: (...args: unknown[]) => mockEnforceAiTokenBudget(...args),
}))

const mockGetSpamFilterConfig = vi.fn(
  (): Promise<{ trustedSenders: string[]; aiClassifier: boolean }> =>
    Promise.resolve({ trustedSenders: [], aiClassifier: true })
)
vi.mock('@/lib/server/domains/settings/settings.spam', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.spam')>()),
  getSpamFilterConfig: () => mockGetSpamFilterConfig(),
}))

// The filing paths consult the test-data markers and file through the
// conversation service. Both are stood in for here; the fixed rules themselves
// run for real, driven by the hints each case passes.
const mockIsTestConversation = vi.fn((_id: string): Promise<object | null> => Promise.resolve(null))
const mockIsTestCustomer = vi.fn((_id: string): Promise<boolean> => Promise.resolve(false))
vi.mock('@/lib/server/test-data', () => ({
  isTestConversation: (id: string) => mockIsTestConversation(id),
  isTestCustomer: (id: string) => mockIsTestCustomer(id),
}))

const mockAutoFile = vi.fn((..._args: unknown[]): Promise<boolean> => Promise.resolve(true))
vi.mock('../conversation.service', () => ({
  autoFileConversationAsSpam: (...args: unknown[]) => mockAutoFile(...args),
}))

import type { ConversationId } from '@quackback/ids'
import {
  classifyInboundAsSpam,
  fixedSpamSignalFor,
  maybeAutoFileSpam,
} from '../conversation.spam-filter'

const input = {
  senderEmail: 'sender@example.com',
  trustedSenderEmail: 'sender@example.com',
  subject: 'Question about my order',
  content: 'Where is my invoice for last month?',
}

beforeEach(() => {
  vi.clearAllMocks()
  mockConfig.openaiApiKey = 'test-key'
  mockConfig.openaiBaseUrl = 'http://localhost:9999/v1'
  mockGetChatModel.mockReturnValue('test-classify-model')
  mockGetSpamFilterConfig.mockResolvedValue({ trustedSenders: [], aiClassifier: true })
  mockEnforceAiTokenBudget.mockResolvedValue(undefined)
  mockChat.mockResolvedValue({ spam: false })
  mockIsTestConversation.mockResolvedValue(null)
  mockIsTestCustomer.mockResolvedValue(false)
  mockAutoFile.mockResolvedValue(true)
})

describe('classifyInboundAsSpam', () => {
  it('returns true when the classifier verdict is spam', async () => {
    mockChat.mockResolvedValue({ spam: true })
    await expect(classifyInboundAsSpam(input)).resolves.toBe(true)
    expect(mockChat).toHaveBeenCalledTimes(1)
  })

  it('returns false for a legitimate message', async () => {
    mockChat.mockResolvedValue({ spam: false })
    await expect(classifyInboundAsSpam(input)).resolves.toBe(false)
  })

  it('bypasses classification entirely for a trusted sender', async () => {
    mockGetSpamFilterConfig.mockResolvedValue({
      trustedSenders: ['example.com'],
      aiClassifier: true,
    })
    mockChat.mockResolvedValue({ spam: true })
    await expect(classifyInboundAsSpam(input)).resolves.toBe(false)
    expect(mockChat).not.toHaveBeenCalled()
  })

  // A widget visitor can type any address before a chat. Only an address the
  // sender has proven they own may earn the trust list's bypass.
  it('still classifies a sender whose address on a trusted domain is unverified', async () => {
    mockGetSpamFilterConfig.mockResolvedValue({
      trustedSenders: ['example.com'],
      aiClassifier: true,
    })
    mockChat.mockResolvedValue({ spam: true })
    await expect(classifyInboundAsSpam({ ...input, trustedSenderEmail: null })).resolves.toBe(true)
    expect(mockChat).toHaveBeenCalledTimes(1)
  })

  it('never calls the model while the workspace has the AI classifier off', async () => {
    mockGetSpamFilterConfig.mockResolvedValue({ trustedSenders: [], aiClassifier: false })
    mockChat.mockResolvedValue({ spam: true })
    await expect(classifyInboundAsSpam(input)).resolves.toBe(false)
    expect(mockChat).not.toHaveBeenCalled()
    expect(mockEnforceAiTokenBudget).not.toHaveBeenCalled()
  })

  it('does not call the model when the spam settings cannot be read', async () => {
    mockGetSpamFilterConfig.mockRejectedValue(new Error('db down'))
    mockChat.mockResolvedValue({ spam: true })
    await expect(classifyInboundAsSpam(input)).resolves.toBe(false)
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('returns false when the AI client is unconfigured', async () => {
    mockConfig.openaiApiKey = undefined
    await expect(classifyInboundAsSpam(input)).resolves.toBe(false)
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('returns false when no classification model is set', async () => {
    mockGetChatModel.mockReturnValue(null)
    await expect(classifyInboundAsSpam(input)).resolves.toBe(false)
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('returns false when the AI token budget is exhausted', async () => {
    mockEnforceAiTokenBudget.mockRejectedValue(
      new TierLimitError({ limit: 'ai_tokens', message: 'budget exceeded' })
    )
    await expect(classifyInboundAsSpam(input)).resolves.toBe(false)
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('returns false when the completion throws', async () => {
    mockChat.mockRejectedValue(new Error('provider down'))
    await expect(classifyInboundAsSpam(input)).resolves.toBe(false)
    expect(lines.join()).toContain('spam classification completion failed')
    expect(lines.join()).not.toContain('provider down')
  })

  it('returns false on a malformed model response', async () => {
    mockChat.mockResolvedValue({ unexpected: 'shape' })
    await expect(classifyInboundAsSpam(input)).resolves.toBe(false)
  })

  it('asks for the classification model', async () => {
    await classifyInboundAsSpam(input)
    expect(mockGetChatModel).toHaveBeenCalledWith('classification')
  })

  it('lets a budget check failure that is not a plan limit propagate', async () => {
    mockEnforceAiTokenBudget.mockRejectedValue(new Error('budget store unreachable'))
    await expect(classifyInboundAsSpam(input)).rejects.toThrow('budget store unreachable')
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('sends the subject and the message as one non-streamed user turn', async () => {
    await classifyInboundAsSpam(input)
    const request = mockChat.mock.calls[0][0]
    expect(request.stream).toBe(false)
    expect(request.systemPrompts).toEqual([expect.stringContaining('spam filter')])
    expect(request.messages).toEqual([
      {
        role: 'user',
        content:
          'Subject:\nQuestion about my order\n\nMessage:\nWhere is my invoice for last month?',
      },
    ])
  })

  it('leaves the subject block out when there is no subject', async () => {
    await classifyInboundAsSpam({ ...input, subject: null })
    expect(mockChat.mock.calls[0][0].messages[0].content).toBe(
      'Message:\nWhere is my invoice for last month?'
    )
  })

  it('caps the message it sends to the model', async () => {
    await classifyInboundAsSpam({ ...input, subject: null, content: 'a'.repeat(5000) })
    expect(mockChat.mock.calls[0][0].messages[0].content).toBe(`Message:\n${'a'.repeat(4000)}`)
  })

  // The completion is stood in for above, so the schema it is handed is
  // exercised directly: whatever the model returns must parse to a verdict,
  // and anything that is not a clear yes parses to "not spam".
  it('hands the model a schema that reads anything but a clear yes as not spam', async () => {
    await classifyInboundAsSpam(input)
    const schema = mockChat.mock.calls[0][0].outputSchema
    expect(schema.parse({ spam: true })).toEqual({ spam: true })
    expect(schema.parse({ spam: false })).toEqual({ spam: false })
    expect(schema.parse({ spam: 'yes' })).toEqual({ spam: false })
    expect(schema.parse({})).toEqual({ spam: false })
    expect(schema.parse('not json at all')).toEqual({ spam: false })
    expect(schema.parse(null)).toEqual({ spam: false })
  })
})

const conversationId = 'conversation_01test' as ConversationId
// No sender address and no principal: the burst rule has no key to count on,
// so a fixed rule matches only when a case passes a hint.
const quiet = { ...input, senderEmail: null }

describe('maybeAutoFileSpam', () => {
  it('files on a fixed rule without spending a classification', async () => {
    await expect(
      maybeAutoFileSpam(conversationId, { ...quiet, signals: { autoResponder: true } })
    ).resolves.toBe(true)
    expect(mockAutoFile).toHaveBeenCalledTimes(1)
    expect(mockAutoFile).toHaveBeenCalledWith(conversationId, 'auto_responder')
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('files on the classifier verdict when no fixed rule matches', async () => {
    mockChat.mockResolvedValue({ spam: true })
    await expect(maybeAutoFileSpam(conversationId, quiet)).resolves.toBe(true)
    expect(mockAutoFile).toHaveBeenCalledTimes(1)
    expect(mockAutoFile).toHaveBeenCalledWith(conversationId)
  })

  it('reports what the filing itself did', async () => {
    mockChat.mockResolvedValue({ spam: true })
    mockAutoFile.mockResolvedValue(false)
    await expect(maybeAutoFileSpam(conversationId, quiet)).resolves.toBe(false)
    await expect(
      maybeAutoFileSpam(conversationId, { ...quiet, signals: { autoResponder: true } })
    ).resolves.toBe(false)
  })

  it('files nothing when the classifier says it is not spam', async () => {
    await expect(maybeAutoFileSpam(conversationId, quiet)).resolves.toBe(false)
    expect(mockChat).toHaveBeenCalledTimes(1)
    expect(mockAutoFile).not.toHaveBeenCalled()
  })

  it('skips the fixed rules the caller already ran', async () => {
    mockChat.mockResolvedValue({ spam: true })
    await expect(
      maybeAutoFileSpam(conversationId, {
        ...quiet,
        signals: { autoResponder: true },
        signalsChecked: true,
      })
    ).resolves.toBe(true)
    expect(mockAutoFile).toHaveBeenCalledWith(conversationId)
  })

  it('never files a test conversation, and spends no classification on it', async () => {
    mockIsTestConversation.mockResolvedValue({ id: conversationId })
    mockChat.mockResolvedValue({ spam: true })
    await expect(
      maybeAutoFileSpam(conversationId, { ...quiet, signals: { autoResponder: true } })
    ).resolves.toBe(false)
    expect(mockIsTestConversation).toHaveBeenCalledWith(conversationId)
    expect(mockAutoFile).not.toHaveBeenCalled()
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('never files a trusted sender, even on a fixed rule', async () => {
    mockGetSpamFilterConfig.mockResolvedValue({
      trustedSenders: ['example.com'],
      aiClassifier: true,
    })
    mockChat.mockResolvedValue({ spam: true })
    await expect(
      maybeAutoFileSpam(conversationId, { ...quiet, signals: { autoResponder: true } })
    ).resolves.toBe(false)
    expect(mockAutoFile).not.toHaveBeenCalled()
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('still applies the fixed rules when the trust list cannot be read', async () => {
    mockGetSpamFilterConfig.mockRejectedValue(new Error('db down'))
    await expect(
      maybeAutoFileSpam(conversationId, { ...quiet, signals: { autoResponder: true } })
    ).resolves.toBe(true)
    expect(mockAutoFile).toHaveBeenCalledWith(conversationId, 'auto_responder')
  })

  it('leaves the conversation in triage when filing fails', async () => {
    mockAutoFile.mockRejectedValue(new Error('write failed'))
    await expect(
      maybeAutoFileSpam(conversationId, { ...quiet, signals: { autoResponder: true } })
    ).resolves.toBe(false)
  })
})

describe('fixedSpamSignalFor', () => {
  const visitor = 'principal_01visitor'

  it('names the fixed rule that matched', async () => {
    await expect(
      fixedSpamSignalFor({ ...quiet, signals: { autoResponder: true } }, visitor)
    ).resolves.toBe('auto_responder')
    await expect(
      fixedSpamSignalFor({ ...quiet, signals: { senderAuthSignal: 'sender_auth_reject' } }, visitor)
    ).resolves.toBe('sender_auth_reject')
  })

  it('exempts a test customer', async () => {
    mockIsTestCustomer.mockResolvedValue(true)
    await expect(
      fixedSpamSignalFor({ ...quiet, signals: { autoResponder: true } }, visitor)
    ).resolves.toBeNull()
    expect(mockIsTestCustomer).toHaveBeenCalledWith(visitor)
  })

  it('exempts a trusted sender', async () => {
    mockGetSpamFilterConfig.mockResolvedValue({
      trustedSenders: ['example.com'],
      aiClassifier: true,
    })
    await expect(
      fixedSpamSignalFor({ ...quiet, signals: { autoResponder: true } }, visitor)
    ).resolves.toBeNull()
  })

  it('matches nothing when the check itself fails', async () => {
    mockIsTestCustomer.mockRejectedValue(new Error('db down'))
    await expect(
      fixedSpamSignalFor({ ...quiet, signals: { autoResponder: true } }, visitor)
    ).resolves.toBeNull()
  })
})
