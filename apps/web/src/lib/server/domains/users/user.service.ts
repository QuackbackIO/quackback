/**
 * UserService - Business logic for portal user management
 *
 * Provides operations for listing and managing portal users (role='user' in principal table).
 * Portal users are authenticated users who can vote/comment on the public portal
 * but don't have admin access (unlike admin/member roles).
 *
 * All users (team + portal) are unified in the principal table with roles:
 * - admin/member: Team members with admin dashboard access
 * - user: Portal users with public portal access only
 */

import {
  db,
  eq,
  and,
  ne,
  or,
  ilike,
  inArray,
  isNull,
  desc,
  asc,
  sql,
  principal,
  user,
  session,
  conversations,
  posts,
  postComments,
  postCommentReactions,
  postVotes,
  conversationMessages,
  userSegments,
  segments,
  userTagAssignments,
  visitorDevices,
} from '@/lib/server/db'
import type { SQL } from 'drizzle-orm'
import type { PrincipalId, SegmentId, UserTagId } from '@quackback/ids'
import {
  DELETED_USER_PRINCIPAL_ID,
  reattributeAuthoredContent,
} from '@/lib/server/domains/principals/principal-reattribute'
import { NotFoundError, InternalError } from '@/lib/shared/errors'
import { realEmail } from '@/lib/shared/anonymous-email'
import { logger } from '@/lib/server/logger'
import { resolveUserAvatarUrl } from '@/lib/server/domains/principals/principal-display'
import { notTestPrincipal } from '@/lib/server/test-data'
import { withdrawThreadVotes } from '@/lib/server/domains/posts/post.merge-ids'
import { EXTERNAL_ID_KEY } from '@/lib/server/domains/users/user.attributes'

const log = logger.child({ component: 'users' })
import type {
  PortalUserListParams,
  PortalUserListResult,
  PortalUserListItem,
  UserSegmentSummary,
} from './user.types'
import { personLanguageColumns, personLanguageOf } from './person-language'

/**
 * Fetch segment summaries for a set of principal IDs in a single batch query.
 */
async function fetchSegmentsForPrincipals(
  principalIds: string[]
): Promise<Map<string, UserSegmentSummary[]>> {
  if (principalIds.length === 0) return new Map()

  const rows = await db
    .select({
      principalId: userSegments.principalId,
      segmentId: segments.id,
      segmentName: segments.name,
      segmentColor: segments.color,
      segmentType: segments.type,
    })
    .from(userSegments)
    .innerJoin(segments, eq(userSegments.segmentId, segments.id))
    .where(
      and(
        inArray(userSegments.principalId, principalIds as PrincipalId[]),
        isNull(segments.deletedAt)
      )
    )
    .orderBy(asc(segments.name))

  const map = new Map<string, UserSegmentSummary[]>()
  for (const row of rows) {
    if (!map.has(row.principalId)) map.set(row.principalId, [])
    map.get(row.principalId)!.push({
      id: row.segmentId as SegmentId,
      name: row.segmentName,
      color: row.segmentColor,
      type: row.segmentType as 'manual' | 'dynamic',
    })
  }
  return map
}

/**
 * The canonical lead definition. A lead is an ENGAGED anonymous principal:
 * they authored something (message, post, vote, comment, reaction) or
 * volunteered a contact email. A minted-but-idle anonymous session is a
 * visitor, not a lead, and never appears in the directory (the analytics
 * Visitors section covers that tier). Receiving an agent-started conversation
 * does not qualify either: the visitor becomes a lead when they reply. All
 * the EXISTS probes run on indexed principal_id columns.
 */
