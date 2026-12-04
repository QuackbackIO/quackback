/**
 * Failed automatic AI translations, so the daily catch-up spaces its retries
 * out instead of paying for a model call on the same failing item every day.
 *
 * One row per article and language, for the article revision the failure was
 * at. After failure 1 the next automatic attempt is due 1 day later, after
 * failure 2 3 days later, after failure 3 7 days later, then every 30 days;
 * days count from the start of the UTC day of the failure. Only one failure
 * counts per due attempt, so duplicate jobs on one day count once. A newer
 * article revision starts the count again at 1, and any translation written
 * for the language deletes the row.
 *
 * Recording and clearing are best effort: they never fail a translation job.
 * Readers honour a row only while it is at the article's current revision and
 * the translation is still behind.
 */
import {
  db,
  and,
  eq,
  isNull,
  lt,
  or,
  sql,
  helpCenterArticles,
  helpCenterArticleTranslations,
  helpCenterTranslationFailures,
} from '@/lib/server/db'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'help-center-translation-failures' })

/** Days until the next automatic attempt after failures 1, 2 and 3. */
export const RETRY_DAYS = [1, 3, 7] as const
/** Days between automatic attempts after the failures in RETRY_DAYS. */
export const RETRY_PLATEAU_DAYS = 30

/** The start of `now`'s UTC day. */
function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
}

/** SQL for the days to wait after failure number `count`. */
function retryDaysSql(count: ReturnType<typeof sql>) {
  const arms = RETRY_DAYS.map((days, i) => `WHEN ${i + 1} THEN ${days}`).join(' ')
  return sql`(CASE ${count} ${sql.raw(arms)} ELSE ${sql.raw(String(RETRY_PLATEAU_DAYS))} END)`
}

/**
 * Record a failed automatic translation of `articleId` into `locale` at
 * article revision `revision`. Counts only when an attempt was due (or the
 * revision is newer than the one recorded).
 */
export async function recordTranslationFailure(
  articleId: string,
  locale: string,
  revision: number,
  now: Date
): Promise<void> {
  const f = helpCenterTranslationFailures
  const day = startOfUtcDay(now)
  const newer = sql`${f.sourceRevision} < excluded.source_revision`
  const count = sql`(CASE WHEN ${newer} THEN 1 ELSE ${f.failures} + 1 END)`
  try {
    await db
      .insert(f)
      .values({
        articleId: articleId as never,
        locale,
        sourceRevision: revision,
        failures: 1,
        lastFailedAt: now,
        nextRetryAt: new Date(day.getTime() + RETRY_DAYS[0] * 86_400_000),
      })
      .onConflictDoUpdate({
        target: [f.articleId, f.locale],
        set: {
          failures: count,
          sourceRevision: sql`excluded.source_revision`,
          lastFailedAt: sql`excluded.last_failed_at`,
          // Day arithmetic in UTC, so a session time zone with daylight
          // saving cannot move the retry by an hour.
          nextRetryAt: sql`((date_trunc('day', ${now.toISOString()}::timestamptz AT TIME ZONE 'UTC') + make_interval(days => ${retryDaysSql(count)})) AT TIME ZONE 'UTC')`,
        },
        setWhere: or(
          newer,
          and(
            sql`${f.sourceRevision} = excluded.source_revision`,
            sql`${f.nextRetryAt} <= ${now.toISOString()}::timestamptz`
          )
        ),
      })
  } catch (err) {
    log.error({ err, article_id: articleId, locale }, 'failed to record translation failure')
  }
}

/** Forget the failures of `articleId` in `locale`: a translation was written. */
export async function clearTranslationFailure(articleId: string, locale: string): Promise<void> {
  const f = helpCenterTranslationFailures
  try {
    await db.delete(f).where(and(eq(f.articleId, articleId as never), eq(f.locale, locale)))
  } catch (err) {
    log.error({ err, article_id: articleId, locale }, 'failed to clear translation failure')
  }
}

/**
 * Languages of `articleId` whose latest automatic translation at the
 * article's current text failed and that are still behind it. Best effort:
 * on an error (such as a database not migrated yet) the editor shows none.
 */
export async function listFailedTranslationLocales(articleId: string): Promise<string[]> {
  try {
    return await failedLocalesOf(articleId)
  } catch (err) {
    log.error({ err, article_id: articleId }, 'failed to list failed translations')
    return []
  }
}

async function failedLocalesOf(articleId: string): Promise<string[]> {
  const f = helpCenterTranslationFailures
  const a = helpCenterArticles
  const t = helpCenterArticleTranslations
  const rows = await db
    .select({ locale: f.locale })
    .from(f)
    .innerJoin(a, and(eq(a.id, f.articleId), eq(a.textRevision, f.sourceRevision)))
    .leftJoin(t, and(eq(t.articleId, f.articleId), eq(t.locale, f.locale)))
    .where(
      and(
        eq(f.articleId, articleId as never),
        or(isNull(t.id), lt(t.sourceRevision, a.textRevision))
      )
    )
    .orderBy(f.locale)
  return rows.map((r) => r.locale)
}
