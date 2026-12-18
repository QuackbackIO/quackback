/**
 * Anonymous vote rate limiting.
 *
 * Counts anonymous sessions created from the given IP address within the
 * last hour. This limits how many anonymous identities (and thus unique
 * votes) a single IP can generate, regardless of vote/unvote toggling.
 *
 * Callers pass `getClientIp()`; anonymous sessions record the same resolved
 * address when they are minted (see `assignSessionScope` in `auth/session-audience.ts`).
 */

import { type Transaction, db, principal, session, eq, and, desc, sql } from '@/lib/server/db'
import { incrementRateBucket, rateBucketWait } from '@/lib/server/kv/pg-kv'
import { RateLimitError } from '@/lib/shared/errors'
import { incrementBuckets } from '@/lib/server/utils/rate-bucket'

const ANON_RATE_LIMIT = 50
const ANON_VOTE_WINDOW_S = 60 * 60

/**
 * Check if an IP is under the anonymous vote rate limit.
 * Counts anonymous sessions from this IP in the last hour.
 * @returns true if the request is allowed (under limit)
 */
export async function checkAnonVoteRateLimit(clientIp: string): Promise<boolean> {
  const [result] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(session)
    .innerJoin(principal, eq(session.userId, principal.userId))
    .where(
      and(
        eq(principal.type, 'anonymous'),
        eq(session.ipAddress, clientIp),
        sql`${session.createdAt} > now() - interval '1 hour'`
      )
    )

  return (result?.count ?? 0) < ANON_RATE_LIMIT
}

/**
 * Seconds until an address over the vote limit may vote again: voting opens
 * once fewer than ANON_RATE_LIMIT of its anonymous sessions are left in the
 * hour, which is when the ANON_RATE_LIMIT-th newest one leaves the window.
 * Only called on the refused path.
 */
export async function anonVoteRetryAfter(clientIp: string): Promise<number> {
  const [row] = await db
    .select({
      seconds: sql<number>`ceil(extract(epoch from (${session.createdAt} + interval '1 hour' - now())))::int`,
    })
    .from(session)
    .innerJoin(principal, eq(session.userId, principal.userId))
    .where(
      and(
        eq(principal.type, 'anonymous'),
        eq(session.ipAddress, clientIp),
        sql`${session.createdAt} > now() - interval '1 hour'`
      )
    )
    .orderBy(desc(session.createdAt))
    .offset(ANON_RATE_LIMIT - 1)
    .limit(1)
  const seconds = row?.seconds
  return typeof seconds === 'number' && seconds > 0 ? seconds : ANON_VOTE_WINDOW_S
}

/** Ideas anonymous visitors from one address may post in an hour. */
export const ANON_POST_RATE_LIMIT = 5
const ANON_POST_WINDOW_S = 60 * 60

// Allow one extra attempt per post for lost responses and overlapping requests.
// This independent ceiling bounds image and attachment work even on failed writes.
const ANON_POST_ATTEMPT_LIMIT = 2 * ANON_POST_RATE_LIMIT

/**
 * Check the address before file preparation. Only the transaction that
 * records a new post spends a posting slot. Two copies can both pass the
 * early check, so the atomic increment below enforces the actual limit.
 * Unlike best-effort counters, a failed charge must abort the post. The
 * receipt, post and posting slot commit together in the same database.
 */
export async function prepareAnonPostCharge(
  clientIp: string
): Promise<(tx: Transaction) => Promise<void>> {
  const posts = {
    key: `anon:post:ip:${clientIp}`,
    limit: ANON_POST_RATE_LIMIT,
    windowSeconds: ANON_POST_WINDOW_S,
  }
  const attempts = {
    key: `anon:post:attempt:ip:${clientIp}`,
    limit: ANON_POST_ATTEMPT_LIMIT,
    windowSeconds: ANON_POST_WINDOW_S,
  }
  const limits = [posts, attempts]
  const message = 'Too many posts, please try again later'
  const wait = await rateBucketWait(limits)
  if (wait) throw new RateLimitError(wait, message)

  const attempt = await incrementRateBucket(attempts)
  if (attempt.count > attempts.limit) {
    throw new RateLimitError((await rateBucketWait(limits)) || attempt.retryAfterSeconds, message)
  }

  return async (tx) => {
    const opts = { executor: tx }
    const slot = await incrementRateBucket(posts, opts)
    if (slot.count > posts.limit) {
      throw new RateLimitError(
        (await rateBucketWait(limits, opts)) || slot.retryAfterSeconds,
        message
      )
    }
  }
}

/** Articles one address may count a view of in an hour. */
export const ARTICLE_VIEW_RATE_LIMIT = 120
const ARTICLE_VIEW_WINDOW_S = 60 * 60

/**
 * Reserve one article view for an address. A view counts once per article per
 * address in an hour (a reload or reopen does not count again), and one
 * address counts at most {@link ARTICLE_VIEW_RATE_LIMIT} views an hour, so the
 * public view endpoint cannot push an article up the popular list. Both
 * buckets move in one statement. Fails open, like the other rate limits.
 * @returns true if the view should be counted
 */
export async function reserveArticleView(clientIp: string, articleId: string): Promise<boolean> {
  const [perAddress, perArticle] = await incrementBuckets([
    { key: `hc:view:ip:${clientIp}`, windowSeconds: ARTICLE_VIEW_WINDOW_S },
    { key: `hc:view:ip:${clientIp}:article:${articleId}`, windowSeconds: ARTICLE_VIEW_WINDOW_S },
  ])
  const underCap = perAddress === null || perAddress <= ARTICLE_VIEW_RATE_LIMIT
  const firstView = perArticle === null || perArticle === 1
  return underCap && firstView
}
