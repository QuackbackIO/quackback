import {
  db,
  changelogEntries,
  changelogEntryPosts,
  postStatuses,
  posts,
  boards,
  eq,
  and,
  isNull,
  isNotNull,
  lt,
  lte,
  or,
  desc,
  inArray,
  sql,
} from '@/lib/server/db'
import type { ChangelogId, PostStatusId } from '@quackback/ids'
import { NotFoundError } from '@/lib/shared/errors'
import { computeStatus } from './changelog.service'
import {
  getCategoriesForEntries,
  categoryGateAllows,
  categoryGateCondition,
} from './changelog-category.service'
import { isChangelogOpenTo } from './changelog.audience'
import { ANONYMOUS_ACTOR, type Actor } from '@/lib/server/policy/types'
import type {
  PublicChangelogEntry,
  PublicChangelogListEntry,
  PublicChangelogListResult,
} from './changelog.types'
import { contentJsonForClient } from '@/lib/server/content/storage-read-urls'
import { notTestPrincipal } from '@/lib/server/test-data'
import { resignStoredAssetUrl } from '@/lib/server/storage/s3'
import {
  publishedVersionsOf,
  publishedVersionWhere,
  readerTextOf,
  type ChangelogReader,
} from './changelog-reader-version'
import type { ChangelogTranslation } from './changelog-translations.service'

const effectiveDisplayDate = sql<Date>`coalesce(${changelogEntries.displayDate}, ${changelogEntries.publishedAt})`

/** Preserve the distinction between a chosen day and a publication instant. */
function publicDate(
  publishedAt: Date,
  displayDate: Date | null
): Pick<PublicChangelogEntry, 'publishedAt' | 'dateOnly'> {
  return displayDate ? { publishedAt: displayDate, dateOnly: true } : { publishedAt }
}

/**
 * Predicates that make a changelog entry publicly visible: not soft-deleted
 * and published at or before `now`. Shared by every public read path so the
 * filter stays consistent.
 */
export function publicChangelogConditions(now: Date) {
  return [
    isNull(changelogEntries.deletedAt),
    isNotNull(changelogEntries.publishedAt),
    lte(changelogEntries.publishedAt, now),
  ]
}

/**
 * What a reader with no session (a crawler, the customer assistant) may see:
 * published entries whose labels do not gate an anonymous visitor out. Only
 * meaningful once `isChangelogOpenToAnonymous()` has said the changelog is
 * open to them at all.
 */
export function anonymousChangelogConditions(now: Date) {
  return [
    ...publicChangelogConditions(now),
    categoryGateCondition(ANONYMOUS_ACTOR, changelogEntries.id),
  ]
}

/**
 * Slim public lookup for link embeds: title + published date only, under the
 * same visibility the changelog page applies for `actor` (product on, the
 * changelog audience, the entry's label gate), but WITHOUT the view-count
 * increment or linked-post joins of {@link getPublicChangelogById}. An embed
 * resolves on every page render, so it must neither inflate analytics nor
 * over-fetch. Returns null (no throw) when `actor` could not read the entry.
 */
export async function getPublicChangelogMetaById(
  id: ChangelogId,
  actor: Actor
): Promise<Pick<PublicChangelogEntry, 'id' | 'title' | 'publishedAt' | 'dateOnly'> | null> {
  if (!(await isChangelogOpenTo(actor))) return null
  const now = new Date()
  const entry = await db.query.changelogEntries.findFirst({
    where: and(
      eq(changelogEntries.id, id),
      ...publicChangelogConditions(now),
      categoryGateCondition(actor, changelogEntries.id)
    ),
    columns: { id: true, title: true, publishedAt: true, displayDate: true },
  })
  if (!entry || !entry.publishedAt) return null
  return {
    id: entry.id as ChangelogId,
    title: entry.title,
    ...publicDate(entry.publishedAt, entry.displayDate),
  }
}

/**
 * Get a published changelog entry by ID for public view
 *
 * @param id - Changelog entry ID
 * @param actor - Viewer, for the category segment gate (defaults anonymous)
 * @returns Public changelog entry
 */
