/**
 * The limits on new feedback post translations: an AI model on the post
 * translation dial, the AI translation plan feature, a daily limit per
 * workspace, and a limit per client on requests that need a model call.
 * The AI allowance is applied by the call itself ('stop' policy).
 */
import { db, and, eq, gte, sql, postTranslations } from '@/lib/server/db'
import { translationModelFor } from '@/lib/server/domains/ai/translate-call'
import { getLanguageConfig } from '@/lib/server/domains/settings/settings.service'
import { getTranslatedLanguages } from '@/lib/server/domains/settings/supported-languages'
import { isFeatureLive } from '@/lib/server/domains/plan-limits/plan-limits.service'
import { sameLanguage } from '@/lib/shared/content-language'
import { config } from '@/lib/server/config'
import { incrementBucket } from '@/lib/server/utils/rate-bucket'

export const DEFAULT_DAILY_LIMIT = 2_000
/** Requests that need a model call, per client, per window. Cached reads are not counted. */
export const CLIENT_CALL_LIMIT = 60
const CLIENT_CALL_WINDOW_S = 10 * 60
/** The daily limit, from the environment or {@link DEFAULT_DAILY_LIMIT}. */
function dailyLimit(): number {
  return config.postTranslationDailyLimit ?? DEFAULT_DAILY_LIMIT
}

/** Translations made today (UTC), counted as rows written today. */
export async function countTranslationsToday(): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(postTranslations)
    .where(
      gte(
        postTranslations.updatedAt,
        sql`date_trunc('day', now() at time zone 'utc') at time zone 'utc'`
      )
    )
  return row?.n ?? 0
}

/** Posts translated (not found already in the reader's language) since the start of this month (UTC). */
export async function countPostsTranslatedThisMonth(): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(distinct ${postTranslations.postId})::int` })
    .from(postTranslations)
    .where(
      and(
        eq(postTranslations.sameLanguage, false),
        gte(
          postTranslations.updatedAt,
          sql`date_trunc('month', now() at time zone 'utc') at time zone 'utc'`
        )
      )
    )
  return row?.n ?? 0
}

/**
 * Whether this workspace can make post translations at all: an AI model on
 * the post translation dial and the AI translation plan feature. Without
 * them the setting may still be on, and nothing is translated.
 */
export async function translationsCanBeMade(): Promise<boolean> {
  if (!translationModelFor('postTranslation')) return false
  return isFeatureLive('aiArticleTranslation')
}

/** Whether posts are translated for readers of `locale`: the setting is on and the language is one posts are translated into. */
export async function postsTranslatedFor(locale: string): Promise<boolean> {
  if (!(await getLanguageConfig()).translatePosts) return false
  const { defaultLanguage, extra } = await getTranslatedLanguages()
  return [defaultLanguage, ...extra].some((language) => sameLanguage(language, locale))
}

/**
 * Whether new translations may be made for `needed` more posts now. `off`
 * means the reader is simply shown the original; `limit` that they may ask
 * again later.
 */
export async function newTranslationsAllowed(
  needed: number,
  clientIp: string | null
): Promise<'open' | 'off' | 'limit'> {
  if (!(await translationsCanBeMade())) return 'off'
  if ((await countTranslationsToday()) + needed > dailyLimit()) return 'limit'
  if (clientIp) {
    const { count } = await incrementBucket({
      key: `post-translation:ip:${clientIp}`,
      windowSeconds: CLIENT_CALL_WINDOW_S,
    })
    if (count !== null && count > CLIENT_CALL_LIMIT) return 'limit'
  }
  return 'open'
}
