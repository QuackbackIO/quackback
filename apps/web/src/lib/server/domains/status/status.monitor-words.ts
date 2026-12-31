/**
 * The words a monitor posts on the public status page with no person
 * writing them: the default title and holding line of a Not posted
 * incident, the update when the issue returns, and the update that resolves
 * it on recovery. They are the workspace's content, so they are written in
 * its main language (`main-language.ts`), not in the language of whoever,
 * or whatever process, made the post. English is the fallback.
 *
 * The main language is read through the caller's transaction when there is
 * one, so a monitor path inside a transaction never reaches for another
 * connection.
 */
import { createIntl, type IntlShape } from 'react-intl'
import { db, settings, type Transaction } from '@/lib/server/db'
import { logger } from '@/lib/server/logger'
import { mainLanguageOfRow } from '@/lib/server/domains/settings/main-language'
import { DEFAULT_LOCALE, loadMessages, type SupportedLocale } from '@/lib/shared/i18n'

const log = logger.child({ component: 'status-monitor-words' })

const ID = 'status.monitor.public'

export interface MonitorPublicWords {
  /** "<name> is down". */
  isDown(name: string): string
  /** The holding line a new incident posts with. */
  investigating(name: string): string
  /** The update when a resolved incident reopens. */
  returned(): string
  /** The update that resolves an incident when its monitor recovers. */
  recovered(name: string): string
  /** The update that resolves a group's incident when its monitors recover. */
  recoveredAll(names: readonly string[]): string
  /** The update of an incident posted after it recovered. */
  wasUnavailable(name: string, minutes: number): string
  /** The default reply to the support conversations linked to an incident, sent when it resolves. */
  linkedReply(): string
  /** Names joined into one phrase: "A, B and C". */
  list(names: readonly string[]): string
  /** The update when another monitor in the group joins a posted incident. */
  alsoAffecting(names: readonly string[]): string
  /** The line naming monitors of a group incident that recovered before it posted. */
  alreadyRecovered(names: readonly string[]): string
}

function wordsFrom(intl: IntlShape): MonitorPublicWords {
  return {
    isDown: (name) =>
      intl.formatMessage({ id: `${ID}.isDown`, defaultMessage: '{name} is down' }, { name }),
    investigating: (name) =>
      intl.formatMessage(
        {
          id: `${ID}.investigating`,
          defaultMessage:
            'We are investigating an issue with {name} and will share an update soon.',
        },
        { name }
      ),
    returned: () =>
      intl.formatMessage({
        id: `${ID}.returned`,
        defaultMessage: 'The issue has returned. We are investigating.',
      }),
    recovered: (name) =>
      intl.formatMessage(
        {
          id: `${ID}.recovered`,
          defaultMessage: '{name} is working normally again. This incident has been resolved.',
        },
        { name }
      ),
    wasUnavailable: (name, minutes) =>
      intl.formatMessage(
        {
          id: `${ID}.wasUnavailable`,
          defaultMessage:
            '{name} was unavailable for {minutes, plural, one {# minute} other {# minutes}} and has recovered.',
        },
        { name, minutes }
      ),
    linkedReply: () =>
      intl.formatMessage({
        id: `${ID}.linkedReply`,
        defaultMessage:
          'Thanks for your patience. The issue you reported has been fixed, and everything is working normally again. If you still see a problem, reply here and we will take another look.',
      }),
    recoveredAll: (names) =>
      intl.formatMessage(
        {
          id: `${ID}.recoveredAll`,
          defaultMessage:
            '{count, plural, one {{names} is} other {{names} are}} working normally again. This incident has been resolved.',
        },
        { names: intl.formatList(names, { type: 'conjunction' }), count: names.length }
      ),
    list: (names) => intl.formatList(names, { type: 'conjunction' }),
    alsoAffecting: (names) =>
      intl.formatMessage(
        { id: `${ID}.alsoAffecting`, defaultMessage: 'This also affects {names}.' },
        { names: intl.formatList(names, { type: 'conjunction' }) }
      ),
    alreadyRecovered: (names) =>
      intl.formatMessage(
        {
          id: `${ID}.alreadyRecovered`,
          defaultMessage:
            '{count, plural, one {{names} is} other {{names} are}} working normally again.',
        },
        { names: intl.formatList(names, { type: 'conjunction' }), count: names.length }
      ),
  }
}

/** The words in English, from the defaults. */
export const ENGLISH_MONITOR_WORDS: MonitorPublicWords = wordsFrom(
  createIntl({ locale: DEFAULT_LOCALE, messages: {}, onError: () => {} })
)

const byLocale = new Map<SupportedLocale, MonitorPublicWords>()

export async function monitorWordsIn(locale: SupportedLocale): Promise<MonitorPublicWords> {
  const cached = byLocale.get(locale)
  if (cached) return cached
  const words = wordsFrom(
    createIntl({ locale, messages: await loadMessages(locale), onError: () => {} })
  )
  byLocale.set(locale, words)
  return words
}

/**
 * The words in the workspace's main language. Inside a transaction, pass it:
 * the read runs in a savepoint there, so a settings row that cannot be read
 * gives English without spoiling the caller's transaction. A post is never
 * held back for its wording.
 */
export async function monitorPublicWords(tx?: Transaction): Promise<MonitorPublicWords> {
  const columns = {
    languageConfig: settings.languageConfig,
    helpCenterConfig: settings.helpCenterConfig,
  }
  try {
    const [row] = tx
      ? await tx.transaction((sp) => sp.select(columns).from(settings).limit(1))
      : await db.select(columns).from(settings).limit(1)
    return await monitorWordsIn(row ? mainLanguageOfRow(row) : DEFAULT_LOCALE)
  } catch (err) {
    log.warn({ err }, 'main language unreadable; monitor posts in English')
    return ENGLISH_MONITOR_WORDS
  }
}