export async function getPublicChangelogById(
  id: ChangelogId,
  actor: Actor = ANONYMOUS_ACTOR,
  reader: ChangelogReader | null = null
): Promise<PublicChangelogEntry> {
  const now = new Date()

  const entry = await db.query.changelogEntries.findFirst({
    where: and(eq(changelogEntries.id, id), ...publicChangelogConditions(now)),
    // The reader's published version comes in the same statement.
    ...(reader?.offered ? { with: { translations: publishedVersionWhere(reader) } } : {}),
  })

  if (!entry || !entry.publishedAt) {
    throw new NotFoundError(
      'CHANGELOG_NOT_FOUND',
      `Published changelog entry with ID ${id} not found`
    )
  }

  // Category segment gate: same NotFoundError shape as a genuinely missing
  // entry, so a gated entry can't be distinguished from one that doesn't exist.
  const categoriesMap = await getCategoriesForEntries([id])
  const categories = categoriesMap.get(id) ?? []
  if (!categoryGateAllows(categories, actor)) {
    throw new NotFoundError(
      'CHANGELOG_NOT_FOUND',
      `Published changelog entry with ID ${id} not found`
    )
  }

  // Record the view (fire-and-forget — must never block or fail the read).
  // Same approach help-center articles use for their view counter.
  db.update(changelogEntries)
    .set({ viewCount: sql`${changelogEntries.viewCount} + 1` })
    .where(eq(changelogEntries.id, id))
    .catch(() => {})

  // Get linked posts with board slugs and status. Visibility predicates
  // run in SQL, not in JS, so we never fetch rows we'd just throw away.
  // Four independent guards, all on the WHERE clause:
  //   1. moderationState='published' — a team member can link a post in
  //      any moderation state, but pending/spam/archived/closed posts
  //      are not for public consumption.
  //   2. posts.deletedAt IS NULL — a soft-deleted post must not leak.
  //   3. boards.deletedAt IS NULL — a soft-deleted board must not leak
  //      any of its posts via the changelog.
  //   4. boards.access->>'view' = 'anonymous' — linking a team-only or
  //      segment-restricted post must not promote it into the public
  //      changelog feed. The JSON path lookup matches the pattern in
  //      apps/web/src/lib/server/policy/boards.ts.
  const linkedPostRows = await db
    .select({
      postId: posts.id,
      postTitle: posts.title,
      postVoteCount: posts.voteCount,
      postStatusId: posts.statusId,
      boardSlug: boards.slug,
    })
    .from(changelogEntryPosts)
    .innerJoin(posts, eq(changelogEntryPosts.postId, posts.id))
    .innerJoin(boards, eq(posts.boardId, boards.id))
    .where(
      and(
        eq(changelogEntryPosts.changelogEntryId, id),
        isNull(posts.deletedAt),
        eq(posts.moderationState, 'published'),
        isNull(boards.deletedAt),
        sql`${boards.access}->>'view' = 'anonymous'`,
        // 5. A test customer's idea is never public.
        notTestPrincipal(posts.principalId)
      )
    )

  // Get status info for linked posts
  const statusIds = new Set<PostStatusId>()
  linkedPostRows.forEach((lp) => {
    if (lp.postStatusId) statusIds.add(lp.postStatusId)
  })

  const statusMap = new Map<PostStatusId, { name: string; color: string }>()
  if (statusIds.size > 0) {
    const statuses = await db.query.postStatuses.findMany({
      where: inArray(postStatuses.id, Array.from(statusIds) as PostStatusId[]),
      columns: { id: true, name: true, color: true },
    })
    statuses.forEach((s) => statusMap.set(s.id, { name: s.name, color: s.color }))
  }

  const { translations } = entry as { translations?: ChangelogTranslation[] }
  const text = readerTextOf(entry, translations?.[0] ?? null, reader)
  return {
    id: entry.id,
    title: text.title,
    content: text.content,
    contentJson: contentJsonForClient(text.contentJson),
    locale: text.locale,
    fellBack: text.fellBack,
    ...publicDate(entry.publishedAt, entry.displayDate),
    featuredImageUrl: entry.featuredImageUrl
      ? resignStoredAssetUrl(entry.featuredImageUrl)
      : entry.featuredImageUrl,
    categories: categories.map((c) => ({ id: c.id, name: c.name, color: c.color })),
    linkedPosts: linkedPostRows.map((lp) => ({
      id: lp.postId,
      title: lp.postTitle,
      voteCount: lp.postVoteCount,
      boardSlug: lp.boardSlug,
      status: lp.postStatusId ? (statusMap.get(lp.postStatusId) ?? null) : null,
    })),
  }
}

/**
 * List published changelog entries for public view
 *
 * @param params - List parameters
 * @param actor - Viewer, for the category segment gate (defaults anonymous)
 * @returns Paginated list of public changelog entries
 */
