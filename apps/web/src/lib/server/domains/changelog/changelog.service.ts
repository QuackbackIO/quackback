/* oxlint-disable max-lines -- notifyChangelogPublished builds the full email
   body payload in the publication transaction */
/**
 * Changelog Service - Core CRUD operations
 *
 * This service handles changelog entry operations:
 * - Create, update, delete changelog entries
 * - List and get changelog entries
 * - Link/unlink posts to changelog entries
 * - Publish, schedule, and unpublish entries
 */

import {
  db,
  changelogEntries,
  changelogEntryPosts,
  posts,
  principal,
  postStatuses,
  eq,
  and,
  asc,
  isNull,
  isNotNull,
  lte,
  gte,
  inArray,
  sql,
  type Transaction,
} from '@/lib/server/db'
import type { ChangelogId, PrincipalId, PostId } from '@quackback/ids'
import { ConflictError, NotFoundError, ValidationError } from '@/lib/shared/errors'
import { markdownToTiptapJson, projectContentJsonToMarkdown } from '@/lib/server/markdown-tiptap'
import { discardRehostedImages, rehostExternalImages } from '@/lib/server/content/rehost-images'
import { promoteInlineFiles } from '@/lib/server/domains/files/files.inline'
import { contentJsonForClient } from '@/lib/server/content/storage-read-urls'
import { resignStoredAssetUrl } from '@/lib/server/storage/s3'
import { changelogBodyHtml } from './changelog-email-body'
import {
  buildEventActor,
  dispatchChangelogPublished,
  type EventActor,
} from '@/lib/server/events/dispatch'
import { scheduleDispatch, cancelScheduledDispatch } from '@/lib/server/events/scheduler'
import { setEntryCategories, getCategoriesForEntries } from './changelog-category.service'
import { embedChangelogEntryOnPublish } from './changelog-embedding.service'
import { queueChangelogDrafts } from './changelog-upkeep'
import { logger } from '@/lib/server/logger'
import { nextTextRevision } from '@/lib/server/translation/text-revision'
import { createHash } from 'node:crypto'
import { kvGet, kvSetNx } from '@/lib/server/kv/pg-kv'
import { getMainLanguage } from '@/lib/server/domains/settings/settings.service'

import { isSameDay } from 'date-fns'
import { firstCharacters } from '@/lib/shared/utils/string'
import { isEmptyTiptapDoc } from '@/lib/shared/utils/is-empty-tiptap-doc'
import type {
  CreateChangelogInput,
  UpdateChangelogInput,
  ChangelogEntryWithDetails,
  PublishState,
  ChangelogAuthor,
  ChangelogLinkedPost,
} from './changelog.types'

const log = logger.child({ component: 'changelog' })

// ============================================================================
// Create
// ============================================================================

/**
 * Create a new changelog entry
 *
 * @param input - Changelog creation data
 * @param author - Author information
 * @returns Created changelog entry with details
 */
export async function createChangelog(
  input: CreateChangelogInput,
  author: { principalId: PrincipalId; name: string }
): Promise<ChangelogEntryWithDetails> {
  if (!input.attemptId) return saveNewEntry(input, author)

  // Re-read the entry before processing any staged uploads. A successful
  // save can consume the originals before the browser receives its answer.
  // The author stays outside the digest: it is an id, not a secret.
  const digest = createHash('sha256').update(JSON.stringify(input)).digest('hex')
  const key = `changelog:create:${author.principalId}:${digest}`
  const previous = await kvGet<ChangelogId>(key)
  if (previous) return getChangelogById(previous)

  // Two overlapping requests can both miss the read. Claim the attempt in
  // the entry transaction. Losing the race rolls back the second insert and
  // lets promoted.run discard its copies before we return the winning row.
  const duplicate = new Error('Changelog entry already created')
  try {
    return await saveNewEntry(input, author, async (tx, id) => {
      if (!(await kvSetNx(key, id, 24 * 60 * 60, { executor: tx }))) throw duplicate
    })
  } catch (error) {
    if (error !== duplicate) throw error
    const saved = await kvGet<ChangelogId>(key)
    if (!saved) throw error
    return getChangelogById(saved)
  }
}

