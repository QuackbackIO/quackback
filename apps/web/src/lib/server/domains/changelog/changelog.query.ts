import type { SQL } from 'drizzle-orm'
import { checkCursorAnchor, type CursorPolicy } from '@/lib/server/pagination'
import {
  db,
  boards,
  changelogEntries,
  changelogEntryPosts,
  posts,
  principal,
  postStatuses,
  eq,
  and,
  isNull,
  isNotNull,
  lt,
  lte,
  gt,
  or,
  asc,
  desc,
  inArray,
  ilike,
  sql,
} from '@/lib/server/db'
import type { BoardId, ChangelogId, PrincipalId, PostId, PostStatusId } from '@quackback/ids'
import { escapeLike } from '@/lib/server/db/like'
import { computeStatus } from './changelog.service'
import { getCategoriesForEntries } from './changelog-category.service'
import { contentJsonForClient } from '@/lib/server/content/storage-read-urls'
import { resignStoredAssetUrl } from '@/lib/server/storage/s3'
import type {
  ListChangelogParams,
  ChangelogEntryWithDetails,
  ChangelogListResult,
  ChangelogAuthor,
  TopViewedChangelogEntry,
} from './changelog.types'

/**
 * List changelog entries with filtering and pagination
 *
 * @param params - List parameters
 * @returns Paginated list of changelog entries
 */
