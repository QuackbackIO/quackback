/**
 * Server-fn wiring for P2-D.1 two-way inbox translation:
 *  - sendAgentMessageFn translates an outgoing reply before sending when
 *    translation is active (and BLOCKS the send on failure, never silently
 *    sends untranslated), honors the explicit skipTranslation fallback, and
 *    is skipped only via the explicit skipTranslation fallback.
 *  - translateConversationMessagesFn / setInboxTranslationEnabledFn /
 *    dismissInboxTranslationSuggestionFn are gated the same way the sibling
 *    conversation fns already are.
 * The underlying translation logic itself is covered by
 * conversation-translation.service.test.ts; this file pins the orchestration
 * (permission gates and what gets passed to the service).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

// createServerFn → directly-callable fns (mirrors conversation-transcript-export.test.ts).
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
  model: { name: 'gpt-test' as string | null },
  requireAuth: vi.fn(),
  policyActorFromAuth: vi.fn(),
  isFeatureEnabled: vi.fn(),
  sendAgentMessage: vi.fn(),
  findSentAgentReply: vi.fn(),
  resolveOutgoingReplyTranslation: vi.fn(),
  setInboxTranslationEnabled: vi.fn(),
  dismissInboxTranslationSuggestion: vi.fn(),
  getInboxTranslationContext: vi.fn(),
  translateIncomingMessage: vi.fn(),
  inboxTranslationOverAllowance: vi.fn(async () => false),
  maybeDetectCustomerLanguage: vi.fn(),
  assertConversationVisible: vi.fn(async (): Promise<Record<string, unknown>> => ({})),
  conversationToDTO: vi.fn(),
  listMessages: vi.fn(),
  enrichMessagesForAgent: vi.fn(),
  TranslationUnavailableError: class TranslationUnavailableError extends Error {},
  log: {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
  },
}))

// Configurable per test — see translateConversationMessagesFn's server-side
// eligibility filter tests below. Referenced lazily inside the db mock
// factory's closures, so reassigning it in a test (or beforeEach) is safe
// even though this declaration runs after the (hoisted) vi.mock call below.
let dbMessageRows: Array<Record<string, unknown>> = []

vi.mock('@/lib/server/logger', () => {
  const child = () => ({ ...hoisted.log, child })
  return { logger: { ...hoisted.log, child }, createLogger: () => ({ ...hoisted.log, child }) }
})
vi.mock('@/lib/server/functions/auth-helpers', () => ({
  requireAuth: hoisted.requireAuth,
  policyActorFromAuth: hoisted.policyActorFromAuth,
  assertPermission: vi.fn(),
  hasAuthCredentials: vi.fn(),
  getOptionalAuth: vi.fn(),
}))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  isFeatureEnabled: hoisted.isFeatureEnabled,
  getMainLanguage: async () => 'en',
}))
vi.mock('@/lib/server/domains/conversation/conversation.service', () => ({
  sendAgentMessage: hoisted.sendAgentMessage,
  findSentAgentReply: hoisted.findSentAgentReply,
}))
vi.mock('@/lib/server/domains/conversation/conversation-visibility', () => ({
  assertConversationVisible: hoisted.assertConversationVisible,
}))
vi.mock('@/lib/server/domains/conversation/conversation.query', () => ({
  conversationToDTO: hoisted.conversationToDTO,
  listMessages: hoisted.listMessages,
  enrichMessagesForAgent: hoisted.enrichMessagesForAgent,
}))
vi.mock('@/lib/server/domains/conversation/conversation-translation.service', () => ({
  resolveOutgoingReplyTranslation: hoisted.resolveOutgoingReplyTranslation,
  translationContextOf: (row: {
    translationEnabled: boolean
    detectedCustomerLanguage: string | null
  }) => ({
    enabled: row.translationEnabled,
    customerLocale: row.detectedCustomerLanguage,
  }),
  setInboxTranslationEnabled: hoisted.setInboxTranslationEnabled,
  dismissInboxTranslationSuggestion: hoisted.dismissInboxTranslationSuggestion,
  getInboxTranslationContext: hoisted.getInboxTranslationContext,
  translateIncomingMessage: hoisted.translateIncomingMessage,
  inboxTranslationOverAllowance: hoisted.inboxTranslationOverAllowance,
  maybeDetectCustomerLanguage: hoisted.maybeDetectCustomerLanguage,
  TranslationUnavailableError: hoisted.TranslationUnavailableError,
}))
vi.mock('@/lib/server/domains/ai/translate-call', () => ({
  translationModelFor: () => hoisted.model.name,
}))
vi.mock('@/lib/server/db', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/server/db')>()
  return {
    ...real,
    db: {
      query: { user: { findFirst: vi.fn(async () => ({ preferredLanguage: 'en' })) } },
      select: () => ({
        from: () => ({
          where: async () => dbMessageRows,
        }),
      }),
    },
  }
})

import {
  sendAgentMessageFn,
  translateConversationMessagesFn,
  setInboxTranslationEnabledFn,
  dismissInboxTranslationSuggestionFn,
  getConversationFn,
} from '../conversation'

beforeEach(() => {
  vi.clearAllMocks()
  dbMessageRows = [
    {
      id: 'conversation_msg_1',
      content: 'Bonjour',
      conversationId: 'conversation_1',
      isInternal: false,
      senderType: 'visitor',
      contentJson: null,
    },
  ]
  hoisted.requireAuth.mockResolvedValue({
    principal: { id: 'principal_agent', role: 'admin' },
    user: { id: 'user_1', name: 'Ann', image: null },
  })
  hoisted.policyActorFromAuth.mockResolvedValue({ principalId: 'principal_agent', role: 'admin' })
  hoisted.sendAgentMessage.mockResolvedValue({
    conversation: { id: 'conversation_1' },
    message: { id: 'conversation_msg_1', content: 'sent' },
  })
  hoisted.assertConversationVisible.mockResolvedValue({
    id: 'conversation_1',
    detectedCustomerLanguage: null,
  })
  hoisted.conversationToDTO.mockResolvedValue({ id: 'conversation_1' })
  hoisted.listMessages.mockResolvedValue({
    messages: [],
    hasMore: false,
    postSuggestions: new Map(),
    pendingActionPointers: new Map(),
    translatedFromPointers: new Map(),
  })
  hoisted.enrichMessagesForAgent.mockResolvedValue([])
  hoisted.resolveOutgoingReplyTranslation.mockImplementation(
    async ({ content, contentJson }: { content: string; contentJson: unknown }) => ({
      content,
      contentJson,
      translatedFrom: undefined,
    })
  )
})

describe('sendAgentMessageFn — inbox translation wiring', () => {
  it('checks the conversation before translating, so a hidden one costs no translation', async () => {
    hoisted.assertConversationVisible.mockRejectedValueOnce(
      Object.assign(new Error('Conversation not found'), { statusCode: 404 })
    )

    await expect(
      sendAgentMessageFn({
        data: { conversationId: 'conversation_1', content: 'Hi there', contentJson: null },
      })
    ).rejects.toMatchObject({ statusCode: 404 })

    expect(hoisted.resolveOutgoingReplyTranslation).not.toHaveBeenCalled()
    expect(hoisted.sendAgentMessage).not.toHaveBeenCalled()
  })

  it('answers a retry of a stored reply before translating or sending again', async () => {
    const stored = { conversation: { id: 'conversation_1' }, message: { id: 'message_first' } }
    const data = {
      conversationId: 'conversation_1',
      content: 'Hi there',
      contentJson: null,
      attemptId: '0193e7a0-6f2b-7c3d-8e4f-5a6b7c8d9e0f',
    }
    hoisted.findSentAgentReply.mockResolvedValueOnce(null).mockResolvedValueOnce(stored)

    await sendAgentMessageFn({ data })
    const receipt = hoisted.sendAgentMessage.mock.calls[0]![7] as { receiptKey: string }
    const retry = await sendAgentMessageFn({ data })

    expect(retry).toEqual(stored)
    // Both sends asked with the key the first one sent under.
    expect(hoisted.findSentAgentReply.mock.calls.map((call) => call[0])).toEqual([
      receipt.receiptKey,
      receipt.receiptKey,
    ])
    expect(hoisted.resolveOutgoingReplyTranslation).toHaveBeenCalledTimes(1)
    expect(hoisted.sendAgentMessage).toHaveBeenCalledTimes(1)
  })

  it('translates the reply and attaches translatedFrom metadata', async () => {
    hoisted.assertConversationVisible.mockResolvedValueOnce({
      id: 'conversation_1',
      translationEnabled: true,
      detectedCustomerLanguage: 'fr',
    })
    hoisted.resolveOutgoingReplyTranslation.mockResolvedValue({
      content: 'Bonjour',
      contentJson: null,
      translatedFrom: { originalContent: 'Hi there', sourceLocale: 'en', targetLocale: 'fr' },
    })

    await sendAgentMessageFn({
      data: { conversationId: 'conversation_1', content: 'Hi there', contentJson: null },
    })

    expect(hoisted.resolveOutgoingReplyTranslation).toHaveBeenCalledWith({
      conversationId: 'conversation_1',
      content: 'Hi there',
      contentJson: null,
      teammateUserId: 'user_1',
      // The checked row's translation state, so the resolver reads nothing again.
      context: { enabled: true, customerLocale: 'fr' },
    })
    expect(hoisted.sendAgentMessage).toHaveBeenCalledWith(
      'conversation_1',
      'Bonjour',
      expect.any(Object),
      expect.any(Object),
      undefined,
      null,
      { translatedFrom: { originalContent: 'Hi there', sourceLocale: 'en', targetLocale: 'fr' } }
    )
  })

  it('translation failure BLOCKS the send (propagates, never sends untranslated)', async () => {
    hoisted.isFeatureEnabled.mockResolvedValue(true)
    hoisted.resolveOutgoingReplyTranslation.mockRejectedValue(
      new hoisted.TranslationUnavailableError('Translation is unavailable right now.')
    )

    await expect(
      sendAgentMessageFn({
        data: { conversationId: 'conversation_1', content: 'Hi there', contentJson: null },
      })
    ).rejects.toThrow('Translation is unavailable right now.')
    expect(hoisted.sendAgentMessage).not.toHaveBeenCalled()
  })

  it('skipTranslation bypasses translation entirely — the explicit "Send untranslated" fallback', async () => {
    hoisted.isFeatureEnabled.mockResolvedValue(true)

    await sendAgentMessageFn({
      data: {
        conversationId: 'conversation_1',
        content: 'Hi there',
        contentJson: null,
        skipTranslation: true,
      },
    })

    expect(hoisted.resolveOutgoingReplyTranslation).not.toHaveBeenCalled()
    expect(hoisted.sendAgentMessage).toHaveBeenCalledWith(
      'conversation_1',
      'Hi there',
      expect.any(Object),
      expect.any(Object),
      undefined,
      null,
      undefined
    )
  })

  it('skipTranslation sends rich (image/embed) content untouched — never routed through the rich-content block', async () => {
    hoisted.isFeatureEnabled.mockResolvedValue(true)
    const richContentJson = {
      type: 'doc',
      content: [{ type: 'resizableImage', attrs: { src: 'https://cdn.example.com/x.png' } }],
    }

    await sendAgentMessageFn({
      data: {
        conversationId: 'conversation_1',
        content: 'Look:',
        contentJson: richContentJson,
        skipTranslation: true,
      },
    })

    // resolveOutgoingReplyTranslation (where the rich-content block lives) is
    // never called at all — the doc reaches sendAgentMessage exactly as sent.
    expect(hoisted.resolveOutgoingReplyTranslation).not.toHaveBeenCalled()
    expect(hoisted.sendAgentMessage).toHaveBeenCalledWith(
      'conversation_1',
      'Look:',
      expect.any(Object),
      expect.any(Object),
      undefined,
      richContentJson,
      undefined
    )
  })
})

describe('translateConversationMessagesFn', () => {
  it('returns an empty map when translation is not active for the conversation', async () => {
    hoisted.isFeatureEnabled.mockResolvedValue(true)
    hoisted.assertConversationVisible.mockResolvedValue({ id: 'conversation_1' })
    hoisted.getInboxTranslationContext.mockResolvedValue({ enabled: false, customerLocale: 'fr' })

    const result = await translateConversationMessagesFn({
      data: { conversationId: 'conversation_1', messageIds: ['conversation_msg_1'] },
    })
    expect(result).toEqual({ translations: {}, overAllowance: false })
    expect(hoisted.translateIncomingMessage).not.toHaveBeenCalled()
  })

  it('translates the requested messages when active, keyed by message id', async () => {
    hoisted.isFeatureEnabled.mockResolvedValue(true)
    hoisted.assertConversationVisible.mockResolvedValue({ id: 'conversation_1' })
    hoisted.getInboxTranslationContext.mockResolvedValue({ enabled: true, customerLocale: 'fr' })
    hoisted.translateIncomingMessage.mockResolvedValue({ content: 'Hello', cached: false })

    const result = await translateConversationMessagesFn({
      data: { conversationId: 'conversation_1', messageIds: ['conversation_msg_1'] },
    })

    expect(result).toEqual({
      translations: { conversation_msg_1: { content: 'Hello', sourceLocale: 'fr' } },
      overAllowance: false,
    })
  })

  it("leaves the customer's own language alone when it was not turned on by hand", async () => {
    hoisted.assertConversationVisible.mockResolvedValue({
      id: 'conversation_1',
      translationEnabled: false,
    })
    hoisted.getInboxTranslationContext.mockResolvedValue({ enabled: true, customerLocale: 'en' })

    const result = await translateConversationMessagesFn({
      data: { conversationId: 'conversation_1', messageIds: ['conversation_msg_1'] },
    })

    expect(result).toEqual({ translations: {}, overAllowance: false })
    expect(hoisted.translateIncomingMessage).not.toHaveBeenCalled()
  })

  it('still translates past the AI allowance and flags it for the notice', async () => {
    hoisted.isFeatureEnabled.mockResolvedValue(true)
    hoisted.assertConversationVisible.mockResolvedValue({ id: 'conversation_1' })
    hoisted.getInboxTranslationContext.mockResolvedValue({ enabled: true, customerLocale: 'fr' })
    hoisted.translateIncomingMessage.mockResolvedValue({ content: 'Hello', cached: false })
    hoisted.inboxTranslationOverAllowance.mockResolvedValueOnce(true)

    const result = await translateConversationMessagesFn({
      data: { conversationId: 'conversation_1', messageIds: ['conversation_msg_1'] },
    })

    expect(result).toEqual({
      translations: { conversation_msg_1: { content: 'Hello', sourceLocale: 'fr' } },
      overAllowance: true,
    })
  })

  it('server-side: skips internal / non-visitor / embedding / wordless messages in a mixed batch', async () => {
    hoisted.isFeatureEnabled.mockResolvedValue(true)
    hoisted.assertConversationVisible.mockResolvedValue({ id: 'conversation_1' })
    hoisted.getInboxTranslationContext.mockResolvedValue({ enabled: true, customerLocale: 'fr' })
    hoisted.translateIncomingMessage.mockResolvedValue({ content: 'Hello', cached: false })

    dbMessageRows = [
      {
        id: 'conversation_msg_eligible',
        content: 'Bonjour',
        conversationId: 'conversation_1',
        isInternal: false,
        senderType: 'visitor',
        contentJson: null,
      },
      {
        id: 'conversation_msg_internal',
        content: 'internal note',
        conversationId: 'conversation_1',
        isInternal: true,
        senderType: 'agent',
        contentJson: null,
      },
      {
        id: 'conversation_msg_agent',
        content: 'agent reply',
        conversationId: 'conversation_1',
        isInternal: false,
        senderType: 'agent',
        contentJson: null,
      },
      {
        id: 'conversation_msg_rich',
        content: 'Regardez',
        conversationId: 'conversation_1',
        isInternal: false,
        senderType: 'visitor',
        contentJson: { type: 'doc', content: [{ type: 'quackbackEmbed', attrs: {} }] },
      },
      {
        id: 'conversation_msg_elsewhere',
        content: 'Ailleurs',
        conversationId: 'conversation_2',
        isInternal: false,
        senderType: 'visitor',
        contentJson: null,
      },
      {
        id: 'conversation_msg_deleted',
        content: 'Supprimé',
        conversationId: 'conversation_1',
        isInternal: false,
        senderType: 'visitor',
        contentJson: null,
        deletedAt: new Date(),
      },
      {
        id: 'conversation_msg_wordless',
        content: '👍',
        conversationId: 'conversation_1',
        isInternal: false,
        senderType: 'visitor',
        contentJson: null,
      },
    ]

    const result = await translateConversationMessagesFn({
      data: {
        conversationId: 'conversation_1',
        messageIds: [
          'conversation_msg_eligible',
          'conversation_msg_internal',
          'conversation_msg_agent',
          'conversation_msg_rich',
          'conversation_msg_elsewhere',
          'conversation_msg_deleted',
          'conversation_msg_wordless',
        ],
      },
    })

    expect(result).toEqual({
      translations: { conversation_msg_eligible: { content: 'Hello', sourceLocale: 'fr' } },
      overAllowance: false,
    })
    expect(hoisted.translateIncomingMessage).toHaveBeenCalledTimes(1)
  })
})

describe('translateConversationMessagesFn on a composed message', () => {
  it('translates a message sent from a composer, and one with an image', async () => {
    hoisted.getInboxTranslationContext.mockResolvedValue({ enabled: true, customerLocale: 'fr' })
    hoisted.translateIncomingMessage.mockResolvedValue({ content: 'Hello', cached: false })
    const paragraph = { type: 'paragraph', content: [{ type: 'text', text: 'Bonjour' }] }
    const image = { type: 'resizableImage', attrs: { src: 'https://cdn.example.com/x.png' } }
    dbMessageRows = [[paragraph], [paragraph, image]].map((content, i) => ({
      id: `conversation_msg_${i}`,
      content: 'Bonjour',
      conversationId: 'conversation_1',
      isInternal: false,
      senderType: 'visitor',
      contentJson: { type: 'doc', content },
    }))
    const { translations } = await translateConversationMessagesFn({
      data: {
        conversationId: 'conversation_1',
        messageIds: ['conversation_msg_0', 'conversation_msg_1'],
      },
    })
    expect(Object.keys(translations)).toEqual(['conversation_msg_0', 'conversation_msg_1'])
  })
})

describe('setInboxTranslationEnabledFn / dismissInboxTranslationSuggestionFn (activation persistence)', () => {
  it('setInboxTranslationEnabledFn delegates to the service with the actor', async () => {
    const actor = { principalId: 'principal_agent', role: 'admin' }
    hoisted.policyActorFromAuth.mockResolvedValue(actor)

    const result = await setInboxTranslationEnabledFn({
      data: { conversationId: 'conversation_1', enabled: true },
    })

    expect(hoisted.setInboxTranslationEnabled).toHaveBeenCalledWith('conversation_1', true, actor)
    expect(result).toEqual({ ok: true })
  })

  it('setInboxTranslationEnabledFn requires auth and propagates a denial', async () => {
    hoisted.requireAuth.mockRejectedValue(new Error('Access denied'))
    await expect(
      setInboxTranslationEnabledFn({ data: { conversationId: 'conversation_1', enabled: true } })
    ).rejects.toThrow(/access denied/i)
    expect(hoisted.setInboxTranslationEnabled).not.toHaveBeenCalled()
  })

  it('dismissInboxTranslationSuggestionFn delegates to the service with the actor', async () => {
    const actor = { principalId: 'principal_agent', role: 'admin' }
    hoisted.policyActorFromAuth.mockResolvedValue(actor)

    const result = await dismissInboxTranslationSuggestionFn({
      data: { conversationId: 'conversation_1' },
    })

    expect(hoisted.dismissInboxTranslationSuggestion).toHaveBeenCalledWith('conversation_1', actor)
    expect(result).toEqual({ ok: true })
  })
})

/** Flushes the fire-and-forget dynamic-import + .then() microtask chain
 *  (mirrors changelog-notified-at.test.ts's flush helper). */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('getConversationFn — customer-language detection is fire-and-forget', () => {
  it('does not await detection: resolves even when the detection call never settles', async () => {
    hoisted.isFeatureEnabled.mockResolvedValue(true)
    hoisted.assertConversationVisible.mockResolvedValue({
      id: 'conversation_1',
      detectedCustomerLanguage: null,
    })
    // A promise that never resolves — if the handler awaited this on the
    // request path, `getConversationFn` would hang forever and this test
    // would time out. Resolving anyway proves the fire-and-forget shape.
    hoisted.maybeDetectCustomerLanguage.mockImplementation(() => new Promise(() => {}))

    const result = await getConversationFn({ data: { conversationId: 'conversation_1' } })

    expect(result.conversation).toEqual({ id: 'conversation_1' })
  })

  it('still runs detection fire-and-forget', async () => {
    hoisted.assertConversationVisible.mockResolvedValue({
      id: 'conversation_1',
      detectedCustomerLanguage: null,
    })
    hoisted.maybeDetectCustomerLanguage.mockResolvedValue({
      id: 'conversation_1',
      detectedCustomerLanguage: 'fr',
    })

    await getConversationFn({ data: { conversationId: 'conversation_1' } })
    // Flush the fire-and-forget microtask chain (dynamic import + .then).
    await flush()

    expect(hoisted.maybeDetectCustomerLanguage).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'conversation_1' })
    )
  })

  it('logs and swallows a detection failure without failing the request', async () => {
    hoisted.isFeatureEnabled.mockResolvedValue(true)
    hoisted.assertConversationVisible.mockResolvedValue({
      id: 'conversation_1',
      detectedCustomerLanguage: null,
    })
    hoisted.maybeDetectCustomerLanguage.mockRejectedValue(new Error('model down'))

    await expect(
      getConversationFn({ data: { conversationId: 'conversation_1' } })
    ).resolves.toMatchObject({ conversation: { id: 'conversation_1' } })
    await flush()

    expect(hoisted.log.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      expect.stringContaining('detection failed')
    )
  })
})

describe('getConversationFn says whether the customer language is still awaited', () => {
  const visitor = { senderType: 'visitor', content: 'Bonjour' }
  it.each([
    ['once the customer wrote', true, {}],
    ['not before', false, { messages: [{ senderType: 'agent', content: 'Hi' }] }],
    ['not when it is known', false, { dto: { translation: { detectedCustomerLanguage: 'fr' } } }],
    ['not for a test customer', false, { dto: { isTest: true } }],
    ['not without a model', false, { model: null }],
  ])('%s', async (_name, awaited, over) => {
    const { dto, messages, model } = {
      dto: {},
      messages: [visitor],
      model: 'gpt-test' as string | null,
      ...(over as object),
    }
    hoisted.model.name = model
    hoisted.conversationToDTO.mockResolvedValue({ id: 'conversation_1', ...dto })
    hoisted.enrichMessagesForAgent.mockResolvedValue(messages)
    const result = await getConversationFn({ data: { conversationId: 'conversation_1' } })
    expect(result.awaitsLanguage).toBe(awaited)
  })
})
