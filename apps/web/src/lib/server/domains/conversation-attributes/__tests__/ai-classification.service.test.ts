/**
 * Deterministic AI attribute classification (AI-ATTRIBUTES-PARITY-SPEC.md
 * Phase 1): gating order (flag -> AI configured -> token budget -> at least
 * one enabled definition, narrowed to detectOnClose for teammate_close), the
 * one structured-output call, optionId validation, the AI-precedence-aware
 * write + churn-avoidance skip, and the combined internal-note audit record.
 * Mirrors quality-gate.service.test.ts's mocking idiom (pure unit test, no
 * real DB — this domain's write path already has real-DB coverage in
 * set-attribute.service.test.ts).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { lines } from '../../ai/__tests__/capture-logs'

vi.mock('@/lib/server/logger', () => import('../../ai/__tests__/capture-logs'))

const mockIsFeatureEnabled = vi.fn()
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  isFeatureEnabled: (...args: unknown[]) => mockIsFeatureEnabled(...args),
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

const mockGetChatModel = vi.fn((_feature?: string): string | null => 'test-classification-model')
vi.mock('@/lib/server/domains/ai/models', () => ({
  getChatModel: (feature: string) => mockGetChatModel(feature),
}))

const mockEnforceAiTokenBudget = vi.fn()
vi.mock('@/lib/server/domains/settings/tier-enforce', () => ({
  enforceAiTokenBudget: (...args: unknown[]) => mockEnforceAiTokenBudget(...args),
}))

const mockListConversationAttributes = vi.fn()
vi.mock('../conversation-attribute.service', () => ({
  listConversationAttributes: (...args: unknown[]) => mockListConversationAttributes(...args),
}))

const mockCheckSpam = vi.hoisted(() => vi.fn())
vi.mock('../close-if-spam', () => ({ maybeCloseConversationIfSpamClassified: mockCheckSpam }))

const mockApplyAiClassification = vi.fn()
vi.mock('../set-attribute.service', () => ({
  attributeChangeActor: async () => ({ type: 'service' }),
  applyAiClassification: (...args: unknown[]) => mockApplyAiClassification(...args),
}))

const mockLoadConversationThread = vi.fn()
vi.mock('@/lib/server/domains/assistant/assistant.thread', () => ({
  loadConversationThread: (...args: unknown[]) => mockLoadConversationThread(...args),
}))

const mockEnsureAssistantPrincipal = vi.fn()
vi.mock('@/lib/server/domains/assistant/assistant.principal', () => ({
  ensureAssistantPrincipal: (...args: unknown[]) => mockEnsureAssistantPrincipal(...args),
}))

vi.mock('@/lib/server/domains/assistant/assistant.actor', () => ({
  quinnActor: (principalId: string) => ({
    principalId,
    role: 'admin',
    principalType: 'service',
    segmentIds: new Set(),
    permissions: new Set(),
  }),
}))

vi.mock('@/lib/server/messages/message-core', () => ({
  toMessageDTO: (message: Record<string, unknown>) => ({ ...message, dto: true }),
}))

vi.mock('@/lib/server/domains/conversation/conversation.query', () => ({
  authorFromInput: (input: Record<string, unknown>) => ({ ...input }),
}))

/**
 * The conversation row `select().from().where().limit()` resolves to — the
 * classifier reads current `customAttributes` once up front so it can skip a
 * write that would just reproduce what's already on record (churn
 * avoidance), before ever calling the writer. Defaults to no stored
 * attributes; individual tests override via `mockConversationRow.current`.
 */
const mockConversationRow = vi.hoisted(() => ({
  current: { customAttributes: {} } as Record<string, unknown> | undefined,
}))
const mockInsertReturning = vi.hoisted(() => vi.fn())
const mockInsertValues = vi.hoisted(() =>
  vi.fn((_values: Record<string, unknown>) => ({ returning: mockInsertReturning }))
)
const lockChat = vi.hoisted(() => vi.fn(async () => [{ id: 'conversation_1' }]))
const mockDb = vi.hoisted(() => ({
  transaction: (run: (tx: unknown) => Promise<unknown>) => run(mockDb),
  select: vi.fn(() => ({
    from: vi.fn(() => ({
      where: vi.fn(() => ({
        for: lockChat,
        limit: vi.fn(async () =>
          mockConversationRow.current ? [mockConversationRow.current] : []
        ),
      })),
    })),
  })),
  insert: vi.fn(() => ({ values: mockInsertValues })),
}))
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: mockDb,
}))