export async function listChangelogs(
  params: ListChangelogParams & CursorPolicy
): Promise<ChangelogListResult> {
  const { status = 'all', cursor, limit = 20, sort = 'newest' } = params
  const oldestFirst = sort === 'oldest'
  const now = new Date()

  const after = oldestFirst ? gt : lt
  const direction = oldestFirst ? asc : desc

  // Build where conditions - always exclude soft-deleted entries
  const conditions: SQL<unknown>[] = [isNull(changelogEntries.deletedAt)]

  if (params.search?.trim()) {
    conditions.push(
      sql`to_tsvector('english', coalesce(${changelogEntries.title}, '') || ' ' || coalesce(${changelogEntries.content}, '')) @@ websearch_to_tsquery('english', ${params.search.trim()})`
    )
  }

  // Filter before applying the page limit. The admin search accepts partial
  // words, literal punctuation and author names, unlike full-text search.
  if (params.filterText?.trim()) {
    const pattern = `%${escapeLike(params.filterText.trim())}%`
    // Look up the author by primary key. Searching all workspace members
    // for every keystroke can be much more expensive than scanning the entries.
    const authorName = sql`(
      SELECT "author"."display_name" FROM ${principal} "author"
      WHERE "author"."id" = ${changelogEntries.principalId}
    )`
    conditions.push(
      or(
        ilike(changelogEntries.title, pattern),
        ilike(changelogEntries.content, pattern),
        // The editor writes Markdown escapes for punctuation such as a
        // literal underscore. Match the visible spelling as well as the raw text.
        sql`regexp_replace(${changelogEntries.content}, ${String.raw`\\([[:punct:]])`}, ${String.raw`\1`}, 'g') ilike ${pattern}`,
        ilike(authorName, pattern)
      )!
    )
  }

  // Filter by status
  if (status === 'draft') {
    conditions.push(isNull(changelogEntries.publishedAt))
  } else if (status === 'scheduled') {
    conditions.push(isNotNull(changelogEntries.publishedAt))
    conditions.push(gt(changelogEntries.publishedAt, now))
  } else if (status === 'published') {
    conditions.push(isNotNull(changelogEntries.publishedAt))
    conditions.push(lte(changelogEntries.publishedAt, now))
  }

  // Cursor-based pagination (cursor is the last entry ID); the keyset walks
  // the same (createdAt, id) order the page is sorted by, in either direction.
  if (cursor) {
    const cursorEntry = await db.query.changelogEntries.findFirst({
      where: eq(changelogEntries.id, cursor as ChangelogId),
      // Keep all six fractional digits so a tie is resolved by ID.
      columns: { id: true },
      extras: { cursorTime: sql<string>`${changelogEntries.createdAt}::text`.as('cursor_time') },
    })
    checkCursorAnchor(cursorEntry, params)
    if (cursorEntry) {
      const boundary = sql`${cursorEntry.cursorTime}::timestamptz`
      conditions.push(
        or(
          after(changelogEntries.createdAt, boundary),
          and(eq(changelogEntries.createdAt, boundary), after(changelogEntries.id, cursorEntry.id))
        )!
      )
    }
  }

  // Fetch entries
  const entries = await db.query.changelogEntries.findMany({
    where: and(...conditions),
    orderBy: [direction(changelogEntries.createdAt), direction(changelogEntries.id)],
    limit: limit + 1, // Fetch one extra to check hasMore
  })

  const hasMore = entries.length > limit
  const items = hasMore ? entries.slice(0, limit) : entries

  // Get principal IDs for author lookup
  const principalIds = items
    .map((e) => e.principalId)
    .filter((id): id is PrincipalId => id !== null)
  const authorMap = new Map<PrincipalId, ChangelogAuthor>()

  if (principalIds.length > 0) {
    const principals = await db.query.principal.findMany({
      where: inArray(principal.id, principalIds),
      columns: { id: true, displayName: true, avatarUrl: true },
    })
    for (const p of principals) {
      if (p.displayName) {
        authorMap.set(p.id, {
          id: p.id,
          name: p.displayName,
          avatarUrl: p.avatarUrl,
        })
      }
    }
  }

  // Get linked posts for all entries
  const entryIds = items.map((e) => e.id)
  const allLinkedPosts =
    entryIds.length > 0
      ? await db.query.changelogEntryPosts.findMany({
          where: inArray(changelogEntryPosts.changelogEntryId, entryIds),
          with: {
            post: {
              columns: {
                id: true,
                title: true,
                voteCount: true,
                statusId: true,
              },
            },
          },
        })
      : []

  // Group linked posts by changelog entry
  const linkedPostsMap = new Map<ChangelogId, typeof allLinkedPosts>()
  for (const lp of allLinkedPosts) {
    const existing = linkedPostsMap.get(lp.changelogEntryId) ?? []
    existing.push(lp)
    linkedPostsMap.set(lp.changelogEntryId, existing)
  }

  // Get status info for all linked posts
  const statusIds = new Set<PostStatusId>()
  allLinkedPosts.forEach((lp) => {
    if (lp.post.statusId) statusIds.add(lp.post.statusId)
  })

  const statusMap = new Map<PostStatusId, { name: string; color: string }>()
  if (statusIds.size > 0) {
    const statuses = await db.query.postStatuses.findMany({
      where: inArray(postStatuses.id, Array.from(statusIds) as PostStatusId[]),
      columns: { id: true, name: true, color: true },
    })
    statuses.forEach((s) => statusMap.set(s.id, { name: s.name, color: s.color }))
  }

  // Categories (labels) for all entries.
  const categoriesMap = await getCategoriesForEntries(entryIds)

  // Transform to output format
  const result: ChangelogEntryWithDetails[] = items.map((entry) => {
    const entryLinkedPosts = linkedPostsMap.get(entry.id) ?? []
    const entryCategories = categoriesMap.get(entry.id) ?? []
    return {
      id: entry.id,
      title: entry.title,
      content: entry.content,
      contentJson: contentJsonForClient(entry.contentJson),
      principalId: entry.principalId,
      publishedAt: entry.publishedAt,
      displayDate: entry.displayDate,
      featuredImageUrl: entry.featuredImageUrl
        ? resignStoredAssetUrl(entry.featuredImageUrl)
        : entry.featuredImageUrl,
      segmentIds: (entry.segmentIds ?? []) as ChangelogEntryWithDetails['segmentIds'],
      announceOnLauncher: entry.announceOnLauncher,
      notifyOnPublish: entry.notifyOnPublish,
      notificationClaimed: entry.notifiedAt !== null,
      locale: entry.locale,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      viewCount: entry.viewCount,
      author: entry.principalId ? (authorMap.get(entry.principalId) ?? null) : null,
      linkedPosts: entryLinkedPosts.map((lp) => ({
        id: lp.post.id,
        title: lp.post.title,
        voteCount: lp.post.voteCount,
        status: lp.post.statusId ? (statusMap.get(lp.post.statusId) ?? null) : null,
      })),
      categories: entryCategories.map((c) => ({ id: c.id, name: c.name, color: c.color })),
      status: computeStatus(entry.publishedAt),
    }
  })

  return {
    items: result,
    nextCursor: hasMore && items.length > 0 ? items[items.length - 1].id : null,
    hasMore,
  }
}

