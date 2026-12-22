/**
 * Server Functions for Changelog Operations
 *
 * These functions handle changelog CRUD operations via TanStack Start server functions.
 */

import { createServerFn, createServerOnlyFn } from '@tanstack/react-start'
import type { BoardId, ChangelogCategoryId, ChangelogId, PostId, SegmentId } from '@quackback/ids'
// Note: BoardId is only used for searchShippedPosts filtering
import { sanitizeTiptapContent } from '@/lib/server/sanitize-tiptap'
import { isValidTypeId } from '@quackback/ids'
import { NotFoundError } from '@/lib/shared/errors'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { requireAuth, getOptionalAuth, policyActorFromAuth } from './auth-helpers'
import { resolvePortalAccessForRequest } from './portal-access'
import {
  createChangelog,
  updateChangelog,
  deleteChangelog,
  getChangelogById,
} from '@/lib/server/domains/changelog/changelog.service'
import {
  listChangelogs,
  listTopViewedChangelogs,
  searchShippedPosts,
} from '@/lib/server/domains/changelog/changelog.query'
import {
  getPublicChangelogById,
  listPublicChangelogs,
} from '@/lib/server/domains/changelog/changelog.public'
import { isChangelogOpenTo } from '@/lib/server/domains/changelog/changelog.audience'
import type { Actor } from '@/lib/server/policy/types'
import type { PublishState } from '@/lib/server/domains/changelog'
import { z } from 'zod'
import {
  createChangelogSchema,
  updateChangelogSchema,
  listChangelogsSchema,
  getChangelogSchema,
  deleteChangelogSchema,
  listPublicChangelogsSchema,
  topViewedChangelogsSchema,
} from '@/lib/shared/schemas/changelog'
import { toIsoString, toIsoStringOrNull } from '@/lib/shared/utils'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'changelog' })

// ============================================================================
// Admin Server Functions (Require Auth)
// ============================================================================

/**
 * Create a new changelog entry
 */
export const createChangelogFn = createServerFn({ method: 'POST' })
  .validator(createChangelogSchema)
  .handler(async ({ data }) => {
    log.debug({ title: data.title, publish_state: data.publishState }, 'create changelog')
    const auth = await requireAuth({ permission: PERMISSIONS.CHANGELOG_MANAGE })

    // Get author name from user via member
    const authorName = auth.user.name

    const entry = await createChangelog(
      {
        ...(data.attemptId && { attemptId: data.attemptId }),
        title: data.title,
        content: data.content,
        contentJson: data.contentJson
          ? sanitizeTiptapContent(data.contentJson, { keepPipelineMedia: true })
          : null,
        linkedPostIds: (data.linkedPostIds ?? []) as PostId[],
        categoryIds: data.categoryIds as ChangelogCategoryId[] | undefined,
        publishState: data.publishState as PublishState,
        ...(data.displayDate !== undefined && { displayDate: data.displayDate }),
        ...(data.featuredImageUrl !== undefined && { featuredImageUrl: data.featuredImageUrl }),
        ...(data.segmentIds !== undefined && { segmentIds: data.segmentIds as SegmentId[] }),
        ...(data.announceOnLauncher !== undefined && {
          announceOnLauncher: data.announceOnLauncher,
        }),
        notify: data.notify,
      },
      {
        principalId: auth.principal.id,
        name: authorName,
      }
    )

    return {
      ...entry,
      createdAt: toIsoString(entry.createdAt),
      updatedAt: toIsoString(entry.updatedAt),
      publishedAt: toIsoStringOrNull(entry.publishedAt),
      displayDate: toIsoStringOrNull(entry.displayDate),
    }
  })

/**
 * Update an existing changelog entry
 */
export const updateChangelogFn = createServerFn({ method: 'POST' })
  .validator(updateChangelogSchema)
  .handler(async ({ data }) => {
    log.debug({ changelog_id: data.id }, 'update changelog')
    const auth = await requireAuth({ permission: PERMISSIONS.CHANGELOG_MANAGE })

    const entry = await updateChangelog(
      data.id as ChangelogId,
      {
        expectedNotify: data.expectedNotify,
        title: data.title,
        content: data.content,
        contentJson: data.contentJson
          ? sanitizeTiptapContent(data.contentJson, { keepPipelineMedia: true })
          : undefined,
        linkedPostIds: data.linkedPostIds as PostId[] | undefined,
        categoryIds: data.categoryIds as ChangelogCategoryId[] | undefined,
        publishState: data.publishState as PublishState | undefined,
        ...(data.displayDate !== undefined && { displayDate: data.displayDate }),
        ...(data.featuredImageUrl !== undefined && { featuredImageUrl: data.featuredImageUrl }),
        ...(data.segmentIds !== undefined && { segmentIds: data.segmentIds as SegmentId[] }),
        ...(data.announceOnLauncher !== undefined && {
          announceOnLauncher: data.announceOnLauncher,
        }),
        notify: data.notify,
      },
      { principalId: auth.principal.id }
    )

    return {
      ...entry,
      createdAt: toIsoString(entry.createdAt),
      updatedAt: toIsoString(entry.updatedAt),
      publishedAt: toIsoStringOrNull(entry.publishedAt),
      displayDate: toIsoStringOrNull(entry.displayDate),
    }
  })