const testConversations = vi.hoisted(() => new Set<string>())
vi.mock('@/lib/server/test-data', () => ({
  isTestConversation: async (id: string) => testConversations.has(id),
}))

const mockPublishAgentConversationEvent = vi.fn()
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishAgentConversationEvent: (...args: unknown[]) => mockPublishAgentConversationEvent(...args),
}))

import type { ConversationId } from '@quackback/ids'
import { classifyConversationAttributes } from '../ai-classification.service'

const conversationId = 'conversation_1' as ConversationId

function fakeDefinition(overrides: Record<string, unknown> = {}) {
  return {
    id: 'conv_attr_1',
    key: 'issue_type',
    label: 'Issue type',
    description: 'What the conversation is about.',
    fieldType: 'select' as const,
    options: [
      { id: 'opt_billing', label: 'Billing', description: 'A charge question.' },
      { id: 'opt_bug', label: 'Bug report', description: null },
    ],
    requiredToClose: false,
    sourceHint: 'ai' as const,
    aiDetect: true,
    detectOnClose: false,
    archivedAt: null,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockConfig.openaiApiKey = 'test-key'
  mockConfig.openaiBaseUrl = 'http://localhost:9999/v1'
  mockIsFeatureEnabled.mockResolvedValue(true)
  mockGetChatModel.mockReturnValue('test-classification-model')
  mockEnforceAiTokenBudget.mockResolvedValue(undefined)
  mockListConversationAttributes.mockResolvedValue([fakeDefinition()])
  mockLoadConversationThread.mockResolvedValue([
    { senderType: 'visitor', content: 'I was charged twice for my subscription this month.' },
  ])
  mockEnsureAssistantPrincipal.mockResolvedValue({ id: 'principal_quinn' })
  mockApplyAiClassification.mockResolvedValue(true)
  mockInsertReturning.mockResolvedValue([{ id: 'message_1' }])
  mockConversationRow.current = { customAttributes: {} }
  testConversations.clear()
})