/**
 * Search posts with status category 'complete' for linking to changelogs
 *
 * @param params - Search parameters
 * @returns List of shipped posts matching the search query
 */
export async function searchShippedPosts(params: {
  query?: string
  boardId?: BoardId
  limit?: number
}): Promise<
  Array<{
    id: PostId
    title: string
    voteCount: number
    boardSlug: string
    authorName: string | null
    createdAt: Date
  }>
> {
  const { query, boardId, limit = 20 } = params

  // Get all status IDs with category 'complete'
  const completeStatuses = await db.query.postStatuses.findMany({
    where: eq(postStatuses.category, 'complete'),
    columns: { id: true },
  })

  if (completeStatuses.length === 0) {
    return []
  }

  const statusIds = completeStatuses.map((s) => s.id)

  // Build conditions
  const conditions = [inArray(posts.statusId, statusIds), isNull(posts.deletedAt)]

  if (boardId) {
    conditions.push(eq(posts.boardId, boardId))
  }

  // Search by title if query provided
  if (query?.trim()) {
    const searchTerm = `%${query.trim().toLowerCase()}%`
    conditions.push(sql`LOWER(${posts.title}) LIKE ${searchTerm}`)
  }

  // Fetch posts with board slug and author info
  const results = await db
    .select({
      id: posts.id,
      title: posts.title,
      voteCount: posts.voteCount,
      boardSlug: boards.slug,
      authorName: sql<string | null>`(
        SELECT m.display_name FROM ${principal} m
        WHERE m.id = ${posts.principalId}
      )`.as('author_name'),
      createdAt: posts.createdAt,
    })
    .from(posts)
    .innerJoin(boards, eq(boards.id, posts.boardId))
    .where(and(...conditions))
    .orderBy(desc(posts.voteCount), desc(posts.createdAt))
    .limit(limit)

  return results
}

/**
 * Rank published changelog entries by in-app view count, most-viewed first.
 * Drafts and scheduled entries are excluded — they've never been publicly
 * viewable, so their view_count is always zero and would only pad a ranking
 * that's meant to surface what readers actually engaged with.
 *
 * @param params - Ranking parameters
 * @returns Top entries ordered by view_count descending
 */
export async function listTopViewedChangelogs(
  params: { limit?: number } = {}
): Promise<TopViewedChangelogEntry[]> {
  const { limit = 5 } = params
  const now = new Date()

  const entries = await db.query.changelogEntries.findMany({
    where: and(
      isNull(changelogEntries.deletedAt),
      isNotNull(changelogEntries.publishedAt),
      lte(changelogEntries.publishedAt, now)
    ),
    orderBy: [desc(changelogEntries.viewCount), desc(changelogEntries.id)],
    limit,
    columns: { id: true, title: true, viewCount: true, publishedAt: true },
  })

  return entries.map((entry) => ({
    id: entry.id,
    title: entry.title,
    viewCount: entry.viewCount,
    publishedAt: entry.publishedAt as Date,
  }))
}