/**
 * Delete a changelog entry
 */
export const deleteChangelogFn = createServerFn({ method: 'POST' })
  .validator(deleteChangelogSchema)
  .handler(async ({ data }) => {
    log.debug({ changelog_id: data.id }, 'delete changelog')
    // Soft delete (sets deletedAt) — safe for members to perform.
    await requireAuth({ permission: PERMISSIONS.CHANGELOG_MANAGE })

    await deleteChangelog(data.id as ChangelogId)

    return { success: true }
  })

/**
 * Get a changelog entry by ID (admin view - includes drafts)
 */
export const getChangelogFn = createServerFn({ method: 'GET' })
  .validator(getChangelogSchema)
  .handler(async ({ data }) => {
    log.debug({ changelog_id: data.id }, 'get changelog')
    await requireAuth({ permission: PERMISSIONS.CHANGELOG_VIEW_DRAFT })

    const entry = await getChangelogById(data.id as ChangelogId)
    const { editorContentJson } =
      await import('@/lib/server/domains/changelog/changelog-editor-doc')

    return {
      ...entry,
      contentJson: editorContentJson(entry.contentJson, entry.content),
      createdAt: toIsoString(entry.createdAt),
      updatedAt: toIsoString(entry.updatedAt),
      publishedAt: toIsoStringOrNull(entry.publishedAt),
      displayDate: toIsoStringOrNull(entry.displayDate),
    }
  })

/**
 * List changelog entries (admin view - includes drafts and scheduled)
 */
export const listChangelogsFn = createServerFn({ method: 'GET' })
  .validator(listChangelogsSchema)
  .handler(async ({ data }) => {
    log.debug({ status: data.status, limit: data.limit }, 'list changelogs')
    await requireAuth({ permission: PERMISSIONS.CHANGELOG_VIEW_DRAFT })

    const result = await listChangelogs({
      status: data.status,
      filterText: data.filterText,
      cursor: data.cursor,
      limit: data.limit,
      sort: data.sort,
    })

    return {
      ...result,
      items: result.items.map((entry) => ({
        ...entry,
        createdAt: toIsoString(entry.createdAt),
        updatedAt: toIsoString(entry.updatedAt),
        publishedAt: toIsoStringOrNull(entry.publishedAt),
        displayDate: toIsoStringOrNull(entry.displayDate),
      })),
    }
  })

// ============================================================================
// Public Server Functions (No Auth Required)
// ============================================================================

/**
 * The reader the public changelog serves, or null when it serves them
 * nothing: the portal lets the caller in, the Changelog product is on and
 * the changelog audience allows them (Settings > Changelog > Visibility).
 * The portal reads, the widget reads and the label list all ask it, so a
 * private portal or a product switched off holds on every surface.
 */
export const resolveChangelogReader = createServerOnlyFn(async function resolveChangelogReader(
  authCtx: Awaited<ReturnType<typeof getOptionalAuth>>
): Promise<Actor | null> {
  const access = await resolvePortalAccessForRequest()
  if (!access.granted) {
    log.debug('portal access denied')
    return null
  }
  const actor = await policyActorFromAuth(authCtx)
  if (!(await isChangelogOpenTo(actor))) {
    log.debug('changelog closed to this reader')
    return null
  }
  return actor
})

/**
 * The reader's page language. The widget sends the language it shows, which
 * its host page may set; the portal's is resolved from the request as the
 * page resolves it: the chosen language, then the browser's, then the main
 * language.
 */
async function changelogReaderOf(pageLocale: string | undefined) {
  const [{ changelogReaderFor }, { normalizeLocale }] = await Promise.all([
    import('@/lib/server/domains/changelog/changelog-reader-version'),
    import('@/lib/shared/i18n'),
  ])
  const given = pageLocale ? normalizeLocale(pageLocale) : null
  if (given) return changelogReaderFor(given)
  try {
    const { getPortalLocaleFn } = await import('./locale')
    return await changelogReaderFor(await getPortalLocaleFn())
  } catch (err) {
    // Outside a request (a script or test calling the read directly) the
    // entries read in their own language.
    log.debug({ err }, 'changelog reader language unresolved')
    return null
  }
}

/**
 * Get a published changelog entry by ID (public view)
 */