async function saveNewEntry(
  input: CreateChangelogInput,
  author: { principalId: PrincipalId; name: string },
  claim?: (tx: Transaction, id: ChangelogId) => Promise<void>
): Promise<ChangelogEntryWithDetails> {
  // Validate input
  const title = input.title?.trim()
  const markdown = input.content?.trim() ?? ''
  const sourceJson = input.contentJson ?? null
  const jsonHasContent = sourceJson != null && !isEmptyTiptapDoc(sourceJson)

  if (!title) {
    throw new ValidationError('VALIDATION_ERROR', 'Title is required')
  }
  // The admin editor stores markdown from TipTap's serializer. That string can
  // be empty while contentJson still has a body (list-only docs, serializer
  // skips/throws on custom nodes). Reject only when both projections are empty.
  if (!markdown && !jsonHasContent) {
    throw new ValidationError('VALIDATION_ERROR', 'Content is required')
  }
  if (title.length > 200) {
    throw new ValidationError('VALIDATION_ERROR', 'Title must not exceed 200 characters')
  }

  // Determine publishedAt based on publish state
  const publishedAt = getPublishedAtFromState(input.publishState)
  const notify = input.notify ?? true

  if (input.displayDate != null) {
    if (input.publishState.type !== 'published') {
      throw new ValidationError(
        'VALIDATION_ERROR',
        'Display date can only be set on published changelog entries'
      )
    }
    validateDisplayDate(publishedAt, input.displayDate)
  }

  const displayDate =
    input.displayDate != null && input.publishState.type === 'published'
      ? normalizeDisplayDate(input.displayDate, publishedAt)
      : null

  // Create the changelog entry
  // Only the team writes changelog entries: any staged upload may be shown.
  const promoted = await promoteInlineFiles(
    jsonHasContent ? sourceJson : markdownToTiptapJson(markdown),
    {
      contentType: 'changelog',
      sender: { principalId: author.principalId, canAttachAnyFile: true },
    }
  )
  // The rest of the write runs inside: its failure deletes the copies made.
  const uploadedKeys: string[] = []
  const saving = promoted.run(async (parsedContentJson) => {
    const contentJson = await rehostExternalImages(parsedContentJson, {
      contentType: 'changelog',
      principalId: author.principalId,
      uploadedKeys,
    })

    // The language the entry is written in, read before the transaction: a
    // settings read inside it would take a second pooled connection.
    const locale = await getMainLanguage()

    // The entry, its links and its labels are written together: a failed link
    // write leaves no half-made entry behind.
    return db.transaction(async (tx) => {
      const [created] = await tx
        .insert(changelogEntries)
        .values({
          title,
          // Store the markdown projection of the canonical contentJson so every
          // consumer of the `content` column (webhooks, notifications) sees images.
          content: projectContentJsonToMarkdown(contentJson, markdown),
          contentJson,
          principalId: author.principalId,
          locale,
          publishedAt,
          notifyOnPublish: notify,
          ...(displayDate != null && { displayDate }),
          ...(input.featuredImageUrl != null && { featuredImageUrl: input.featuredImageUrl }),
          ...(input.segmentIds != null && { segmentIds: input.segmentIds }),
          ...(input.announceOnLauncher != null && { announceOnLauncher: input.announceOnLauncher }),
        })
        .returning()

      if (claim) await claim(tx, created.id)
      if (input.linkedPostIds && input.linkedPostIds.length > 0) {
        await linkPostsToChangelog(tx, created.id, input.linkedPostIds)
      }
      if (input.categoryIds && input.categoryIds.length > 0) {
        await setEntryCategories(created.id, input.categoryIds, tx)
      }
      // COMMIT may succeed even if its reply is lost. Keep those images.
      uploadedKeys.length = 0
      return created
    })
  })
  const entry = await saving.catch(async (error) => {
    if (uploadedKeys.length) await discardRehostedImages(uploadedKeys)
    throw error
  })

  // Keep the payload flag for older workers during an upgrade. Current workers
  // use the committed choice on the entry, even if this job never arrives.
  const actor = buildEventActor({ principalId: author.principalId })
  if (input.publishState.type === 'published') {
    notifyChangelogPublished(entry.id, actor).catch((err) =>
      log.error({ err }, 'failed to dispatch changelog published event')
    )
  } else if (input.publishState.type === 'scheduled' && publishedAt) {
    const delayMs = publishedAt.getTime() - Date.now()
    if (delayMs > 0) {
      scheduleDispatch({
        jobId: `changelog-publish--${entry.id}`,
        handler: '__changelog_publish__',
        delayMs,
        payload: { changelogId: entry.id, principalId: author.principalId, notify },
        actor,
      }).catch((err) => log.error({ err }, 'failed to schedule changelog publish job'))
    }
  }

  // Return with details
  return getChangelogById(entry.id)
}

