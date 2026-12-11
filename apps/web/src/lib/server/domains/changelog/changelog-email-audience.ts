/**
 * Who a changelog announcement would be emailed to, counted by the language
 * each email is written in, for the editor before publishing. It reads the
 * same recipient chain as the send (changelogAudienceOf) and the same
 * language order as each email (recipientLocalesBatch), so the counts are
 * the send.
 */
import type { ChangelogId, PrincipalId } from '@quackback/ids'
import { buildEventActor } from '@/lib/server/events/dispatch'
import { changelogAudienceOf } from '@/lib/server/events/targets'
import { recipientLocalesBatch } from '@/lib/server/email/email-locale'
import { isFeatureEnabled } from '@/lib/server/domains/settings/settings.service'
import { getSupportedLanguages } from '@/lib/server/domains/settings/supported-languages'
import {
  changelogOffersLanguage,
  getChangelogSource,
  listChangelogTranslations,
} from './changelog-translations.service'

export interface ChangelogEmailLanguageCount {
  locale: string
  count: number
  /** False when these readers get the entry's own text, in `ownLocale`. */
  hasVersion: boolean
}

export interface ChangelogEmailAudience {
  total: number
  ownLocale: string
  languages: ChangelogEmailLanguageCount[]
}

export async function previewChangelogEmailAudience(
  id: ChangelogId,
  publisher: PrincipalId,
  opts: { segmentIds?: readonly string[] } = {}
): Promise<ChangelogEmailAudience | null> {
  const source = await getChangelogSource(id)
  if (!source) return null
  if (!(await isFeatureEnabled('changelog'))) {
    return { total: 0, ownLocale: source.locale, languages: [] }
  }
  const [{ emailRecipients }, supported, versions] = await Promise.all([
    changelogAudienceOf(id, buildEventActor({ principalId: publisher }), opts),
    getSupportedLanguages(),
    listChangelogTranslations(id),
  ])
  const published = new Set(versions.filter((v) => v.status === 'published').map((v) => v.locale))
  const locales = await recipientLocalesBatch(emailRecipients.map((r) => r.subscriber.principalId))
  const counts = new Map<string, number>()
  for (const recipient of emailRecipients) {
    const locale = locales.get(recipient.subscriber.principalId) ?? supported.defaultLanguage
    counts.set(locale, (counts.get(locale) ?? 0) + 1)
  }
  const languages = [...counts.entries()]
    .map(([locale, count]) => ({
      locale,
      count,
      hasVersion:
        locale === source.locale ||
        (published.has(locale) && changelogOffersLanguage(supported, locale)),
    }))
    .sort((a, b) => b.count - a.count || a.locale.localeCompare(b.locale))
  return { total: emailRecipients.length, ownLocale: source.locale, languages }
}