export function leadEngagementWhere() {
  // The principal itself is never a test customer (callers filter it), so its
  // own posts and messages are real; engagement with a test customer's idea
  // is not.
  return sql`(
    ${principal.contactEmail} IS NOT NULL
    OR EXISTS (SELECT 1 FROM ${conversationMessages}
      WHERE ${conversationMessages.principalId} = ${principal.id}
        AND ${conversationMessages.workspaceThreadKey} IS NULL)
    OR EXISTS (SELECT 1 FROM ${posts} WHERE ${posts.principalId} = ${principal.id})
    OR EXISTS (SELECT 1 FROM ${postVotes}
      INNER JOIN ${posts} ON ${posts.id} = ${postVotes.postId}
      WHERE ${postVotes.principalId} = ${principal.id}
        AND ${notTestPrincipal(posts.principalId)})
    OR EXISTS (SELECT 1 FROM ${postComments}
      INNER JOIN ${posts} ON ${posts.id} = ${postComments.postId}
      WHERE ${postComments.principalId} = ${principal.id}
        AND ${notTestPrincipal(posts.principalId)})
    OR EXISTS (SELECT 1 FROM ${postCommentReactions}
      INNER JOIN ${postComments} ON ${postComments.id} = ${postCommentReactions.commentId}
      INNER JOIN ${posts} ON ${posts.id} = ${postComments.postId}
      WHERE ${postCommentReactions.principalId} = ${principal.id}
        AND ${notTestPrincipal(posts.principalId)}
        AND ${notTestPrincipal(postComments.principalId)})
  )`
}

/**
 * Build a SQL comparison for activity count filters.
 */
function buildCountCondition(countExpr: ReturnType<typeof sql>, op: string, value: number) {
  switch (op) {
    case 'gt':
      return sql`${countExpr} > ${value}`
    case 'gte':
      return sql`${countExpr} >= ${value}`
    case 'lt':
      return sql`${countExpr} < ${value}`
    case 'lte':
      return sql`${countExpr} <= ${value}`
    case 'eq':
      return sql`${countExpr} = ${value}`
    default:
      return sql`${countExpr} >= ${value}`
  }
}

/**
 * List portal users for an organization with activity counts
 *
 * Queries principal table for role='user'.
 * Fetch page counts with indexed probes. For an unfiltered activity sort,
 * score the directory with one grouped pass over the relevant activity.
 *
 * Supports optional filtering by segment IDs (OR logic — users in ANY selected segment).
 */