// ============================================================================
// Update
// ============================================================================

/**
 * Update an existing changelog entry
 *
 * @param id - Changelog entry ID
 * @param input - Update data
 * @returns Updated changelog entry with details
 */
export async function updateChangelog(
  id: ChangelogId,
  input: UpdateChangelogInput,
  publisher?: { principalId: PrincipalId }
): Promise<ChangelogEntryWithDetails> {
  // Get existing entry (exclude soft-deleted)
  const existing = await db.query.changelogEntries.findFirst({
    where: and(eq(changelogEntries.id, id), isNull(changelogEntries.deletedAt)),
  })
  if (!existing) {
    throw new NotFoundError('CHANGELOG_NOT_FOUND', `Changelog entry with ID ${id} not found`)
  }

  // Validate input
  if (input.title !== undefined) {
    if (!input.title.trim()) {
      throw new ValidationError('VALIDATION_ERROR', 'Title cannot be empty')
    }
    if (input.title.length > 200) {
      throw new ValidationError('VALIDATION_ERROR', 'Title must be 200 characters or less')
    }
  }
  // Same rule as create: a body is required, and only refused when both the
  // markdown and the document are empty.
  const bodySent = input.contentJson !== undefined || input.content !== undefined
  const markdown = (input.content ?? '').trim()
  const jsonHasContent = input.contentJson != null && !isEmptyTiptapDoc(input.contentJson)
  if (bodySent && !markdown && !jsonHasContent) {
    throw new ValidationError('VALIDATION_ERROR', 'Content is required')
  }

  // Build update data
  const updateData: Record<string, unknown> = {
    updatedAt: new Date(),
  }

  if (input.title !== undefined) updateData.title = input.title.trim()
  // Only the team writes changelog entries: any staged upload may be shown.
  const promoted = await promoteInlineFiles(
    bodySent ? (jsonHasContent ? input.contentJson! : markdownToTiptapJson(markdown)) : null,
    {
      contentType: 'changelog',
      sender: { principalId: publisher?.principalId ?? null, canAttachAnyFile: true },
      previous: existing.contentJson,
    }
  )
  // The rest of the write runs inside: its failure deletes the copies made.
  const notifiedAt = await promoted.run(async (parsed) => {
    if (bodySent) {
      const contentJson = await rehostExternalImages(parsed!, {
        contentType: 'changelog',
        principalId: existing.principalId ?? undefined,
      })
      updateData.contentJson = contentJson
      updateData.content = projectContentJsonToMarkdown(
        contentJson,
        // Blank when the edit sent no markdown: the previous version's is not this document's.
        (input.content ?? '').trim(),
        existing.content
      )
    }

    // A `published` state without an explicit date on an entry that is already
    // live keeps the entry's date; only a draft or scheduled entry is stamped now.
    const nextPublishedAt =
      input.publishState === undefined
        ? existing.publishedAt
        : input.publishState.type === 'published' &&
            !input.publishState.publishAt &&
            existing.publishedAt &&
            existing.publishedAt <= new Date()
          ? existing.publishedAt
          : getPublishedAtFromState(input.publishState)

    if (input.displayDate !== undefined) {
      const publishedAtRef = nextPublishedAt
      // Clearing the override (null) is always allowed, so a stale display date
      // on a draft or scheduled entry can be removed.
      if (input.displayDate !== null) validateDisplayDate(publishedAtRef, input.displayDate)
      updateData.displayDate = normalizeDisplayDate(input.displayDate, publishedAtRef)
    }

    // Versions in other languages made from the old text now need an update.
    if (updateData.title !== undefined || updateData.content !== undefined) {
      updateData.textRevision = nextTextRevision(changelogEntries, {
        title: updateData.title as string | undefined,
        content: updateData.content as string | undefined,
      })
    }

    // Handle publish state change
    if (input.publishState !== undefined) {
      updateData.publishedAt = nextPublishedAt
    }
    if (input.notify !== undefined) {
      // A concurrent publisher may have claimed it since the editor loaded.
      // Preserve the choice that actually governed that first publication.
      updateData.notifyOnPublish = sql`CASE WHEN ${changelogEntries.notifiedAt} IS NULL
        THEN ${input.notify} ELSE ${changelogEntries.notifyOnPublish} END`
    }

    // featuredImageUrl: undefined leaves it, null clears it, a string replaces it.
    if (input.featuredImageUrl !== undefined) {
      updateData.featuredImageUrl = input.featuredImageUrl
    }

    // segmentIds: undefined leaves the targeting untouched; a provided list
    // (including []) replaces it wholesale.
    if (input.segmentIds !== undefined) {
      updateData.segmentIds = input.segmentIds
    }

    // announceOnLauncher: undefined leaves the choice untouched.
    if (input.announceOnLauncher !== undefined) {
      updateData.announceOnLauncher = input.announceOnLauncher
    }

    // The entry, its links and its labels change together: replacing the links
    // never leaves an entry with its old links deleted and the new ones unsaved.
    return db.transaction(async (tx) => {
      // Compare in the write itself. A concurrent save or claim may have
      // changed who will be notified since the editor opened the entry.
      const expected = input.expectedNotify
      const update = tx
        .update(changelogEntries)
        .set(updateData)
        .where(
          and(
            eq(changelogEntries.id, id),
            expected === undefined
              ? undefined
              : and(
                  isNull(changelogEntries.notifiedAt),
                  expected === null
                    ? isNull(changelogEntries.notifyOnPublish)
                    : eq(changelogEntries.notifyOnPublish, expected)
                )
          )
        )
      // Use the claim on the row we wrote. A scheduled publication can
      // finish while we prepare an edit.
      const [saved] = await update.returning({ notifiedAt: changelogEntries.notifiedAt })
      if (expected !== undefined && !saved) {
        throw new ConflictError(
          'CHANGELOG_NOTIFICATION_CHANGED',
          'Notification settings changed in another session. Review them before saving.'
        )
      }

      // Linked posts and labels are replaced in full when provided.
      if (input.linkedPostIds !== undefined) {
        await tx.delete(changelogEntryPosts).where(eq(changelogEntryPosts.changelogEntryId, id))
        if (input.linkedPostIds.length > 0) {
          await linkPostsToChangelog(tx, id, input.linkedPostIds)
        }
      }
      if (input.categoryIds !== undefined) {
        await setEntryCategories(id, input.categoryIds, tx)
      }
      return saved?.notifiedAt
    })
  })

  const now = new Date()
  // An explicit decision can also release a live entry on hold. Check the
  // current row in the claim without rewriting its date or cancelling a job
  // another editor may have scheduled in the meantime.
  const wasLive = existing.publishedAt !== null && existing.publishedAt <= now
  const reviewingLive =
    input.publishState === undefined &&
    input.expectedNotify === null &&
    input.notify !== undefined &&
    wasLive
  if (input.publishState !== undefined || reviewingLive) {
    const jobId = `changelog-publish--${id}`
    // The person publishing now, when known, so they are not told about their
    // own announcement; otherwise the entry's author.
    const actorPrincipalId = publisher?.principalId ?? existing.principalId
    const actor = actorPrincipalId
      ? buildEventActor({ principalId: actorPrincipalId })
      : { type: 'service' as const, displayName: 'system' }

    if (!input.publishState || input.publishState.type === 'published') {
      // Cancel any pending scheduled job, then announce. The helper's atomic
      // claim makes this a no-op if the entry was already announced.
      if (input.publishState) cancelScheduledDispatch(jobId).catch(() => {})
      notifyChangelogPublished(id, actor).catch((err) =>
        log.error({ err }, 'failed to dispatch changelog published event')
      )
    } else if (input.publishState.type === 'scheduled') {
      const newPublishedAt = getPublishedAtFromState(input.publishState)
      if (newPublishedAt) {
        const delayMs = newPublishedAt.getTime() - now.getTime()
        if (delayMs > 0) {
          scheduleDispatch({
            jobId,
            handler: '__changelog_publish__',
            delayMs,
            payload: {
              changelogId: id,
              principalId: actorPrincipalId,
              notify: input.notify ?? existing.notifyOnPublish ?? false,
            },
            actor,
          }).catch((err) => log.error({ err }, 'failed to schedule changelog publish job'))
        }
      }
    } else if (input.publishState.type === 'draft') {
      cancelScheduledDispatch(jobId).catch(() => {})
    }
  }

  // Re-embed on a content/title edit. The publish-transition
  // paths above already re-embed via `notifyChangelogPublished`; this covers an
  // entry only on its first announcement, even for a silent publication.
  // A live edit can send 'published' or, if the editor was open when the
  // entry went live, the original schedule. No new job will run for a past date.
  const textSent =
    input.contentJson !== undefined || input.content !== undefined || input.title !== undefined
  const newText =
    (updateData.title ?? existing.title) !== existing.title ||
    (updateData.content ?? existing.content) !== existing.content
  const republished =
    notifiedAt != null &&
    (input.publishState?.type === 'published' ||
      (input.publishState?.type === 'scheduled' && input.publishState.publishAt <= now))
  // Older publications have no stored choice. A claimed row still needs
  // fresh search content. An unclaimed hold waits for the editor's decision.
  const awaitingChoice = notifiedAt == null && existing.notifyOnPublish === null
  if (
    (input.publishState === undefined && textSent && !awaitingChoice) ||
    (republished && (newText || !wasLive))
  ) {
    void embedChangelogEntryOnPublish(id)
  }

  // For an unchanged live entry, retry only the translations that failed.
  void queueChangelogDrafts(id, { onlyFailed: wasLive && !newText })

  return getChangelogById(id)
}

