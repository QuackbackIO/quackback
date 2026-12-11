/**
 * The customer's language when a workflow sends a message: the language a
 * translated workflow message is written in.
 *
 * The first of these wins:
 * 1. the language the person chose (Preferences, or the API's override);
 * 2. the language detected from the conversation's messages, when detection
 *    reached an answer. Detection names only a language ("zh", "pt"), so when
 *    the visitor's Messenger language or sign-in language is a variant of it
 *    ("zh-tw", "pt-br"), that variant is used: it says which script or
 *    variant to write;
 * 3. detection run now, when the visitor has written enough to read and it
 *    has not run yet (bounded by a short deadline, so a run never waits long);
 * 4. the interface language of the Messenger or portal the visitor started
 *    the conversation from;
 * 5. the language detected at the person's latest sign-in or widget identify;
 * 6. the main language, which means no translation.
 *
 * Messages are written in the main language, so a target that is the main
 * language (any variant of it) needs no translation. Only the workspace's
 * supported languages are translated into.
 */
import type { ConversationId } from '@quackback/ids'
import {
  db,
  eq,
  and,
  isNull,
  conversations,
  conversationMessages,
  principal,
  user,
  type Conversation,
} from '@/lib/server/db'
import { translationModelFor } from '@/lib/server/domains/ai/translate-call'
import { getLanguageConfig } from '@/lib/server/domains/settings/settings.service'
import { DEFAULT_LANGUAGE_CONFIG } from '@/lib/server/domains/settings/settings.types'
import { getTranslatedLanguages } from '@/lib/server/domains/settings/supported-languages'
import { normalizeLocale } from '@/lib/shared/i18n'
import { detectedLanguageVariant, sameLanguage } from '@/lib/shared/content-language'
import { UNDETERMINED_LANGUAGE } from '@/lib/shared/conversation/translation'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'workflow-translation-language' })

/** Detection runs on at least this much of the visitor's own writing. */
export const MIN_DETECTION_CHARS = 16
/** How long a send waits for detection before moving on down the order. */
export const DETECTION_DEADLINE_MS = 3_000

export type CustomerLanguageSource =
  'chosen' | 'conversation' | 'visitor_locale' | 'person_detected' | 'main'

export interface CustomerLanguageFacts {
  /** The person's chosen language. */
  chosen: string | null
  /** The conversation's detected language (`'und'` when detection found none). */
  conversationDetected: string | null
  visitorLocale: string | null
  /** The language detected at the person's latest sign-in or identify. */
  personDetected: string | null
  mainLanguage: string
  /** The workspace's other supported languages. */
  extraLanguages: readonly string[]
}

export interface CustomerLanguage {
  /** The language to send in. */
  locale: string
  source: CustomerLanguageSource
  /** The language messages are written in. */
  mainLanguage: string
  /** False when the customer's language is the main language, or not supported. */
  translate: boolean
}

/**
 * Whether workflow messages are translated now: the Conversations switch is
 * on and workflow translation has a model. A run copies the answer when it
 * starts. False when the settings cannot be read, so a run always starts.
 */
export async function workflowMessagesTranslate(): Promise<boolean> {
  try {
    if (!translationModelFor('workflowTranslation')) return false
    return (await getLanguageConfig()).translateConversations
  } catch (err) {
    log.warn({ err }, 'workflow translation settings unreadable; sending the originals')
    return false
  }
}

/** A primary language subtag (ISO 639): two or three letters, such as "it" or "fil". */
const LANGUAGE_SUBTAG = /^[a-z]{2,3}$/

/** The conversation's detected language when it is a language subtag; detection
 *  reads the visitor's own words, so anything else is not used. */
function detectedLanguageOf(value: string | null): string | null {
  const tag = value?.trim().toLowerCase()
  if (!tag || tag === UNDETERMINED_LANGUAGE || !LANGUAGE_SUBTAG.test(tag)) return null
  return tag
}

