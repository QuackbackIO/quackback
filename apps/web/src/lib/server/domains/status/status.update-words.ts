/**
 * The message the incident page suggests when someone picks another status.
 * It becomes public once posted, so, like a monitor's own posts
 * (`status.monitor-words.ts`), it is written in the workspace's main
 * language and not in the language of the teammate posting it.
 */
import { createIntl } from 'react-intl'
import { db, settings } from '@/lib/server/db'
import { logger } from '@/lib/server/logger'
import { mainLanguageOfRow } from '@/lib/server/domains/settings/main-language'
import { DEFAULT_LOCALE, loadMessages, type SupportedLocale } from '@/lib/shared/i18n'

const log = logger.child({ component: 'status-update-words' })

/** Suggested messages by status. A status with none starts the message empty. */
export type SuggestedUpdates = Partial<Record<string, string>>

export async function suggestedUpdatesIn(locale: SupportedLocale): Promise<SuggestedUpdates> {
  const intl = createIntl({ locale, messages: await loadMessages(locale), onError: () => {} })
  return {
    identified: intl.formatMessage({
      id: 'status.update.public.identified',
      defaultMessage: 'We have found the cause and are working on a fix.',
    }),
    monitoring: intl.formatMessage({
      id: 'status.update.public.monitoring',
      defaultMessage: 'A fix is in place and we are watching the results.',
    }),
    resolved: intl.formatMessage({
      id: 'status.update.public.resolved',
      defaultMessage: 'This incident has been resolved.',
    }),
    in_progress: intl.formatMessage({
      id: 'status.update.public.inProgress',
      defaultMessage: 'This scheduled maintenance is now in progress.',
    }),
    verifying: intl.formatMessage({
      id: 'status.update.public.verifying',
      defaultMessage: 'The maintenance work is done and we are checking that everything works.',
    }),
    completed: intl.formatMessage({
      id: 'status.update.public.completed',
      defaultMessage: 'This scheduled maintenance is complete.',
    }),
  }
}

/** In the workspace's main language; English when it cannot be read. */
export async function suggestedUpdates(): Promise<SuggestedUpdates> {
  try {
    const [row] = await db
      .select({
        languageConfig: settings.languageConfig,
        helpCenterConfig: settings.helpCenterConfig,
      })
      .from(settings)
      .limit(1)
    return await suggestedUpdatesIn(row ? mainLanguageOfRow(row) : DEFAULT_LOCALE)
  } catch (err) {
    log.warn({ err }, 'main language unreadable; suggesting updates in English')
    return suggestedUpdatesIn(DEFAULT_LOCALE)
  }
}