export async function listPortalUsers(
  params: PortalUserListParams = {}
): Promise<PortalUserListResult> {
  try {
    const {
      search,
      verified,
      dateFrom,
      dateTo,
      emailDomain,
      postCount: postCountFilter,
      voteCount: voteCountFilter,
      commentCount: commentCountFilter,
      customAttrs,
      sort = 'newest',
      page = 1,
      limit = 20,
      offset = (page - 1) * limit,
      segmentIds,
      tagIds,
      lifecycle = 'users',
    } = params

    // The same eligibility rules feed both the counts on a page and
    // the grouped sort. Activity on a test customer's post never counts.
    const postActivity = sql`
      SELECT activity_posts.principal_id FROM ${posts} activity_posts
      WHERE activity_posts.deleted_at IS NULL`
    const commentActivity = sql`
      SELECT activity_comments.principal_id FROM ${postComments} activity_comments
      INNER JOIN ${posts} activity_posts ON activity_posts.id = activity_comments.post_id
      WHERE activity_comments.deleted_at IS NULL
        AND ${notTestPrincipal(sql`activity_posts.principal_id`)}`
    const voteActivity = sql`
      SELECT activity_votes.principal_id FROM ${postVotes} activity_votes
      INNER JOIN ${posts} activity_posts ON activity_posts.id = activity_votes.post_id
      WHERE ${notTestPrincipal(sql`activity_posts.principal_id`)}`
    const countForPerson = (activity: SQL) => sql<number>`(
      SELECT count(*)::int FROM (${activity}) a WHERE a.principal_id = ${principal.id}
    )`
    const postCountExpr = countForPerson(postActivity)
    const commentCountExpr = countForPerson(commentActivity)
    const voteCountExpr = countForPerson(voteActivity)
    const lastSeenExpr = sql<Date | null>`greatest(
      (SELECT max(activity_sessions.updated_at) FROM ${session} activity_sessions
       WHERE activity_sessions.user_id = ${user.id}),
      (SELECT max(activity_devices.last_seen_at) FROM ${visitorDevices} activity_devices
       WHERE activity_devices.principal_id = ${principal.id})
    )`

    // Identified users and engaged anonymous leads never mix.
    const directory = and(
      eq(principal.role, 'user'),
      notTestPrincipal(principal.id),
      eq(principal.type, lifecycle === 'leads' ? 'anonymous' : 'user'),
      lifecycle === 'leads' ? leadEngagementWhere() : undefined
    )
    const conditions: SQL[] = []
    if (search) {
      conditions.push(
        or(
          ilike(user.name, `%${search}%`),
          ilike(user.email, `%${search}%`),
          ilike(principal.contactEmail, `%${search}%`)
        )!
      )
    }

    if (verified !== undefined) {
      conditions.push(eq(user.emailVerified, verified))
    }

    if (dateFrom) {
      conditions.push(sql`${principal.createdAt} >= ${dateFrom.toISOString()}`)
    }
    if (dateTo) {
      conditions.push(sql`${principal.createdAt} <= ${dateTo.toISOString()}`)
    }

    if (emailDomain) {
      conditions.push(ilike(user.email, `%@${emailDomain}`))
    }

    if (postCountFilter) {
      const { op, value } = postCountFilter
      conditions.push(buildCountCondition(postCountExpr, op, value))
    }
    if (voteCountFilter) {
      const { op, value } = voteCountFilter
      conditions.push(buildCountCondition(voteCountExpr, op, value))
    }
    if (commentCountFilter) {
      const { op, value } = commentCountFilter
      conditions.push(buildCountCondition(commentCountExpr, op, value))
    }

    // Custom attribute filters (metadata JSON fields)
    if (customAttrs && customAttrs.length > 0) {
      for (const attr of customAttrs) {
        const jsonVal = sql`(${user.metadata}::jsonb->>${attr.key})`
        switch (attr.op) {
          case 'eq':
            conditions.push(sql`${jsonVal} = ${attr.value}`)
            break
          case 'neq':
            conditions.push(sql`${jsonVal} != ${attr.value}`)
            break
          case 'contains':
            conditions.push(sql`${jsonVal} ILIKE ${'%' + attr.value + '%'}`)
            break
          case 'starts_with':
            conditions.push(sql`${jsonVal} ILIKE ${attr.value + '%'}`)
            break
          case 'ends_with':
            conditions.push(sql`${jsonVal} ILIKE ${'%' + attr.value}`)
            break
          case 'gt':
            conditions.push(sql`(${jsonVal})::numeric > ${Number(attr.value)}`)
            break
          case 'gte':
            conditions.push(sql`(${jsonVal})::numeric >= ${Number(attr.value)}`)
            break
          case 'lt':
            conditions.push(sql`(${jsonVal})::numeric < ${Number(attr.value)}`)
            break
          case 'lte':
            conditions.push(sql`(${jsonVal})::numeric <= ${Number(attr.value)}`)
            break
          case 'is_set':
            conditions.push(sql`${jsonVal} IS NOT NULL`)
            break
          case 'is_not_set':
            conditions.push(sql`${jsonVal} IS NULL`)
            break
        }
      }
    }

    // Segment filter — OR logic: users in ANY of the selected segments
    if (segmentIds && segmentIds.length > 0) {
      conditions.push(
        inArray(
          principal.id,
          db
            .select({ principalId: userSegments.principalId })
            .from(userSegments)
            .where(inArray(userSegments.segmentId, segmentIds as SegmentId[]))
        )
      )
    }

    // Tag filter — OR logic: users carrying ANY of the selected tags
    if (tagIds && tagIds.length > 0) {
      conditions.push(
        inArray(
          principal.id,
          db
            .select({ principalId: userTagAssignments.principalId })
            .from(userTagAssignments)
            .where(inArray(userTagAssignments.tagId, tagIds as UserTagId[]))
        )
      )
    }

    const whereClause = and(directory, ...conditions)

    // An unfiltered activity sort has to score everyone before LIMIT.
    // Aggregate each relevant source once instead of probing per person.
    // Keep indexed probes for selective filters, leads and ordinary pages.
    let rankingSources: SQL[] | undefined
    let orderBy: SQL
    switch (sort) {
      case 'oldest':
        orderBy = asc(principal.createdAt)
        break
      case 'most_active':
        rankingSources = [postActivity, commentActivity, voteActivity]
        orderBy = desc(sql`${postCountExpr} + ${commentCountExpr} + ${voteCountExpr}`)
        break
      case 'most_posts':
        rankingSources = [postActivity]
        orderBy = desc(postCountExpr)
        break
      case 'most_comments':
        rankingSources = [commentActivity]
        orderBy = desc(commentCountExpr)
        break
      case 'most_votes':
        rankingSources = [voteActivity]
        orderBy = desc(voteCountExpr)
        break
      case 'last_active':
        orderBy = sql`${lastSeenExpr} DESC NULLS LAST`
        break
      case 'name':
        orderBy = asc(user.name)
        break
      case 'newest':
      default:
        orderBy = desc(principal.createdAt)
    }

    // Main query plus a matching filtered count.
    const pageQuery = db
      .select({
        principalId: principal.id,
        userId: user.id,
        name: user.name,
        email: user.email,
        image: user.image,
        imageKey: user.imageKey,
        emailVerified: user.emailVerified,
        metadata: user.metadata,
        principalType: principal.type,
        contactEmail: principal.contactEmail,
        country: user.country,
        language: personLanguageColumns(),
        joinedAt: principal.createdAt,
        postCount: postCountExpr,
        commentCount: commentCountExpr,
        voteCount: voteCountExpr,
        lastSeenAt: lastSeenExpr,
      })
      .from(principal)
      .innerJoin(user, eq(principal.userId, user.id))
    if (rankingSources && lifecycle === 'users' && !conditions.length) {
      // Join each source before grouping. With many anonymous votes and few
      // customers, Postgres can look up just those customers' activity by ID.
      const sources = rankingSources.map(
        (source) => sql`
          SELECT activity.principal_id
          FROM (${source}) activity
          INNER JOIN eligible ON eligible.id = activity.principal_id`
      )
      pageQuery.leftJoin(
        sql`(
          WITH eligible AS (SELECT ${principal.id} FROM ${principal} WHERE ${directory})
          SELECT principal_id, count(*) AS score
          FROM (${sql.join(sources, sql` UNION ALL `)}) activity
          GROUP BY principal_id
        ) totals`,
        sql`totals.principal_id = ${principal.id}`
      )
      orderBy = desc(sql`COALESCE(totals.score, 0)`)
    }
    const [usersResult, countResult] = await Promise.all([
      // A batch import can give many people the same sort value. Keep the
      // same total order when the next page asks for a different limit.
      pageQuery.where(whereClause).orderBy(orderBy, desc(principal.id)).limit(limit).offset(offset),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(principal)
        .innerJoin(user, eq(principal.userId, user.id))
        .where(whereClause),
    ])

    const total = Number(countResult[0]?.count ?? 0)

    // Batch-fetch segments for the returned users
    const segmentMap = await fetchSegmentsForPrincipals(usersResult.map((r) => r.principalId))

    const items: PortalUserListItem[] = usersResult.map((row) => ({
      principalId: row.principalId,
      userId: row.userId,
      name: row.name,
      // Lead rows carry a synthetic account email that must never render;
      // their real identity signal is the captured contactEmail, if any.
      email: realEmail(row.email),
      image: resolveUserAvatarUrl({ userImage: row.image, userImageKey: row.imageKey }),
      emailVerified: row.emailVerified,
      metadata: row.metadata,
      isLead: row.principalType === 'anonymous',
      contactEmail: realEmail(row.contactEmail),
      country: row.country,
      language: personLanguageOf(row.language),
      joinedAt: row.joinedAt,
      lastSeenAt: row.lastSeenAt ? new Date(row.lastSeenAt) : null,
      postCount: Number(row.postCount),
      commentCount: Number(row.commentCount),
      voteCount: Number(row.voteCount),
      segments: segmentMap.get(row.principalId) ?? [],
    }))

    return {
      items,
      total,
      hasMore: offset + items.length < total,
    }
  } catch (error) {
    log.error({ err: error }, 'failed to list portal users')
    throw new InternalError('DATABASE_ERROR', 'Failed to list portal users', error)
  }
}

