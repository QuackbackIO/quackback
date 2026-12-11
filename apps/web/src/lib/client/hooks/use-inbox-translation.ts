/**
 * Client-side glue for P2-D.1 two-way inbox translation, extracted out of
 * AgentConversationThread the same way typing/attachments/Copilot-insert
 * already are: activation state (banner suggest/dismiss/toggle) plus the
 * lazy, per-visible-message translation fetch for incoming customer
 * messages. Outgoing translated replies need no fetch — the teammate's
 * original already rides along on `message.translatedFrom` from the thread
 * load.
 */
import { useIntl } from 'react-intl'
import { useCallback, useMemo, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { ConversationId } from '@quackback/ids'
import {
  translateConversationMessagesFn,
  setInboxTranslationEnabledFn,
  dismissInboxTranslationSuggestionFn,
} from '@/lib/server/functions/conversation'
import { conversationPanelQueries } from '@/lib/client/queries/conversation-panels'
import type {
  AgentConversationMessageDTO,
  ConversationTranslationStateDTO,
} from '@/lib/shared/conversation/types'
import {
  isTranslatable,
  UNDETERMINED_LANGUAGE,
  type MessageTranslationDisplay,
} from '@/lib/shared/conversation/translation'

/** Human language name from a BCP-47 tag, e.g. "fr" -> "French". Falls back
 *  to the raw tag when Intl can't resolve it (unrecognized/malformed tag). */
export function languageDisplayName(tag: string, locale = 'en'): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(tag) ?? tag
  } catch {
    return tag
  }
}

/** Primary BCP-47 subtag, lowercased — mirrors the server's comparison so the
 *  banner's "differs from your language" check can never disagree with the
 *  server's own same-language skip. */
function primarySubtag(tag: string | null | undefined): string | null {
  if (!tag) return null
  const primary = tag.trim().split('-')[0]
  return primary ? primary.toLowerCase() : null
}

/** How many messages the server takes at once. */
const TRANSLATE_BATCH = 50

type MessageTranslations = Awaited<ReturnType<typeof translateConversationMessagesFn>>

type MessageVersion = Pick<AgentConversationMessageDTO, 'id' | 'editedAt'>

/** A translation is of one version of a message's text. */
function versionKey({ id, editedAt }: MessageVersion): string {
  return `${id}:${editedAt ?? ''}`
}

/** The translations of `messages` by {@link versionKey}, asking for those not in `known`. */
async function fetchTranslations(
  conversationId: ConversationId,
  messages: MessageVersion[],
  known: MessageTranslations[]
): Promise<MessageTranslations> {
  const answered = Object.assign({}, ...known.map((k) => k.translations))
  const all: MessageTranslations = { translations: {}, overAllowance: false }
  const missing: MessageVersion[] = []
  for (const message of messages) {
    const key = versionKey(message)
    if (key in answered) all.translations[key] = answered[key]
    else missing.push(message)
  }
  if (missing.length === 0) all.overAllowance = known.at(-1)?.overAllowance ?? false
  for (let i = 0; i < missing.length; i += TRANSLATE_BATCH) {
    const batch = missing.slice(i, i + TRANSLATE_BATCH)
    const part = await translateConversationMessagesFn({
      data: { conversationId, messageIds: batch.map((m) => m.id) },
    })
    for (const message of batch) {
      const translation = part.translations[message.id]
      if (translation) all.translations[versionKey(message)] = translation
    }
    all.overAllowance ||= part.overAllowance
  }
  return all
}

export interface UseInboxTranslationOptions {
  enabledFlag: boolean
  conversationId: ConversationId
  translationState: ConversationTranslationStateDTO | null | undefined
  messages: AgentConversationMessageDTO[]
  /** Called after a toggle/dismiss mutation succeeds, so the caller can
   *  refresh the thread + inbox the same way other triage controls do. */
  onChanged: () => void
}

export interface UseInboxTranslationResult {
  /** Whether the dismissible "This customer writes in X" banner should render. */
  showSuggestionBanner: boolean
  detectedLanguageLabel: string
  dismissSuggestion: () => void
  activateFromSuggestion: () => void
  /** Manual toggle (header / detail panel). */
  enabled: boolean
  toggleEnabled: () => void
  togglePending: boolean
  /** Resolve the translation display for one message, or undefined when
   *  translation doesn't apply (inactive, a note, or —
   *  for an incoming message — not translated yet). */
  translationFor: (message: AgentConversationMessageDTO) => MessageTranslationDisplay | undefined
  /** One-line notice when translation is running past the AI allowance
   *  (it keeps working and counting); null otherwise. */
  overAllowanceNotice: string | null
}

