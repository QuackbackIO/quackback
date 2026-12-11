/** What the Languages settings page shows. */
import {
  db,
  and,
  count,
  eq,
  isNull,
  ne,
  changelogEntries,
  changelogEntryTranslations,
} from '@/lib/server/db'
import { countTranslationsToReview } from '@/lib/server/domains/help-center/help-center-translation-list'
import { glossaryTerms } from '@/lib/shared/glossary'
import {
  AUTOMATIC_TRANSLATION_KINDS,
  type LanguageSettingsView,
} from '@/lib/shared/language-settings-view'
import { heldHelpCenterLocales } from '@/lib/server/domains/plan-limits/plan-limits.locales'
import { countPostsTranslatedThisMonth } from '@/lib/server/domains/posts/post-translation.limits'
import { translationBlockedBy } from './automatic-translations'
import { readSettingsRow } from './settings.helpers'
import {
  automaticTranslationsOf,
  parseHelpCenterConfig,
  supportedLanguagesOf,
} from './settings.languages'
import { getTierLimits } from './tier-limits.service'

export async function getLanguageSettingsView(): Promise<LanguageSettingsView> {
  const row = await readSettingsRow('fresh')
  const { defaultLanguage, extra } = supportedLanguagesOf(row)
  const on = automaticTranslationsOf(row)
  const [limits, held, articles, changelog, postsTranslatedThisMonth] = await Promise.all([
    getTierLimits(),
    heldHelpCenterLocales(extra),
    countTranslationsToReview(),
    changelogDrafts(),
    on.posts ? countPostsTranslatedThisMonth() : 0,
  ])
  return {
    defaultLanguage,
    languages: extra.map((language) => ({
      language,
      toReview: {
        articles: articles.get(language) ?? 0,
        changelog: changelog.get(language) ?? 0,
      },
      held: held.includes(language),
    })),
    limit: limits.maxHelpCenterLocales,
    automatic: Object.fromEntries(
      AUTOMATIC_TRANSLATION_KINDS.map((kind) => [
        kind,
        { on: on[kind], blocked: translationBlockedBy(kind, row.cloud ?? null) },
      ])
    ) as LanguageSettingsView['automatic'],
    glossary: glossaryTerms(parseHelpCenterConfig(row).autoTranslate),
    postsTranslatedThisMonth,
  }
}

/** Changelog versions still a draft, by language. */
async function changelogDrafts(): Promise<Map<string, number>> {
  const entry = changelogEntryTranslations
  const rows = await db
    .select({ locale: entry.locale, waiting: count() })
    .from(entry)
    .innerJoin(changelogEntries, eq(changelogEntries.id, entry.changelogEntryId))
    .where(
      and(
        isNull(changelogEntries.deletedAt),
        ne(changelogEntries.locale, entry.locale),
        eq(entry.status, 'draft')
      )
    )
    .groupBy(entry.locale)
  return new Map(rows.map(({ locale, waiting }) => [locale, waiting]))
}