/**
 * Remove a portal user from the portal (membership teardown).
 *
 * Deletes the `principal` record (role='user') only — the Better-Auth `user`
 * and `account` rows are retained so a same-email portal sign-in can remint a
 * principal (distinct "joined" vs "account created" dates). The FK is
 * `principal.userId -> user` with onDelete cascade, so deleting the principal
 * does NOT remove the user.
 *
 * Widget identity is not membership. `user.external_id` (verified JWT `sub`)
 * and metadata `_externalUserId` are unique keys for POST /api/widget/identify,
 * so they are released in this transaction. Leaving them set would resurrect
 * the same user on the next ssoToken — including a stale email when the claim
 * has since changed. Same-email identify may still remint via the email
 * fallback; a different verified email creates a new person.
 *
 * Their authored content — posts, comments, conversation threads — is
 * re-attributed to the deleted-user placeholder first, in the same
 * transaction: those FKs are ON DELETE RESTRICT, so the delete cannot proceed
 * while the person still owns a row, and discarding the content would tear
 * discussions other people are part of out of context. Everything the schema
 * declares CASCADE or SET NULL (votes, subscriptions, moderation stamps) is
 * left to Postgres. See principals/principal-reattribute.ts for the registry
 * and the audit that keeps it complete.
 *
 * Sessions are revoked and visitor email is cleared in the same transaction
 * so a still-cookied user cannot immediately provision a replacement
 * principal, and inbound mail stops addressing the removed person.
 */
