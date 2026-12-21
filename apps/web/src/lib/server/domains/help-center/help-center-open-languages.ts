/**
 * Which languages' help center pages are open to visitors. A language added
 * while nothing is published in it stays closed until an article is, so
 * visitors are not sent to pages that are all in another language. Once open
 * it stays open until it is removed.
 */
import {
  db,
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  settings,
  helpCenterArticles,
  helpCenterArticleTranslations,
  type Database,
  type Transaction,
} from '@/lib/server/db'
import { openHelpCenterLocales } from '@/lib/shared/help-center-url'
import { logger } from '@/lib/server/logger'
import {
  readSettingsRow,
  writeLockedSettings,
} from '@/lib/server/domains/settings/settings.helpers'
import {
  helpCenterColumns,
  parseHelpCenterConfig,
} from '@/lib/server/domains/settings/settings.languages'

const log = logger.child({ component: 'help-center-open-languages' })

type Locales = { additional: readonly string[]; open?: readonly string[] }

/** The languages among `locales` that a published article reads in. */
async function publishedIn(
  executor: Database | Transaction,
  locales: string[]
): Promise<Set<string>> {
  const published = and(
    isNotNull(helpCenterArticles.publishedAt),
    isNull(helpCenterArticles.deletedAt)
  )
  const own = executor
    .selectDistinct({ locale: helpCenterArticles.locale })
    .from(helpCenterArticles)
    .where(and(published, inArray(helpCenterArticles.locale, locales)))
  const translated = executor
    .selectDistinct({ locale: helpCenterArticleTranslations.locale })
    .from(helpCenterArticleTranslations)
    .innerJoin(
      helpCenterArticles,
      eq(helpCenterArticles.id, helpCenterArticleTranslations.articleId)
    )
    .where(
      and(
        published,
        eq(helpCenterArticleTranslations.status, 'published'),
        inArray(helpCenterArticleTranslations.locale, locales)
      )
    )
  return new Set((await own.union(translated)).map((row) => row.locale))
}

/** The languages of `locales` open to visitors, with the ones that may open now. */
export async function openLanguagesNow(
  executor: Database | Transaction,
  locales: Locales
): Promise<string[]> {
  const open = openHelpCenterLocales(locales)
  const closed = locales.additional.filter((locale) => !open.includes(locale))
  if (closed.length === 0) return open
  const opening = await publishedIn(executor, closed)
  return locales.additional.filter((locale) => open.includes(locale) || opening.has(locale))
}

/**
 * Open the languages that gained their first published article. Called after
 * a publish; a failure is logged, as the article is published either way.
 */
export async function refreshOpenHelpCenterLanguages(): Promise<void> {
  try {
    const { locales } = parseHelpCenterConfig(await readSettingsRow('fresh'))
    const open = openHelpCenterLocales(locales)
    if ((await openLanguagesNow(db, locales)).length === open.length) return
    await writeLockedSettings({}, async (tx, row) => {
      const config = parseHelpCenterConfig(row)
      const next = {
        ...config,
        locales: { ...config.locales, open: await openLanguagesNow(tx, config.locales) },
      }
      await tx.update(settings).set(helpCenterColumns(row, next)).where(eq(settings.id, row.id))
    })
  } catch (err) {
    log.error({ err }, 'opening help center languages failed')
  }
}
