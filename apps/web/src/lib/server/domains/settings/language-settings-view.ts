/** What the Languages settings page shows. */
import {
  db,
  and,
  count,
  eq,
  isNotNull,
  isNull,
  ne,
  or,
  changelogEntries,
  changelogEntryTranslations,
  helpCenterArticles,
  helpCenterArticleTranslations,
} from '@/lib/server/db'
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
  const [limits, held, toReview, postsTranslatedThisMonth] = await Promise.all([
    getTierLimits(),
    heldHelpCenterLocales(extra),
    translationsToReview(),
    on.posts ? countPostsTranslatedThisMonth() : 0,
  ])
  return {
    defaultLanguage,
    languages: extra.map((language) => ({
      language,
      toReview: toReview.get(language) ?? 0,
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

/** Drafts and waiting updates, by language, across articles and changelog entries. */
async function translationsToReview(): Promise<Map<string, number>> {
  const article = helpCenterArticleTranslations
  const entry = changelogEntryTranslations
  const [articles, entries] = await Promise.all([
    db
      .select({ locale: article.locale, waiting: count() })
      .from(article)
      .innerJoin(helpCenterArticles, eq(helpCenterArticles.id, article.articleId))
      .where(
        and(
          isNull(helpCenterArticles.deletedAt),
          ne(helpCenterArticles.locale, article.locale),
          or(eq(article.status, 'draft'), isNotNull(article.pendingTitle))
        )
      )
      .groupBy(article.locale),
    db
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
      .groupBy(entry.locale),
  ])
  const total = new Map<string, number>()
  for (const { locale, waiting } of [...articles, ...entries]) {
    total.set(locale, (total.get(locale) ?? 0) + waiting)
  }
  return total
}
