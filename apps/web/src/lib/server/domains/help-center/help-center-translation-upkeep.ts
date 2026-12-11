/**
 * Automatic translation upkeep: when "Translate automatically" is on, a
 * published article whose text changes (or that is published) queues an AI
 * translation for each other language of the help center. The job makes a
 * draft for a missing language and an update waiting for review for one that
 * is behind; one that is current is left alone without an AI call.
 *
 * A daily catch-up queues again the translations still behind their article
 * (a failed call, a paused AI allowance) and the first drafts whose AI call
 * failed. A failed item waits longer after each failure before it is queued
 * again (help-center-translation-failures.ts). It never fills languages never
 * attempted: turning the setting on does not translate the whole help center
 * at once.
 */
import {
  db,
  and,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
  helpCenterArticles,
  helpCenterArticleTranslations,
  helpCenterTranslationFailures,
} from '@/lib/server/db'
import { getHelpCenterConfig } from '@/lib/server/domains/settings/settings.service'
import { isFeatureLive } from '@/lib/server/domains/plan-limits/plan-limits.service'
import { heldHelpCenterLocales } from '@/lib/server/domains/plan-limits/plan-limits.locales'
import {
  changelogDraftsOn,
  retryFailedChangelogDrafts,
} from '@/lib/server/domains/changelog/changelog-upkeep'
import { logger } from '@/lib/server/logger'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { fromUuid } from '@quackback/ids'
import { articleTranslationAiAvailable } from './help-center-auto-translate.service'
import { enqueueHelpCenterTranslateJob } from './help-center-translate-queue'
import { announceTranslationsBehind } from './help-center-translation-events'

const log = logger.child({ component: 'help-center-translation-upkeep' })

/** Most translations one catch-up run queues; the next run takes the rest. */
export const CATCH_UP_BATCH = 200

/** The help center's languages an article in `own` is translated into. */
function targetLocales(
  helpCenter: Awaited<ReturnType<typeof getHelpCenterConfig>>,
  own: string | null | undefined
): string[] {
  const main = helpCenter.locales?.default
  const ownLocale = own ?? main
  return [main, ...(helpCenter.locales?.additional ?? [])].filter(
    (locale): locale is string => !!locale && locale !== ownLocale
  )
}

/** True when automatic translation should run now: it is on and an AI model is set up. */
export async function automaticTranslationOn(): Promise<boolean> {
  const helpCenter = await getHelpCenterConfig()
  if (!helpCenter.autoTranslate?.enabled) return false
  return articleTranslationAiAvailable()
}

/**
 * Queue the upkeep of an article's translations after it was published or
 * its text changed. One job per language and article revision, so saving the
 * same text again queues nothing new. Errors are logged, never thrown: a
 * translation outage never blocks a save.
 */
export async function queueTranslationUpkeep(article: {
  id: string
  locale?: string | null
  textRevision: number
  publishedAt: Date | null
}): Promise<void> {
  await announceTranslationsBehind(article.id, article.textRevision).catch((err) =>
    log.error({ err, article_id: article.id }, 'failed to announce translations behind')
  )
  if (!article.publishedAt) return
  try {
    const helpCenter = await getHelpCenterConfig()
    if (!helpCenter.autoTranslate?.enabled) return
    if (!(await isFeatureLive('aiArticleTranslation'))) return
    const targets = targetLocales(helpCenter, article.locale)
    if (targets.length === 0) return

    await Promise.all(
      targets.map((locale) =>
        enqueueHelpCenterTranslateJob(
          { type: 'translate-article', articleId: article.id, locale },
          { dedupeKey: `upkeep:${article.id}:${locale}:${article.textRevision}` }
        )
      )
    )
  } catch (err) {
    log.error({ err, article_id: article.id }, 'failed to queue translation upkeep')
  }
}

/** Whether the daily catch-up has anything to look for. */
export async function isCatchUpOn(): Promise<boolean> {
  return (await automaticTranslationOn()) || (await changelogDraftsOn())
}

/** The daily catch-up, for articles and changelog entries. */
export async function runDailyCatchUp(): Promise<void> {
  await runTranslationCatchUp()
  await retryFailedChangelogDrafts()
}

/**
 * The articles' daily catch-up queues, newest article first:
 *
 * - each translation of a published article that is behind it and has no
 *   update waiting for, or discarded at, its current version
 *   (pending_source_revision covers both);
 * - each missing language of a published article whose automatic first draft
 *   failed at the article's current version.
 *
 * An item whose last automatic attempt at the current version failed waits
 * until its retry is due. Keyed by day, so a run on the next day queues an
 * item again if it is still behind.
 */
export async function runTranslationCatchUp(now: Date = new Date()): Promise<number> {
  if (!(await automaticTranslationOn())) return 0
  const helpCenter = await getHelpCenterConfig()
  const locales = [helpCenter.locales?.default, ...(helpCenter.locales?.additional ?? [])].filter(
    (l): l is string => !!l
  )
  if (locales.length < 2) return 0
  const held = new Set(await heldHelpCenterLocales(helpCenter.locales?.additional ?? []))
  const offered = locales.filter((l) => !held.has(l))
  if (offered.length === 0) return 0

  const t = helpCenterArticleTranslations
  const a = helpCenterArticles
  const f = helpCenterTranslationFailures
  const at = now.toISOString()
  const result = await db.execute(sql`
    SELECT ${t.articleId} AS article_id, ${t.locale} AS locale,
      ${a.textRevision} AS revision, ${a.updatedAt} AS updated_at
    FROM ${t}
    INNER JOIN ${a} ON ${a.id} = ${t.articleId}
    LEFT JOIN ${f} ON ${f.articleId} = ${t.articleId} AND ${f.locale} = ${t.locale}
      AND ${f.sourceRevision} = ${a.textRevision}
    WHERE ${and(
      isNull(a.deletedAt),
      isNotNull(a.publishedAt),
      ne(t.locale, a.locale),
      inArray(t.locale, offered),
      lt(t.sourceRevision, a.textRevision),
      or(isNull(t.pendingSourceRevision), lt(t.pendingSourceRevision, a.textRevision))
    )}
      AND (${f.articleId} IS NULL OR ${f.nextRetryAt} <= ${at}::timestamptz)
    UNION ALL
    SELECT ${f.articleId}, ${f.locale}, ${a.textRevision}, ${a.updatedAt}
    FROM ${f}
    INNER JOIN ${a} ON ${a.id} = ${f.articleId} AND ${f.sourceRevision} = ${a.textRevision}
    WHERE ${and(
      isNull(a.deletedAt),
      isNotNull(a.publishedAt),
      ne(f.locale, a.locale),
      inArray(f.locale, offered)
    )}
      AND ${f.nextRetryAt} <= ${at}::timestamptz
      AND NOT EXISTS (
        SELECT 1 FROM ${t} WHERE ${t.articleId} = ${f.articleId} AND ${t.locale} = ${f.locale}
      )
    ORDER BY updated_at DESC
    LIMIT ${CATCH_UP_BATCH}
  `)
  const rows = getExecuteRows<{ article_id: string; locale: string; revision: number }>(result)
  if (rows.length === 0) return 0

  const day = now.toISOString().slice(0, 10)
  for (const row of rows) {
    const articleId = fromUuid('article', row.article_id)
    await enqueueHelpCenterTranslateJob(
      { type: 'translate-article', articleId, locale: row.locale },
      { dedupeKey: `catch-up:${articleId}:${row.locale}:${row.revision}:${day}` }
    )
  }
  log.info({ queued: rows.length }, 'translation catch-up queued')
  return rows.length
}