export function useInboxTranslation({
  enabledFlag,
  conversationId,
  translationState,
  messages,
  onChanged,
}: UseInboxTranslationOptions): UseInboxTranslationResult {
  const intl = useIntl()
  // Per-message "Show original" toggle state; keyed by message id, shared
  // across both directions (an incoming translation vs an outgoing one).
  const [showOriginalIds, setShowOriginalIds] = useState<ReadonlySet<string>>(() => new Set())

  // `undefined` until it loads.
  const { data: myLanguage, isPending: languagePending } = useQuery({
    ...conversationPanelQueries.languagePreference(),
    enabled: enabledFlag,
  })
  // The server translates no others.
  const visitorMessages = useMemo(
    () =>
      messages
        .filter((m) => m.senderType === 'visitor' && !m.isInternal && isTranslatable(m))
        .map(({ id, editedAt }) => ({ id, editedAt })),
    [messages]
  )

  const queryClient = useQueryClient()
  const translationsKey = ['conversation', conversationId, 'inbox-translations', myLanguage ?? null]
  const translationsQuery = useQuery({
    queryKey: [...translationsKey, visitorMessages],
    queryFn: () =>
      fetchTranslations(
        conversationId,
        visitorMessages,
        queryClient
          .getQueriesData<MessageTranslations>({ queryKey: translationsKey })
          .flatMap(([, data]) => data ?? [])
      ),
    // A new message leaves the ones already translated as they are.
    placeholderData: keepPreviousData,
    enabled:
      enabledFlag && !languagePending && !!translationState?.enabled && visitorMessages.length > 0,
    staleTime: 60_000,
  })

  const toggleMutation = useMutation({
    mutationFn: (next: boolean) =>
      setInboxTranslationEnabledFn({ data: { conversationId, enabled: next } }),
    onSuccess: onChanged,
    onError: () =>
      toast.error(
        intl.formatMessage({
          id: 'admin.inbox.useInboxTranslation.failedToUpdateTranslation',
          defaultMessage: 'Failed to update translation',
        })
      ),
  })

  const dismissMutation = useMutation({
    mutationFn: () => dismissInboxTranslationSuggestionFn({ data: { conversationId } }),
    onSuccess: onChanged,
    onError: () =>
      toast.error(
        intl.formatMessage({
          id: 'admin.inbox.useInboxTranslation.failedToDismissSuggestion',
          defaultMessage: 'Failed to dismiss suggestion',
        })
      ),
  })

  const detected = translationState?.detectedCustomerLanguage ?? null
  // UNDETERMINED_LANGUAGE ('und') means detection ran but couldn't identify a
  // language — that's not a real language to suggest translating from or to
  // display a name for.
  const hasRealDetectedLanguage = !!detected && detected !== UNDETERMINED_LANGUAGE
  const detectedForDisplay = hasRealDetectedLanguage ? detected : null
  const showSuggestionBanner =
    enabledFlag &&
    !!translationState &&
    !translationState.enabled &&
    !translationState.suggestionDismissed &&
    hasRealDetectedLanguage &&
    // Wait for the teammate's own preference to actually load — showing the
    // banner while it's still `undefined` would flash on and then off again
    // for a teammate who turns out to share the customer's language.
    myLanguage !== undefined &&
    primarySubtag(detected) !== primarySubtag(myLanguage)

  const toggleOriginal = useCallback((messageId: string) => {
    setShowOriginalIds((prev) => {
      const next = new Set(prev)
      if (next.has(messageId)) next.delete(messageId)
      else next.add(messageId)
      return next
    })
  }, [])

  const translationFor = useCallback(
    (message: AgentConversationMessageDTO): MessageTranslationDisplay | undefined => {
      if (!enabledFlag || message.isInternal) return undefined
      const showingOriginal = showOriginalIds.has(message.id)
      const onToggleOriginal = () => toggleOriginal(message.id)

      // A message sent translated (a teammate's reply, or a workflow message
      // in the customer's language) always offers its original, whether or
      // not translation is on for the conversation now.
      if (message.senderType === 'agent' && message.translatedFrom) {
        return {
          label: intl.formatMessage(
            {
              id: 'admin.inbox.translation.translatedTo',
              defaultMessage: 'Translated to {language}',
            },
            { language: languageDisplayName(message.translatedFrom.targetLocale, intl.locale) }
          ),
          translatedContent: null,
          originalContent: message.translatedFrom.originalContent,
          showingOriginal,
          onToggleOriginal,
        }
      }
      if (!translationState?.enabled) return undefined

      if (message.senderType === 'visitor') {
        const fetched = translationsQuery.data?.translations[versionKey(message)]
        if (!fetched) return undefined
        return {
          label: intl.formatMessage(
            {
              id: 'admin.inbox.translation.translatedFrom',
              defaultMessage: 'Translated from {language}',
            },
            {
              language: languageDisplayName(
                fetched.sourceLocale ?? detectedForDisplay ?? '',
                intl.locale
              ),
            }
          ),
          translatedContent: fetched.content,
          originalContent: null,
          showingOriginal,
          onToggleOriginal,
        }
      }
      return undefined
    },
    [
      enabledFlag,
      translationState?.enabled,
      showOriginalIds,
      translationsQuery.data,
      detectedForDisplay,
      toggleOriginal,
      intl,
    ]
  )

  const overAllowanceNotice =
    enabledFlag && translationState?.enabled && translationsQuery.data?.overAllowance
      ? intl.formatMessage({
          id: 'admin.inbox.translationOverAllowance',
          defaultMessage:
            'AI usage for this period is used up. Translation keeps working. Upgrade your plan for more.',
        })
      : null

  return {
    overAllowanceNotice,
    showSuggestionBanner,
    detectedLanguageLabel: detectedForDisplay
      ? languageDisplayName(detectedForDisplay, intl.locale)
      : '',
    dismissSuggestion: () => dismissMutation.mutate(),
    activateFromSuggestion: () => toggleMutation.mutate(true),
    enabled: translationState?.enabled ?? false,
    toggleEnabled: () => toggleMutation.mutate(!(translationState?.enabled ?? false)),
    togglePending: toggleMutation.isPending || dismissMutation.isPending,
    translationFor,
  }
}
