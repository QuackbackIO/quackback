// @vitest-environment happy-dom
/**
 * useInboxTranslation: the activation-banner suggest/dismiss/toggle logic and
 * the per-message translation resolver AgentMessageBubble renders from. The
 * server fns are mocked; conversation-translation.service.test.ts covers the
 * actual translate/detect behavior.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import type { ReactNode } from 'react'
import type { ConversationId } from '@quackback/ids'
import type { AgentConversationMessageDTO } from '@/lib/shared/conversation/types'
import de from '@/locales/de.json'

const hoisted = vi.hoisted(() => ({
  translateConversationMessagesFn: vi.fn(),
  setInboxTranslationEnabledFn: vi.fn(),
  dismissInboxTranslationSuggestionFn: vi.fn(),
  getMyLanguagePreferenceFn: vi.fn(),
}))

vi.mock('@/lib/server/functions/conversation', () => ({
  translateConversationMessagesFn: hoisted.translateConversationMessagesFn,
  setInboxTranslationEnabledFn: hoisted.setInboxTranslationEnabledFn,
  dismissInboxTranslationSuggestionFn: hoisted.dismissInboxTranslationSuggestionFn,
}))
vi.mock('@/lib/server/functions/teammate-preferences', () => ({
  getMyLanguagePreferenceFn: hoisted.getMyLanguagePreferenceFn,
}))

import { useInboxTranslation, languageDisplayName } from '../use-inbox-translation'

const conversationId = 'conversation_1' as ConversationId

let queryClient: QueryClient

function wrapper({ children }: { children: ReactNode }) {
  return (
    <IntlProvider locale="en-GB" messages={{}}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </IntlProvider>
  )
}

function visitorMessage(
  over: Partial<AgentConversationMessageDTO> = {}
): AgentConversationMessageDTO {
  return {
    id: 'conversation_msg_1' as AgentConversationMessageDTO['id'],
    conversationId,
    ticketId: null,
    senderType: 'visitor',
    content: 'Bonjour',
    createdAt: '2026-07-01T00:00:00.000Z',
    author: null,
    attachments: [],
    citations: [],
    isAssistant: false,
    isInternal: false,
    contentJson: null,
    viaEmail: false,
    systemEvent: null,
    reactions: [],
    flaggedAt: null,
    postSuggestion: null,
    translatedFrom: null,
    ...over,
  }
}

function agentMessage(
  over: Partial<AgentConversationMessageDTO> = {}
): AgentConversationMessageDTO {
  return {
    ...visitorMessage(),
    id: 'conversation_msg_2' as AgentConversationMessageDTO['id'],
    senderType: 'agent',
    content: 'Bonjour, comment puis-je aider?',
    ...over,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  hoisted.getMyLanguagePreferenceFn.mockResolvedValue({ language: 'en' })
  hoisted.translateConversationMessagesFn.mockResolvedValue({
    translations: {},
    overAllowance: false,
  })
  hoisted.setInboxTranslationEnabledFn.mockResolvedValue({ ok: true })
  hoisted.dismissInboxTranslationSuggestionFn.mockResolvedValue({ ok: true })
})

describe('languageDisplayName', () => {
  it('resolves a BCP-47 tag to a human language name', () => {
    expect(languageDisplayName('fr')).toBe('French')
  })

  it('falls back to the raw tag for something Intl cannot resolve', () => {
    expect(languageDisplayName('not-a-real-tag-!!')).toBe('not-a-real-tag-!!')
  })
})

describe('useInboxTranslation — suggestion banner', () => {
  it('is hidden when the flag is off, even with a differing detected language', async () => {
    const onChanged = vi.fn()
    const { result } = renderHook(
      () =>
        useInboxTranslation({
          enabledFlag: false,
          conversationId,
          translationState: {
            enabled: false,
            detectedCustomerLanguage: 'fr',
            suggestionDismissed: false,
          },
          messages: [],
          onChanged,
        }),
      { wrapper }
    )
    // The teammate-language query is disabled, so there's nothing to await —
    // the banner should already read false synchronously.
    expect(result.current.showSuggestionBanner).toBe(false)
  })

  it('suggests translation when the detected language differs from the teammate preference', async () => {
    const { result } = renderHook(
      () =>
        useInboxTranslation({
          enabledFlag: true,
          conversationId,
          translationState: {
            enabled: false,
            detectedCustomerLanguage: 'fr',
            suggestionDismissed: false,
          },
          messages: [],
          onChanged: vi.fn(),
        }),
      { wrapper }
    )
    await waitFor(() => expect(result.current.showSuggestionBanner).toBe(true))
    expect(result.current.detectedLanguageLabel).toBe('French')
  })

  it('does not suggest when the teammate already writes in the customer language', async () => {
    hoisted.getMyLanguagePreferenceFn.mockResolvedValue({ language: 'fr-CA' })
    const { result } = renderHook(
      () =>
        useInboxTranslation({
          enabledFlag: true,
          conversationId,
          translationState: {
            enabled: false,
            detectedCustomerLanguage: 'fr',
            suggestionDismissed: false,
          },
          messages: [],
          onChanged: vi.fn(),
        }),
      { wrapper }
    )
    await waitFor(() => expect(result.current.showSuggestionBanner).toBe(false))
  })

  it('does not suggest once translation is already enabled', () => {
    const { result } = renderHook(
      () =>
        useInboxTranslation({
          enabledFlag: true,
          conversationId,
          translationState: {
            enabled: true,
            detectedCustomerLanguage: 'fr',
            suggestionDismissed: false,
          },
          messages: [],
          onChanged: vi.fn(),
        }),
      { wrapper }
    )
    expect(result.current.showSuggestionBanner).toBe(false)
  })

  it('does not suggest once dismissed', () => {
    const { result } = renderHook(
      () =>
        useInboxTranslation({
          enabledFlag: true,
          conversationId,
          translationState: {
            enabled: false,
            detectedCustomerLanguage: 'fr',
            suggestionDismissed: true,
          },
          messages: [],
          onChanged: vi.fn(),
        }),
      { wrapper }
    )
    expect(result.current.showSuggestionBanner).toBe(false)
  })

  it('does not suggest when detection was inconclusive ("und")', async () => {
    const { result } = renderHook(
      () =>
        useInboxTranslation({
          enabledFlag: true,
          conversationId,
          translationState: {
            enabled: false,
            detectedCustomerLanguage: 'und',
            suggestionDismissed: false,
          },
          messages: [],
          onChanged: vi.fn(),
        }),
      { wrapper }
    )
    // Give the teammate-language query a chance to settle — the banner should
    // still read false, not just "not yet true".
    await waitFor(() => expect(result.current.detectedLanguageLabel).toBe(''))
    expect(result.current.showSuggestionBanner).toBe(false)
  })
})

describe('useInboxTranslation — activation actions', () => {
  it('dismissSuggestion calls the dismiss fn and onChanged', async () => {
    const onChanged = vi.fn()
    const { result } = renderHook(
      () =>
        useInboxTranslation({
          enabledFlag: true,
          conversationId,
          translationState: {
            enabled: false,
            detectedCustomerLanguage: 'fr',
            suggestionDismissed: false,
          },
          messages: [],
          onChanged,
        }),
      { wrapper }
    )
    act(() => result.current.dismissSuggestion())
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(hoisted.dismissInboxTranslationSuggestionFn).toHaveBeenCalledWith({
      data: { conversationId },
    })
  })

  it('activateFromSuggestion turns the toggle on', async () => {
    const onChanged = vi.fn()
    const { result } = renderHook(
      () =>
        useInboxTranslation({
          enabledFlag: true,
          conversationId,
          translationState: {
            enabled: false,
            detectedCustomerLanguage: 'fr',
            suggestionDismissed: false,
          },
          messages: [],
          onChanged,
        }),
      { wrapper }
    )
    act(() => result.current.activateFromSuggestion())
    await waitFor(() =>
      expect(hoisted.setInboxTranslationEnabledFn).toHaveBeenCalledWith({
        data: { conversationId, enabled: true },
      })
    )
  })

  it('toggleEnabled flips the current state', async () => {
    const { result } = renderHook(
      () =>
        useInboxTranslation({
          enabledFlag: true,
          conversationId,
          translationState: {
            enabled: true,
            detectedCustomerLanguage: 'fr',
            suggestionDismissed: false,
          },
          messages: [],
          onChanged: vi.fn(),
        }),
      { wrapper }
    )
    act(() => result.current.toggleEnabled())
    await waitFor(() =>
      expect(hoisted.setInboxTranslationEnabledFn).toHaveBeenCalledWith({
        data: { conversationId, enabled: false },
      })
    )
  })
})

describe('useInboxTranslation — translationFor (per-message display)', () => {
  it('returns undefined when translation is not enabled for the conversation', () => {
    const { result } = renderHook(
      () =>
        useInboxTranslation({
          enabledFlag: true,
          conversationId,
          translationState: {
            enabled: false,
            detectedCustomerLanguage: 'fr',
            suggestionDismissed: false,
          },
          messages: [visitorMessage()],
          onChanged: vi.fn(),
        }),
      { wrapper }
    )
    expect(result.current.translationFor(visitorMessage())).toBeUndefined()
  })

  it('returns undefined for an internal note', () => {
    const { result } = renderHook(
      () =>
        useInboxTranslation({
          enabledFlag: true,
          conversationId,
          translationState: {
            enabled: true,
            detectedCustomerLanguage: 'fr',
            suggestionDismissed: false,
          },
          messages: [],
          onChanged: vi.fn(),
        }),
      { wrapper }
    )
    expect(result.current.translationFor(visitorMessage({ isInternal: true }))).toBeUndefined()
  })

  it('asks for every message with words, with or without formatting', async () => {
    const doc = (...content: unknown[]) => ({ type: 'doc', content }) as never
    const says = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
    const message = (id: string, over: Partial<AgentConversationMessageDTO>) =>
      visitorMessage({ id: id as AgentConversationMessageDTO['id'], ...over })
    renderHook(
      () =>
        useInboxTranslation({
          enabledFlag: true,
          conversationId,
          translationState: {
            enabled: true,
            detectedCustomerLanguage: 'fr',
            suggestionDismissed: false,
          },
          messages: [
            message('plain', {}),
            message('composed', { contentJson: doc(says('Bonjour')) }),
            message('listed', {
              contentJson: doc({
                type: 'bulletList',
                content: [{ type: 'listItem', content: [says('Bonjour')] }],
              }),
            }),
            message('embedded', {
              contentJson: doc(says('Bonjour'), { type: 'quackbackEmbed', attrs: {} }),
            }),
            message('wordless', { content: '👍 100' }),
          ],
          onChanged: vi.fn(),
        }),
      { wrapper }
    )
    await waitFor(() =>
      expect(hoisted.translateConversationMessagesFn).toHaveBeenCalledWith({
        data: { conversationId, messageIds: ['plain', 'composed', 'listed'] },
      })
    )
  })

  it('asks for a long thread in the parts the server takes', async () => {
    hoisted.translateConversationMessagesFn.mockImplementation(
      async ({ data }: { data: { messageIds: string[] } }) => ({
        translations: Object.fromEntries(
          data.messageIds.map((id) => [id, { content: `en ${id}`, sourceLocale: 'fr' }])
        ),
        overAllowance: false,
      })
    )
    const messages = Array.from({ length: 51 }, (_, i) =>
      visitorMessage({ id: `conversation_msg_${i}` as AgentConversationMessageDTO['id'] })
    )
    const { result } = renderHook(
      () =>
        useInboxTranslation({
          enabledFlag: true,
          conversationId,
          translationState: {
            enabled: true,
            detectedCustomerLanguage: 'fr',
            suggestionDismissed: false,
          },
          messages,
          onChanged: vi.fn(),
        }),
      { wrapper }
    )
    await waitFor(() =>
      expect(result.current.translationFor(messages[50])?.translatedContent).toBe(
        'en conversation_msg_50'
      )
    )
    expect(result.current.translationFor(messages[0])).toBeDefined()
    const sizes = hoisted.translateConversationMessagesFn.mock.calls.map(
      ([{ data }]) => data.messageIds.length
    )
    expect(sizes).toEqual([50, 1])
  })

  describe('a thread that changes', () => {
    const says = (id: string, over: Partial<AgentConversationMessageDTO> = {}) =>
      visitorMessage({ id: id as AgentConversationMessageDTO['id'], ...over })
    const asked = () =>
      hoisted.translateConversationMessagesFn.mock.calls.map(([{ data }]) => data.messageIds)

    async function openThread(messages: AgentConversationMessageDTO[]) {
      hoisted.translateConversationMessagesFn.mockImplementation(async ({ data }) => ({
        translations: Object.fromEntries(
          (data.messageIds as string[])
            .filter((id) => id !== 'failing')
            .map((id) => [id, { content: `en ${id}`, sourceLocale: 'fr' }])
        ),
        overAllowance: false,
      }))
      const view = renderHook(
        (shown: AgentConversationMessageDTO[]) =>
          useInboxTranslation({
            enabledFlag: true,
            conversationId,
            translationState: {
              enabled: true,
              detectedCustomerLanguage: 'fr',
              suggestionDismissed: false,
            },
            messages: shown,
            onChanged: vi.fn(),
          }),
        { wrapper, initialProps: messages }
      )
      await waitFor(() => expect(view.result.current.translationFor(messages[0]!)).toBeDefined())
      return view
    }

    it('asks only for the messages not answered yet', async () => {
      const first = [says('a'), says('failing')]
      const { result, rerender } = await openThread(first)
      const next = [...first, says('b')]
      rerender(next)
      expect(result.current.translationFor(first[0]!)).toBeDefined()
      await waitFor(() => expect(result.current.translationFor(next[2]!)).toBeDefined())
      expect(result.current.translationFor(first[0]!)).toBeDefined()
      expect(asked()).toEqual([
        ['a', 'failing'],
        ['failing', 'b'],
      ])
    })

    it('shows no translation of the text before an edit', async () => {
      const { result, rerender } = await openThread([says('a')])
      const editedAt = '2026-07-02T00:00:00.000Z'
      const wordless = says('a', { content: '12345', editedAt })
      rerender([wordless])
      expect(result.current.translationFor(wordless)).toBeUndefined()

      const edited = says('a', { content: 'Bonsoir', editedAt })
      rerender([edited])
      expect(result.current.translationFor(edited)).toBeUndefined()
      await waitFor(() => expect(result.current.translationFor(edited)).toBeDefined())
      expect(asked()).toEqual([['a'], ['a']])
    })
  })

  it('resolves an incoming visitor message once the fetched translation lands', async () => {
    const message = visitorMessage()
    hoisted.translateConversationMessagesFn.mockResolvedValue({
      translations: { [message.id]: { content: 'Hello', sourceLocale: 'fr' } },
      overAllowance: false,
    })
    const { result } = renderHook(
      () =>
        useInboxTranslation({
          enabledFlag: true,
          conversationId,
          translationState: {
            enabled: true,
            detectedCustomerLanguage: 'fr',
            suggestionDismissed: false,
          },
          messages: [message],
          onChanged: vi.fn(),
        }),
      { wrapper }
    )

    await waitFor(() => expect(result.current.translationFor(message)).toBeDefined())
    const display = result.current.translationFor(message)!
    expect(display.label).toBe('Translated from French')
    expect(display.translatedContent).toBe('Hello')
    expect(display.originalContent).toBeNull()
    expect(display.showingOriginal).toBe(false)
  })

  it('toggling a message flips showingOriginal for just that message', async () => {
    const message = visitorMessage()
    hoisted.translateConversationMessagesFn.mockResolvedValue({
      translations: { [message.id]: { content: 'Hello', sourceLocale: 'fr' } },
      overAllowance: false,
    })
    const { result, rerender } = renderHook(
      () =>
        useInboxTranslation({
          enabledFlag: true,
          conversationId,
          translationState: {
            enabled: true,
            detectedCustomerLanguage: 'fr',
            suggestionDismissed: false,
          },
          messages: [message],
          onChanged: vi.fn(),
        }),
      { wrapper }
    )
    await waitFor(() => expect(result.current.translationFor(message)).toBeDefined())

    act(() => result.current.translationFor(message)!.onToggleOriginal())
    rerender()

    expect(result.current.translationFor(message)!.showingOriginal).toBe(true)
  })

  it('resolves an outgoing translated reply from translatedFrom without a fetch', () => {
    const message = agentMessage({
      translatedFrom: { originalContent: 'Hi there', sourceLocale: 'en', targetLocale: 'fr' },
    })
    const { result } = renderHook(
      () =>
        useInboxTranslation({
          enabledFlag: true,
          conversationId,
          translationState: {
            enabled: true,
            detectedCustomerLanguage: 'fr',
            suggestionDismissed: false,
          },
          messages: [message],
          onChanged: vi.fn(),
        }),
      { wrapper }
    )

    const display = result.current.translationFor(message)!
    expect(display.label).toBe('Translated to French')
    expect(display.translatedContent).toBeNull()
    expect(display.originalContent).toBe('Hi there')
    expect(hoisted.translateConversationMessagesFn).not.toHaveBeenCalled()
  })

  it('offers the original of a rich workflow message even with translation off', () => {
    const message = agentMessage({
      contentJson: { type: 'doc', content: [{ type: 'paragraph' }] },
      translatedFrom: {
        originalContent: 'How can we help?\n[Billing]',
        sourceLocale: 'en',
        targetLocale: 'fr',
      },
    })
    const { result } = renderHook(
      () =>
        useInboxTranslation({
          enabledFlag: true,
          conversationId,
          translationState: {
            enabled: false,
            detectedCustomerLanguage: null,
            suggestionDismissed: false,
          },
          messages: [message],
          onChanged: vi.fn(),
        }),
      { wrapper }
    )

    const display = result.current.translationFor(message)!
    expect(display.label).toBe('Translated to French')
    expect(display.originalContent).toBe('How can we help?\n[Billing]')
  })

  it('returns undefined for an untranslated outgoing reply', () => {
    const { result } = renderHook(
      () =>
        useInboxTranslation({
          enabledFlag: true,
          conversationId,
          translationState: {
            enabled: true,
            detectedCustomerLanguage: 'fr',
            suggestionDismissed: false,
          },
          messages: [],
          onChanged: vi.fn(),
        }),
      { wrapper }
    )
    expect(result.current.translationFor(agentMessage())).toBeUndefined()
  })
})

describe('useInboxTranslation over the AI allowance', () => {
  function germanWrapper({ children }: { children: ReactNode }) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return (
      <IntlProvider locale="de" messages={de}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </IntlProvider>
    )
  }

  const activeState = { enabled: true, detectedCustomerLanguage: 'fr', suggestionDismissed: false }

  it('keeps showing translations and adds a localised notice', async () => {
    const message = visitorMessage()
    hoisted.translateConversationMessagesFn.mockResolvedValue({
      translations: { [message.id]: { content: 'Hello', sourceLocale: 'fr' } },
      overAllowance: true,
    })
    const { result } = renderHook(
      () =>
        useInboxTranslation({
          enabledFlag: true,
          conversationId,
          translationState: activeState,
          messages: [message],
          onChanged: vi.fn(),
        }),
      { wrapper: germanWrapper }
    )

    await waitFor(() => expect(result.current.overAllowanceNotice).not.toBeNull())
    expect(result.current.overAllowanceNotice).toBe(
      'Die KI-Nutzung für diesen Zeitraum ist aufgebraucht. Die Übersetzung läuft weiter. Upgrade deinen Tarif für mehr.'
    )
    expect(result.current.translationFor(message)?.translatedContent).toBe('Hello')
  })

  it('shows no notice while allowance remains', async () => {
    const message = visitorMessage()
    hoisted.translateConversationMessagesFn.mockResolvedValue({
      translations: { [message.id]: { content: 'Hello', sourceLocale: 'fr' } },
      overAllowance: false,
    })
    const { result } = renderHook(
      () =>
        useInboxTranslation({
          enabledFlag: true,
          conversationId,
          translationState: activeState,
          messages: [message],
          onChanged: vi.fn(),
        }),
      { wrapper: germanWrapper }
    )
    await waitFor(() => expect(result.current.translationFor(message)).toBeDefined())
    expect(result.current.overAllowanceNotice).toBeNull()
  })
})
