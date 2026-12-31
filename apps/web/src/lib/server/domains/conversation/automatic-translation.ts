/**
 * Automatic conversation translation: while the Conversations switch is on,
 * a conversation whose customer writes in one of the workspace's other
 * supported languages is translated without a teammate turning it on.
 *
 * Worked out when a conversation is read and never stored, so a change of
 * the switch or the languages applies to every conversation at once. A
 * teammate who turned translation off, or dismissed the offer, keeps it off.
 */
import type { Conversation } from '@/lib/server/db'
import {
  getTranslatedLanguages,
  type SupportedLanguages,
} from '@/lib/server/domains/settings/supported-languages'
import {
  conversationsTranslateWith,
  isOtherSupportedLanguage,
} from '@/lib/server/translation/customer-language'
import { UNDETERMINED_LANGUAGE } from '@/lib/shared/conversation/translation'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'automatic-translation' })

/**
 * The languages conversations are translated between, or null while
 * automatic translation is off or has no model. Null when the settings
 * cannot be read, so reading and sending never fail on it.
 */
export async function automaticTranslationLanguages(): Promise<SupportedLanguages | null> {
  try {
    if (!(await conversationsTranslateWith('inboxTranslation'))) return null
    return await getTranslatedLanguages()
  } catch (err) {
    log.warn({ err }, 'automatic translation settings unreadable')
    return null
  }
}

/**
 * Whether a conversation is translated: a teammate turned it on, or it is
 * automatic for the customer's language.
 */
export function isTranslated(
  row: Partial<
    Pick<Conversation, 'translationEnabled' | 'detectedCustomerLanguage' | 'translationDismissedAt'>
  >,
  languages: SupportedLanguages | null
): boolean {
  if (row.translationEnabled) return true
  const detected = row.detectedCustomerLanguage
  if (!languages || row.translationDismissedAt) return false
  if (!detected || detected === UNDETERMINED_LANGUAGE) return false
  return isOtherSupportedLanguage(detected, languages)
}