/** Steps 1, 2, 4, 5 and 6 of the order, from facts already read. */
export function customerLanguageOf(facts: CustomerLanguageFacts): CustomerLanguage {
  const chosen = facts.chosen ? normalizeLocale(facts.chosen) : null
  const visitorLocale = facts.visitorLocale ? normalizeLocale(facts.visitorLocale) : null
  const personDetected = facts.personDetected ? normalizeLocale(facts.personDetected) : null
  const detected = detectedLanguageOf(facts.conversationDetected)
  // A known variant of the detected language says which script or variant to
  // write, so a Traditional Chinese reader is not sent Simplified Chinese, and
  // one visitor's sends share one cached translation before and after detection.
  const conversationDetected = detected
    ? detectedLanguageVariant(detected, [chosen, visitorLocale, personDetected])
    : null
  const steps: Array<[CustomerLanguageSource, string | null]> = [
    ['chosen', chosen],
    // Detection answers any language the model can name, not only the
    // product's own: the message is translated, not the interface.
    ['conversation', conversationDetected],
    ['visitor_locale', visitorLocale],
    ['person_detected', personDetected],
  ]
  for (const [source, locale] of steps) {
    if (locale) {
      return {
        locale,
        source,
        mainLanguage: facts.mainLanguage,
        translate:
          !sameLanguage(locale, facts.mainLanguage) &&
          facts.extraLanguages.some((extra) => sameLanguage(locale, extra)),
      }
    }
  }
  return {
    locale: facts.mainLanguage,
    source: 'main',
    mainLanguage: facts.mainLanguage,
    translate: false,
  }
}

async function visitorWritingLength(conversationId: ConversationId): Promise<number> {
  const rows = await db
    .select({ content: conversationMessages.content })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.senderType, 'visitor'),
        eq(conversationMessages.isInternal, false),
        isNull(conversationMessages.deletedAt)
      )
    )
    .limit(20)
  return rows.reduce((n, r) => n + (r.content ?? '').trim().length, 0)
}

/** Detect now, or give up at the deadline. Detection keeps running and stores its answer. */
async function detectWithin(
  conversation: Conversation,
  deadlineMs: number
): Promise<string | null> {
  const { maybeDetectCustomerLanguage } =
    await import('@/lib/server/domains/conversation/conversation-translation.service')
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), deadlineMs)
  })
  try {
    const detected = await Promise.race([
      maybeDetectCustomerLanguage(conversation).then((c) => c.detectedCustomerLanguage),
      deadline,
    ])
    return detected ?? null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The customer's language for a workflow message in this conversation, read
 * at send time. Never throws: anything unreadable moves on down the order,
 * and the main language (no translation) is the floor.
 */
export async function resolveCustomerLanguage(
  conversationId: ConversationId,
  opts: { detectionDeadlineMs?: number } = {}
): Promise<CustomerLanguage> {
  let mainLanguage = DEFAULT_LANGUAGE_CONFIG.mainLanguage
  try {
    const { defaultLanguage, extra: extraLanguages } = await getTranslatedLanguages()
    mainLanguage = defaultLanguage
    const [row] = await db
      .select({
        conversation: conversations,
        chosen: user.preferredLanguage,
        personDetected: user.detectedLocale,
      })
      .from(conversations)
      .leftJoin(principal, eq(principal.id, conversations.visitorPrincipalId))
      .leftJoin(user, eq(user.id, principal.userId))
      .where(eq(conversations.id, conversationId))
      .limit(1)
    if (!row) return customerLanguageOf(emptyFacts(mainLanguage))

    const facts: CustomerLanguageFacts = {
      chosen: row.chosen ?? null,
      conversationDetected: row.conversation.detectedCustomerLanguage,
      visitorLocale: row.conversation.visitorLocale,
      personDetected: row.personDetected ?? null,
      mainLanguage,
      extraLanguages,
    }
    const known = customerLanguageOf(facts)
    if (known.source === 'chosen' || known.source === 'conversation') return known

    // Step 3: detection has not run yet (an inconclusive run stored 'und').
    if (
      facts.conversationDetected === null &&
      (await visitorWritingLength(conversationId)) >= MIN_DETECTION_CHARS
    ) {
      const detected = await detectWithin(
        row.conversation,
        opts.detectionDeadlineMs ?? DETECTION_DEADLINE_MS
      )
      if (detected) return customerLanguageOf({ ...facts, conversationDetected: detected })
    }
    return known
  } catch (err) {
    log.warn({ err, conversation_id: conversationId }, "customer's language unreadable")
    return customerLanguageOf(emptyFacts(mainLanguage))
  }
}

function emptyFacts(mainLanguage: string): CustomerLanguageFacts {
  return {
    chosen: null,
    conversationDetected: null,
    visitorLocale: null,
    personDetected: null,
    mainLanguage,
    extraLanguages: [],
  }
}