export async function listPublicChangelogs(
  params: {
    cursor?: string
    limit?: number
  },
  actor: Actor = ANONYMOUS_ACTOR,
  reader: ChangelogReader | null = null
): Promise<PublicChangelogListResult> {
  const { cursor, limit = 20 } = params
  const now = new Date()

  // The category segment gate is part of the paged query, so a page is never
  // cut first and emptied after: `limit` counts only entries the viewer may see.
  const conditions = [
    ...publicChangelogConditions(now),
    categoryGateCondition(actor, changelogEntries.id),
  ]

  // Cursor-based pagination. The lookup does NOT filter on deletedAt:
  // if an admin deleted the cursor row between page load and "Load
  // more", we still want its prior publishedAt to anchor the next page
  // so the user doesn't get duplicates / a stuck list. The main
  // results query below applies the full visibility filter, so the
  // deleted row itself stays out of the returned items.
  if (cursor) {
    const cursorEntry = await db.query.changelogEntries.findFirst({
      where: eq(changelogEntries.id, cursor as ChangelogId),
      columns: { publishedAt: true, displayDate: true },
    })
    const cursorEffective = cursorEntry?.publishedAt
      ? (cursorEntry.displayDate ?? cursorEntry.publishedAt)
      : null
    if (cursorEffective) {
      // `effectiveDisplayDate` is an expression, not a column, so Drizzle has
      // no column type to encode a Date with: bind the timestamp as a string.
      const cursorAt = sql`${cursorEffective.toISOString()}::timestamptz`
      conditions.push(
        or(
          sql`${effectiveDisplayDate} < ${cursorAt}`,
          and(
            sql`${effectiveDisplayDate} = ${cursorAt}`,
            lt(changelogEntries.id, cursor as ChangelogId)
          )
        )!
      )
    }
  }

  // Fetch entries. Only the columns a reader gets: the embedding is large, and
  // every open widget reads this list on a timer.
  const entries = await db
    .select({
      id: changelogEntries.id,
      title: changelogEntries.title,
      content: changelogEntries.content,
      contentJson: changelogEntries.contentJson,
      locale: changelogEntries.locale,
      publishedAt: changelogEntries.publishedAt,
      displayDate: changelogEntries.displayDate,
      announceOnLauncher: changelogEntries.announceOnLauncher,
      featuredImageUrl: changelogEntries.featuredImageUrl,
    })
    .from(changelogEntries)
    .where(and(...conditions))
    .orderBy(desc(effectiveDisplayDate), desc(changelogEntries.id))
    .limit(limit + 1)

  const hasMore = entries.length > limit
  const items = hasMore ? entries.slice(0, limit) : entries
  const versions = await publishedVersionsOf(items, reader)

  // Get linked posts for all entries. Same four-guard filter as
  // `getPublicChangelogById` — see the comment there. Filtering happens
  // in SQL so we never materialize rows we'd just throw away.
  const entryIds = items.map((e) => e.id)
  const allLinkedPosts =
    entryIds.length > 0
      ? await db
          .select({
            changelogEntryId: changelogEntryPosts.changelogEntryId,
            postId: posts.id,
            postTitle: posts.title,
            postVoteCount: posts.voteCount,
            postStatusId: posts.statusId,
            boardSlug: boards.slug,
          })
          .from(changelogEntryPosts)
          .innerJoin(posts, eq(changelogEntryPosts.postId, posts.id))
          .innerJoin(boards, eq(posts.boardId, boards.id))
          .where(
            and(
              inArray(changelogEntryPosts.changelogEntryId, entryIds),
              isNull(posts.deletedAt),
              eq(posts.moderationState, 'published'),
              isNull(boards.deletedAt),
              sql`${boards.access}->>'view' = 'anonymous'`
            )
          )
      : []

  // Group linked posts by changelog entry
  const linkedPostsMap = new Map<ChangelogId, typeof allLinkedPosts>()
  for (const lp of allLinkedPosts) {
    const existing = linkedPostsMap.get(lp.changelogEntryId) ?? []
    existing.push(lp)
    linkedPostsMap.set(lp.changelogEntryId, existing)
  }

  // Get status info for all linked posts
  const publicStatusIds = new Set<PostStatusId>()
  allLinkedPosts.forEach((lp) => {
    if (lp.postStatusId) publicStatusIds.add(lp.postStatusId)
  })

  const publicStatusMap = new Map<PostStatusId, { name: string; color: string }>()
  if (publicStatusIds.size > 0) {
    const statuses = await db.query.postStatuses.findMany({
      where: inArray(postStatuses.id, Array.from(publicStatusIds) as PostStatusId[]),
      columns: { id: true, name: true, color: true },
    })
    statuses.forEach((s) => publicStatusMap.set(s.id, { name: s.name, color: s.color }))
  }

  const categoriesByEntry = await getCategoriesForEntries(entryIds)

  // Transform to output format (no author info for public view)
  const result: PublicChangelogListEntry[] = items
    .filter((entry) => entry.publishedAt !== null)
    .map((entry) => {
      const entryLinkedPosts = linkedPostsMap.get(entry.id) ?? []
      const entryCategories = categoriesByEntry.get(entry.id) ?? []
      const text = readerTextOf(entry, versions.get(entry.id) ?? null, reader)
      return {
        id: entry.id,
        title: text.title,
        content: text.content,
        contentJson: contentJsonForClient(text.contentJson),
        locale: text.locale,
        fellBack: text.fellBack,
        ...publicDate(entry.publishedAt!, entry.displayDate),
        announceOnLauncher: entry.announceOnLauncher,
        featuredImageUrl: entry.featuredImageUrl
          ? resignStoredAssetUrl(entry.featuredImageUrl)
          : entry.featuredImageUrl,
        categories: entryCategories.map((c) => ({ id: c.id, name: c.name, color: c.color })),
        linkedPosts: entryLinkedPosts.map((lp) => ({
          id: lp.postId,
          title: lp.postTitle,
          voteCount: lp.postVoteCount,
          boardSlug: lp.boardSlug,
          status: lp.postStatusId ? (publicStatusMap.get(lp.postStatusId) ?? null) : null,
        })),
      }
    })

  return {
    items: result,
    nextCursor: hasMore && items.length > 0 ? items[items.length - 1].id : null,
    hasMore,
  }
}

// Re-export computeStatus for convenience (used by changelog.query.ts too)
export { computeStatus }