export async function removePortalUser(principalId: PrincipalId): Promise<void> {
  try {
    const existingPrincipal = await db.query.principal.findFirst({
      where: and(
        eq(principal.id, principalId),
        eq(principal.role, 'user'),
        // The placeholder shares role='user' but is not a person. Removing it
        // would re-attribute its content to itself and then strand every
        // earlier removal's content on a deleted row.
        ne(principal.id, DELETED_USER_PRINCIPAL_ID)
      ),
    })

    if (!existingPrincipal) {
      throw new NotFoundError(
        'USER_NOT_FOUND',
        `Portal user with principal ID ${principalId} not found`
      )
    }

    const userId = existingPrincipal.userId

    await db.transaction(async (tx) => {
      // A former teammate's test customer and its test data go first: its
      // threads and ideas hold RESTRICT references the cascade cannot clear.
      const { purgeTestCustomerOf } = await import('@/lib/server/test-customer')
      await purgeTestCustomerOf(tx, principalId)
      // A former teammate's API keys act for them; revoke them before the
      // delete below detaches the keys from their creator.
      const { revokeApiKeysCreatedBy } =
        await import('@/lib/server/domains/principals/principal.factory')
      await revokeApiKeysCreatedBy(tx, principalId)
      // Clear the visitor email while the conversations still name this
      // person: re-attribution moves them to the placeholder.
      await tx
        .update(conversations)
        .set({ visitorEmail: null })
        .where(eq(conversations.visitorPrincipalId, principalId))
      await reattributeAuthoredContent(tx, principalId)
      if (userId) {
        await tx.delete(session).where(eq(session.userId, userId))
        // Release widget identity keys so a later ssoToken with this `sub`
        // cannot resolve the husk. Email stays for a same-address portal re-join.
        await tx
          .update(user)
          .set({
            externalId: null,
            metadata: sql`(coalesce(nullif(${user.metadata}, ''), '{}')::jsonb - ${EXTERNAL_ID_KEY}::text)::text`,
            updatedAt: new Date(),
          })
          .where(eq(user.id, userId))
      }
      // Their votes cascade away with the principal; the stored counts on the
      // posts they voted on drop with them.
      await withdrawThreadVotes(tx, principalId)
      // Delete principal record (user record is retained; the FK cascades the
      // other way, from user to principal)
      await tx.delete(principal).where(eq(principal.id, principalId))
    })

    if (userId) {
      try {
        const { cacheDel, CACHE_KEYS } = await import('@/lib/server/cache')
        await cacheDel(CACHE_KEYS.PRINCIPAL_BY_USER(userId))
      } catch (error) {
        log.warn(
          { err: error, user_id: userId },
          'failed to invalidate principal cache after remove'
        )
      }
    }
  } catch (error) {
    if (error instanceof NotFoundError) throw error
    log.error({ err: error, principalId }, 'failed to remove portal user')
    throw new InternalError('DATABASE_ERROR', 'Failed to remove portal user', error)
  }
}