// ============================================================================
// Delete
// ============================================================================

/**
 * Soft delete a changelog entry. publishedAt is preserved so cursor
 * pagination in public read paths still has a valid anchor when the
 * cursor row gets deleted mid-session. Visibility is enforced by the
 * shared `publicChangelogConditions` helper, which every public read
 * uses to filter out `deletedAt IS NOT NULL` rows.
 *
 * @param id - Changelog entry ID
 */
export async function deleteChangelog(id: ChangelogId): Promise<void> {
  const result = await db
    .update(changelogEntries)
    .set({ deletedAt: new Date() })
    .where(and(eq(changelogEntries.id, id), isNull(changelogEntries.deletedAt)))
    .returning()

  if (result.length === 0) {
    throw new NotFoundError('CHANGELOG_NOT_FOUND', `Changelog entry with ID ${id} not found`)
  }
}

// ============================================================================
// Read
// ============================================================================

/**
 * Get a changelog entry by ID with full details
 *
 * @param id - Changelog entry ID
 * @returns Changelog entry with details
 */
export async function getChangelogById(id: ChangelogId): Promise<ChangelogEntryWithDetails> {
  // Get the changelog entry (exclude soft-deleted)
  const entry = await db.query.changelogEntries.findFirst({
    where: and(eq(changelogEntries.id, id), isNull(changelogEntries.deletedAt)),
  })

  if (!entry) {
    throw new NotFoundError('CHANGELOG_NOT_FOUND', `Changelog entry with ID ${id} not found`)
  }

  // Get author info from principal's display fields
  let author: ChangelogAuthor | null = null
  if (entry.principalId) {
    const authorPrincipal = await db.query.principal.findFirst({
      where: eq(principal.id, entry.principalId),
      columns: { id: true, displayName: true, avatarUrl: true },
    })
    if (authorPrincipal?.displayName) {
      author = {
        id: authorPrincipal.id,
        name: authorPrincipal.displayName,
        avatarUrl: authorPrincipal.avatarUrl,
      }
    }
  }

  // Get linked posts
  const linkedPostRecords = await db.query.changelogEntryPosts.findMany({
    where: eq(changelogEntryPosts.changelogEntryId, id),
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

  // Get status info for linked posts
  const linkedPosts = await Promise.all(
    linkedPostRecords.map(async (lp): Promise<ChangelogLinkedPost> => {
      let status: { name: string; color: string } | null = null
      if (lp.post.statusId) {
        const statusRow = await db.query.postStatuses.findFirst({
          where: eq(postStatuses.id, lp.post.statusId),
          columns: { name: true, color: true },
        })
        if (statusRow) {
          status = { name: statusRow.name, color: statusRow.color }
        }
      }
      return {
        id: lp.post.id,
        title: lp.post.title,
        voteCount: lp.post.voteCount,
        status,
      }
    })
  )

  // Categories (labels) attached to this entry.
  const categoriesMap = await getCategoriesForEntries([id])
  const categories = (categoriesMap.get(id) ?? []).map((c) => ({
    id: c.id,
    name: c.name,
    color: c.color,
  }))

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
    author,
    linkedPosts,
    categories,
    status: computeStatus(entry.publishedAt),
  }
}

// ============================================================================
// Publish notification
// ============================================================================

/* The publish job and the reconciler claim both quiet and announced entries.
 * Only announcements need a wake if the publish job is missing. */
function unnotifiedConditions() {
  return [
    isNull(changelogEntries.notifiedAt),
    // Unresolved legacy schedules are public when due but need an explicit
    // choice before either path can announce them. Exclude them before LIMIT.
    isNotNull(changelogEntries.notifyOnPublish),
    isNotNull(changelogEntries.publishedAt),
    isNull(changelogEntries.deletedAt),
  ]
}

function liveUnnotifiedConditions(now: Date) {
  return [...unnotifiedConditions(), lte(changelogEntries.publishedAt, now)]
}

export async function nextChangelogAnnouncementAt(): Promise<Date | null> {
  const [entry] = await db
    .select({ publishedAt: changelogEntries.publishedAt })
    .from(changelogEntries)
    .where(
      and(
        ...unnotifiedConditions(),
        eq(changelogEntries.notifyOnPublish, true),
        // Older failures can still reconcile whenever the workspace is awake.
        gte(changelogEntries.publishedAt, new Date(Date.now() - 24 * 60 * 60_000))
      )
    )
    .orderBy(asc(changelogEntries.publishedAt))
    .limit(1)
  return entry?.publishedAt ?? null
}

/**
 * Announce a published changelog entry exactly once.
 *
 * Atomically claims the entry by flipping `notifiedAt` from null, and only
 * for an entry that is actually live (published, not future-dated, not
 * soft-deleted). Only the caller whose UPDATE matched a row dispatches, so
 * concurrent publish paths and the reconciler never double-notify. A failed
 * outbox write rolls back the claim before waiting edits see the row.
 *
 * Read the choice from UPDATE ... RETURNING. A quiet entry still takes the
 * claim and queues indexing and translations. A stale job cannot override a
 * later change, and recovery sees exactly the same choice as the job.
 *
 * Only a dispatched event counts as an announcement. Both successful
 * outcomes finish the publication. A skipped or failed attempt returns null.
 */
export async function notifyChangelogPublished(
  id: ChangelogId,
  actor: EventActor
): Promise<'announced' | 'quiet' | null> {
  let outcome: 'announced' | 'quiet' | null
  try {
    outcome = await db.transaction(async (tx) => {
      const now = new Date()
      const [claimed] = await tx
        .update(changelogEntries)
        .set({ notifiedAt: now })
        .where(and(eq(changelogEntries.id, id), ...liveUnnotifiedConditions(now)))
        .returning()

      if (!claimed) return null
      if (!claimed.notifyOnPublish) return 'quiet' as const

      const linkedPosts = await tx.query.changelogEntryPosts.findMany({
        where: eq(changelogEntryPosts.changelogEntryId, id),
        columns: { postId: true },
      })
      await dispatchChangelogPublished(
        actor,
        {
          id: claimed.id,
          title: claimed.title,
          contentPreview: firstCharacters(claimed.content, 200),
          contentHtml: changelogBodyHtml(claimed.content, claimed.contentJson),
          publishedAt: claimed.publishedAt!,
          linkedPostCount: linkedPosts.length,
        },
        tx
      )
      return 'announced' as const
    })
  } catch (err) {
    log.error({ err, changelog_id: id }, 'failed to dispatch changelog published event')
    return null
  }
  // Keep indexing and translation outside the lock, including for quiet entries.
  if (outcome) {
    void embedChangelogEntryOnPublish(id)
    void queueChangelogDrafts(id)
  }
  return outcome
}

/**
 * Safety net for publish notifications. Finds entries that are live but were
 * never announced (a dropped delayed-publish job, or a dispatch that failed
 * after the synchronous publish) and notifies each via {@link
 * notifyChangelogPublished}. Idempotent via that helper's atomic claim;
 * intended to run on an interval under a cross-instance sweep lock.
 *
 * @returns the number of entries announced this pass.
 */
export async function reconcileChangelogNotifications(): Promise<number> {
  const due = await db
    .select({ id: changelogEntries.id, principalId: changelogEntries.principalId })
    .from(changelogEntries)
    .where(and(...liveUnnotifiedConditions(new Date())))
    .orderBy(asc(changelogEntries.publishedAt))
    .limit(100)

  let notified = 0
  for (const entry of due) {
    const actor = entry.principalId
      ? buildEventActor({ principalId: entry.principalId })
      : { type: 'service' as const, displayName: 'scheduler' }
    if ((await notifyChangelogPublished(entry.id, actor)) === 'announced') notified++
  }
  return notified
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Link posts to a changelog entry
 */
async function linkPostsToChangelog(
  tx: Transaction,
  changelogId: ChangelogId,
  postIds: PostId[]
): Promise<void> {
  // Validate posts exist
  const existingPosts = await tx.query.posts.findMany({
    where: inArray(posts.id, postIds),
    columns: { id: true },
  })

  const existingPostIds = new Set(existingPosts.map((p) => p.id))
  // A post listed twice is linked once.
  const validPostIds = [...new Set(postIds)].filter((id) => existingPostIds.has(id))

  if (validPostIds.length > 0) {
    await tx.insert(changelogEntryPosts).values(
      validPostIds.map((postId) => ({
        changelogEntryId: changelogId,
        postId,
      }))
    )
  }
}

/**
 * Convert publish state to publishedAt timestamp
 */
function getPublishedAtFromState(state: PublishState): Date | null {
  switch (state.type) {
    case 'draft':
      return null
    case 'scheduled':
      return state.publishAt
    case 'published':
      return state.publishAt ?? new Date()
  }
}

/**
 * Compute status from publishedAt timestamp
 */
export function computeStatus(publishedAt: Date | null): 'draft' | 'scheduled' | 'published' {
  if (!publishedAt) return 'draft'
  if (publishedAt > new Date()) return 'scheduled'
  return 'published'
}

function normalizeDisplayDate(displayDate: Date | null, publishedAt: Date | null): Date | null {
  if (displayDate == null || publishedAt == null) return displayDate
  return isSameDay(displayDate, publishedAt) ? null : displayDate
}

function validateDisplayDate(publishedAt: Date | null, displayDate: Date | null): void {
  const now = new Date()
  if (!publishedAt || publishedAt > now) {
    throw new ValidationError(
      'VALIDATION_ERROR',
      'Display date can only be set on published changelog entries'
    )
  }
  if (displayDate !== null && displayDate > now) {
    throw new ValidationError('VALIDATION_ERROR', 'Display date cannot be in the future')
  }
}