export const runGetPublicChangelog = createServerOnlyFn(async function runGetPublicChangelog(
  authCtx: Awaited<ReturnType<typeof getOptionalAuth>>,
  data: z.infer<typeof getChangelogSchema> & { locale?: string }
) {
  log.debug({ changelog_id: data.id }, 'get public changelog')
  // Anything that is not a changelog TypeID (e.g. a guessed /changelog/rss
  // path) cannot name an entry: not found, without hitting the parser.
  if (!isValidTypeId(data.id, 'changelog')) {
    throw new NotFoundError(
      'CHANGELOG_NOT_FOUND',
      `Published changelog entry with ID ${data.id} not found`
    )
  }
  // Same not-found shape as a missing entry when the changelog is closed
  // to this reader.
  const actor = await resolveChangelogReader(authCtx)
  if (!actor) {
    throw new NotFoundError(
      'CHANGELOG_NOT_FOUND',
      `Published changelog entry with ID ${data.id} not found`
    )
  }

  const entry = await getPublicChangelogById(
    data.id as ChangelogId,
    actor,
    await changelogReaderOf(data.locale)
  )

  return {
    ...entry,
    publishedAt: toIsoString(entry.publishedAt),
  }
})

export const getPublicChangelogFn = createServerFn({ method: 'GET' })
  .validator(getChangelogSchema)
  .handler(async ({ data }) => runGetPublicChangelog(await getOptionalAuth(), data))

/** The published entries this caller may read, with publish times as ISO
 *  strings and each entry's announce choice (the widget's alone). */
async function listReadableChangelogs(
  authCtx: Awaited<ReturnType<typeof getOptionalAuth>>,
  data: z.infer<typeof listPublicChangelogsSchema> & { locale?: string }
) {
  const actor = await resolveChangelogReader(authCtx)
  if (!actor) return { items: [], nextCursor: null, hasMore: false }

  const result = await listPublicChangelogs(
    {
      cursor: data.cursor,
      limit: data.limit,
    },
    actor,
    await changelogReaderOf(data.locale)
  )

  return {
    ...result,
    items: result.items.map((entry) => ({
      ...entry,
      publishedAt: toIsoString(entry.publishedAt),
    })),
  }
}

/**
 * List published changelog entries (public view)
 */
export const runListPublicChangelogs = createServerOnlyFn(async function runListPublicChangelogs(
  authCtx: Awaited<ReturnType<typeof getOptionalAuth>>,
  data: z.infer<typeof listPublicChangelogsSchema>
) {
  log.debug({ limit: data.limit }, 'list public changelogs')
  const result = await listReadableChangelogs(authCtx, data)
  // The announce choice is for the widget's launcher card, not the portal.
  return {
    ...result,
    items: result.items.map(({ announceOnLauncher: _announce, ...entry }) => entry),
  }
})

/**
 * The widget's changelog list: the public list, plus the announce choice of
 * each entry kept out of the card above the launcher, and the server's time,
 * which a visitor's first load records as the point after which entries are
 * new. The choice is left off announced entries (most of them), as the frame
 * reads a missing one as announced and the list is part of the widget page.
 */
export const runListWidgetChangelogs = createServerOnlyFn(async function runListWidgetChangelogs(
  authCtx: Awaited<ReturnType<typeof getOptionalAuth>>,
  data: z.infer<typeof listPublicChangelogsSchema> & { locale?: string }
) {
  log.debug({ limit: data.limit }, 'list widget changelogs')
  const serverTime = new Date().toISOString()
  const result = await listReadableChangelogs(authCtx, data)
  return {
    ...result,
    items: result.items.map(
      ({ announceOnLauncher, ...entry }): typeof entry & { announceOnLauncher?: false } =>
        announceOnLauncher ? entry : { ...entry, announceOnLauncher: false }
    ),
    serverTime,
  }
})

export const listPublicChangelogsFn = createServerFn({ method: 'GET' })
  .validator(listPublicChangelogsSchema)
  .handler(async ({ data }) => runListPublicChangelogs(await getOptionalAuth(), data))

// ============================================================================
// Shipped Posts Search (for linking)
// ============================================================================

const searchShippedPostsSchema = z.object({
  query: z.string().optional(),
  boardId: z.string().optional(),
  limit: z.number().int().positive().max(50).optional(),
})

/**
 * Search posts with status category 'complete' for linking to changelogs
 */
export const searchShippedPostsFn = createServerFn({ method: 'GET' })
  .validator(searchShippedPostsSchema)
  .handler(async ({ data }) => {
    log.debug({ query: data.query, board_id: data.boardId }, 'search shipped posts')
    await requireAuth({ permission: PERMISSIONS.CHANGELOG_MANAGE })

    return searchShippedPosts({
      query: data.query,
      boardId: data.boardId as BoardId | undefined,
      limit: data.limit,
    })
  })

// ============================================================================
// Analytics (Admin, Auth Required)
// ============================================================================

/**
 * Rank published changelog entries by in-app view count (admin "Top viewed"
 * table). Same view gate as the list — a member who can see drafts can see
 * which published entries readers actually engaged with.
 */
export const topViewedChangelogsFn = createServerFn({ method: 'GET' })
  .validator(topViewedChangelogsSchema)
  .handler(async ({ data }) => {
    log.debug({ limit: data.limit }, 'list top viewed changelogs')
    await requireAuth({ permission: PERMISSIONS.CHANGELOG_VIEW_DRAFT })

    const entries = await listTopViewedChangelogs({ limit: data.limit })

    return entries.map((entry) => ({
      ...entry,
      publishedAt: toIsoString(entry.publishedAt),
    }))
  })