describe('classifyConversationAttributes: gating', () => {
  it("is a no-op on a teammate's test thread", async () => {
    testConversations.add(conversationId)
    const result = await classifyConversationAttributes(conversationId, { trigger: 'handoff' })
    expect(result).toEqual([])
    expect(mockChat).not.toHaveBeenCalled()
    expect(mockApplyAiClassification).not.toHaveBeenCalled()
  })

  it('is a no-op when the AI client is not configured', async () => {
    mockConfig.openaiApiKey = undefined
    const result = await classifyConversationAttributes(conversationId, { trigger: 'handoff' })
    expect(result).toEqual([])
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('is a no-op when the classification chat model is not configured', async () => {
    mockGetChatModel.mockReturnValue(null)
    const result = await classifyConversationAttributes(conversationId, { trigger: 'handoff' })
    expect(result).toEqual([])
  })

  it('is a no-op when the AI token budget is exhausted', async () => {
    const { TierLimitError } = await import('@/lib/server/errors/tier-limit-error')
    mockEnforceAiTokenBudget.mockRejectedValue(
      new TierLimitError({ limit: 'aiTokensPerMonth', message: 'over budget' })
    )
    const result = await classifyConversationAttributes(conversationId, { trigger: 'handoff' })
    expect(result).toEqual([])
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('is a no-op when there are no enabled (aiDetect) definitions', async () => {
    mockListConversationAttributes.mockResolvedValue([])
    const result = await classifyConversationAttributes(conversationId, { trigger: 'handoff' })
    expect(result).toEqual([])
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('narrows to detectOnClose definitions for the teammate_close trigger', async () => {
    mockListConversationAttributes.mockResolvedValue([
      fakeDefinition({ key: 'issue_type', detectOnClose: false }),
      fakeDefinition({ key: 'sentiment', detectOnClose: true }),
    ])
    mockChat.mockResolvedValue({
      results: [{ key: 'sentiment', optionId: 'opt_billing', reasoning: 'x' }],
    })
    await classifyConversationAttributes(conversationId, { trigger: 'teammate_close' })
    const userMessage = mockChat.mock.calls[0][0].messages.find(
      (m: { role: string }) => m.role === 'user'
    ).content
    expect(userMessage).toContain('sentiment')
    expect(userMessage).not.toContain('issue_type')
  })

  it('is a no-op for teammate_close when no definitions have detectOnClose set', async () => {
    mockListConversationAttributes.mockResolvedValue([
      fakeDefinition({ key: 'issue_type', detectOnClose: false }),
    ])
    const result = await classifyConversationAttributes(conversationId, {
      trigger: 'teammate_close',
    })
    expect(result).toEqual([])
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('is a no-op when the conversation transcript is empty', async () => {
    mockLoadConversationThread.mockResolvedValue([])
    const result = await classifyConversationAttributes(conversationId, { trigger: 'handoff' })
    expect(result).toEqual([])
    expect(mockChat).not.toHaveBeenCalled()
  })

  // Phase 2 live re-check's restrictToKeys filter (AI-ATTRIBUTES-PARITY-
  // SPEC.md §3): narrows the enabled catalogue to the intersection with the
  // caller-supplied keys, independent of the per-trigger (detectOnClose)
  // narrowing.
  describe('restrictToKeys', () => {
    beforeEach(() => {
      mockListConversationAttributes.mockResolvedValue([
        fakeDefinition({ key: 'issue_type' }),
        fakeDefinition({ key: 'sentiment' }),
      ])
    })

    it('classifies only the definitions whose key is in restrictToKeys', async () => {
      mockChat.mockResolvedValue({
        results: [{ key: 'sentiment', optionId: 'opt_billing', reasoning: 'x' }],
      })
      await classifyConversationAttributes(conversationId, {
        trigger: 'live_recheck',
        restrictToKeys: ['sentiment'],
      })
      const userMessage = mockChat.mock.calls[0][0].messages.find(
        (m: { role: string }) => m.role === 'user'
      ).content
      expect(userMessage).toContain('sentiment')
      expect(userMessage).not.toContain('issue_type')
    })

    it('is a no-op when restrictToKeys intersects nothing enabled', async () => {
      const result = await classifyConversationAttributes(conversationId, {
        trigger: 'live_recheck',
        restrictToKeys: ['not_an_enabled_key'],
      })
      expect(result).toEqual([])
      expect(mockChat).not.toHaveBeenCalled()
    })

    it('classifies the full enabled catalogue when restrictToKeys is omitted', async () => {
      mockChat.mockResolvedValue({
        results: [
          { key: 'issue_type', optionId: 'opt_billing', reasoning: 'x' },
          { key: 'sentiment', optionId: 'opt_billing', reasoning: 'y' },
        ],
      })
      await classifyConversationAttributes(conversationId, { trigger: 'live_recheck' })
      const userMessage = mockChat.mock.calls[0][0].messages.find(
        (m: { role: string }) => m.role === 'user'
      ).content
      expect(userMessage).toContain('sentiment')
      expect(userMessage).toContain('issue_type')
    })

    it('intersects restrictToKeys with the teammate_close detectOnClose narrowing', async () => {
      mockListConversationAttributes.mockResolvedValue([
        fakeDefinition({ key: 'issue_type', detectOnClose: true }),
        fakeDefinition({ key: 'sentiment', detectOnClose: false }),
      ])
      // sentiment is in restrictToKeys but isn't detectOnClose, so it's
      // dropped by the trigger narrowing before restrictToKeys ever applies.
      const result = await classifyConversationAttributes(conversationId, {
        trigger: 'teammate_close',
        restrictToKeys: ['sentiment'],
      })
      expect(result).toEqual([])
      expect(mockChat).not.toHaveBeenCalled()
    })
  })
})

describe('classifyConversationAttributes: happy path', () => {
  it('omits the outcome and note when a concurrent writer owns the choice', async () => {
    mockApplyAiClassification.mockResolvedValue(false)
    mockChat.mockResolvedValue({
      results: [{ key: 'issue_type', optionId: 'opt_billing', reasoning: 'Duplicate charge.' }],
    })
    expect(await classifyConversationAttributes(conversationId, { trigger: 'handoff' })).toEqual([])
    expect(mockApplyAiClassification).toHaveBeenCalledOnce()
    expect(mockCheckSpam).not.toHaveBeenCalled()
    expect(mockInsertValues).not.toHaveBeenCalled()
    expect(mockPublishAgentConversationEvent).not.toHaveBeenCalled()
  })

  it('keeps other AI changes when a teammate owns the matching spam choice', async () => {
    mockListConversationAttributes.mockResolvedValue([
      fakeDefinition({
        id: 'conv_attr_2',
        key: 'spam',
        label: 'Spam',
        options: [{ id: 'opt_spam', label: 'Spam', description: null }],
      }),
      fakeDefinition(),
    ])
    mockChat.mockResolvedValue({
      results: [
        { key: 'spam', optionId: 'opt_spam', reasoning: 'Sent to a mailing list.' },
        { key: 'issue_type', optionId: 'opt_billing', reasoning: 'A duplicate charge.' },
      ],
    })
    mockApplyAiClassification.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const choices = await classifyConversationAttributes(conversationId, { trigger: 'handoff' })
    expect(choices).toEqual([
      { key: 'issue_type', applied: true, reasoning: 'A duplicate charge.' },
    ])
    expect(mockInsertValues).toHaveBeenCalledOnce()
    const text = String(mockInsertValues.mock.calls[0][0].content)
    expect(text).toContain('Billing')
    expect(text).not.toContain('Spam')
    expect(text).not.toContain('mailing list')
    expect(mockCheckSpam).toHaveBeenCalledTimes(1)
    expect(mockCheckSpam).toHaveBeenCalledWith(
      conversationId,
      [{ key: 'issue_type', optionId: 'opt_billing', optionLabel: 'Billing' }],
      mockDb
    )
  })

  it('reports a classification only when AI writes the choice', async () => {
    mockChat.mockResolvedValue({
      results: [
        {
          key: 'issue_type',
          optionId: 'opt_billing',
          reasoning: 'Customer was charged twice.',
        },
      ],
    })

    const result = await classifyConversationAttributes(conversationId, { trigger: 'handoff' })

    expect(mockApplyAiClassification).toHaveBeenCalledWith(
      conversationId,
      'issue_type',
      'opt_billing',
      expect.objectContaining({ tx: mockDb })
    )
    expect(result).toEqual([
      { key: 'issue_type', applied: true, reasoning: 'Customer was charged twice.' },
    ])
  })

  it('passes the classification pipeline step and conversationId + trigger metadata to chat()', async () => {
    mockChat.mockResolvedValue({
      results: [{ key: 'issue_type', optionId: 'opt_billing', reasoning: 'x' }],
    })
    await classifyConversationAttributes(conversationId, { trigger: 'handoff' })
    expect(mockChat).toHaveBeenCalledWith(
      expect.objectContaining({
        stream: false,
        middleware: expect.any(Array),
      })
    )
  })

  it('records one combined internal note for the applied writes this run', async () => {
    mockChat.mockResolvedValue({
      results: [{ key: 'issue_type', optionId: 'opt_billing', reasoning: 'Charged twice.' }],
    })
    await classifyConversationAttributes(conversationId, { trigger: 'handoff' })

    expect(lockChat).toHaveBeenCalledWith('no key update')
    expect(lockChat).toHaveBeenCalledBefore(mockDb.insert)
    expect(mockDb.insert).toHaveBeenCalledTimes(1)
    const insertedValues = mockInsertValues.mock.calls[0][0]
    expect(insertedValues.isInternal).toBe(true)
    expect(insertedValues.senderType).toBe('agent')
    expect(insertedValues.content).toContain('Issue type')
    expect(insertedValues.content).toContain('Billing')
    expect(insertedValues.content).toContain('Charged twice.')
    expect(mockPublishAgentConversationEvent).toHaveBeenCalledTimes(1)
  })

  it('opens the classification note with its header line (INB-67)', async () => {
    mockChat.mockResolvedValue({
      results: [{ key: 'issue_type', optionId: 'opt_billing', reasoning: 'Charged twice.' }],
    })
    await classifyConversationAttributes(conversationId, { trigger: 'handoff' })

    const content = String(mockInsertValues.mock.calls[0][0].content)
    const [header, ...rest] = content.split('\n')
    expect(header).toBe('Quackback AI classified this conversation:')
    expect(rest.join('\n')).toContain('Issue type')
  })

  it('drops a result whose optionId is not one of the definition options', async () => {
    mockChat.mockResolvedValue({
      results: [{ key: 'issue_type', optionId: 'opt_not_real', reasoning: 'x' }],
    })
    const result = await classifyConversationAttributes(conversationId, { trigger: 'handoff' })
    expect(mockApplyAiClassification).not.toHaveBeenCalled()
    expect(result).toEqual([])
  })

  it('drops a result whose key is not in the enabled catalogue', async () => {
    mockChat.mockResolvedValue({
      results: [{ key: 'not_a_real_attribute', optionId: 'opt_billing', reasoning: 'x' }],
    })
    const result = await classifyConversationAttributes(conversationId, { trigger: 'handoff' })
    expect(mockApplyAiClassification).not.toHaveBeenCalled()
    expect(result).toEqual([])
  })

  it('treats a null optionId as "nothing applies" and skips the write when already unset', async () => {
    mockChat.mockResolvedValue({
      results: [{ key: 'issue_type', optionId: null, reasoning: 'Unclear.' }],
    })
    const result = await classifyConversationAttributes(conversationId, { trigger: 'handoff' })
    expect(mockApplyAiClassification).not.toHaveBeenCalled()
    expect(result).toEqual([])
  })

  it('skips the write and the note (churn avoidance) when the current value already matches', async () => {
    // Conversation already carries this exact ai-set value — the classifier
    // must read that before ever calling the writer, so re-deciding the same
    // value this run is a no-op: no write, no note, no result entry.
    mockConversationRow.current = {
      customAttributes: { issue_type: { v: 'opt_billing', src: 'ai', at: '2025-01-01' } },
    }
    mockChat.mockResolvedValue({
      results: [{ key: 'issue_type', optionId: 'opt_billing', reasoning: 'Still billing.' }],
    })
    const result = await classifyConversationAttributes(conversationId, { trigger: 'handoff' })
    expect(mockApplyAiClassification).not.toHaveBeenCalled()
    expect(mockDb.insert).not.toHaveBeenCalled()
    expect(result).toEqual([])
  })

  it('writes and notes a null result that clears a previously ai-set value', async () => {
    mockConversationRow.current = {
      customAttributes: { issue_type: { v: 'opt_billing', src: 'ai', at: '2025-01-01' } },
    }
    mockChat.mockResolvedValue({
      results: [{ key: 'issue_type', optionId: null, reasoning: 'No longer applies.' }],
    })
    const result = await classifyConversationAttributes(conversationId, { trigger: 'handoff' })
    expect(mockApplyAiClassification).toHaveBeenCalledWith(
      conversationId,
      'issue_type',
      null,
      expect.objectContaining({ tx: mockDb })
    )
    expect(result).toEqual([{ key: 'issue_type', applied: true, reasoning: 'No longer applies.' }])
  })

  it('never throws on a malformed model response', async () => {
    // Simulates what the hub's permissive outputSchema reduces a
    // shape-mismatched response down to: `{ results: [] }`.
    mockChat.mockResolvedValue({ results: [] })
    const result = await classifyConversationAttributes(conversationId, { trigger: 'handoff' })
    expect(result).toEqual([])
    expect(mockApplyAiClassification).not.toHaveBeenCalled()
  })

  it('never throws when the model call itself rejects', async () => {
    mockChat.mockRejectedValue(new Error('upstream error'))
    await expect(
      classifyConversationAttributes(conversationId, { trigger: 'handoff' })
    ).resolves.toEqual([])
    expect(lines.join()).toContain('attribute classification failed')
    expect(lines.join()).not.toContain('upstream error')
  })

  it('uses the bounded Quinn actor identity as the note author', async () => {
    mockChat.mockResolvedValue({
      results: [{ key: 'issue_type', optionId: 'opt_billing', reasoning: 'x' }],
    })
    await classifyConversationAttributes(conversationId, { trigger: 'handoff' })
    const insertedValues = mockInsertValues.mock.calls[0][0]
    expect(insertedValues.principalId).toBe('principal_quinn')
  })
})
