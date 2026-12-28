/**
 * CSV import commit pipeline.
 *
 * Creates tags/posts (and, for rows carrying a source_id that matches a
 * prior import's post_external_links row, UPDATES the existing post instead
 * of duplicating it — §I2 idempotence). Row validation/resolution is shared
 * with the dry-run preview via `import-row-resolver.ts`.
 */

import Papa from 'papaparse'
import { z } from 'zod'
import {
  db,
  boards,
  posts,
  postStatuses,
  postTags,
  postTagAssignments,
  postExternalLinks,
  postVotes,
  eq,
  and,
  inArray,
} from '@/lib/server/db'
import {
  boardIdSchema,
  createId,
  type BoardId,
  type PostId,
  type PostTagId,
  type PostVoteId,
  type PrincipalId,
} from '@quackback/ids'
import { ValidationError } from '@/lib/shared/errors'
import {
  loadClosedBoards,
  refuseRowsOnClosedBoards,
  refuseUpdatesOfDeletedPosts,
  refuseUpdatesOnClosedBoards,
} from './import-board-guard'
import type { ImportInput, ImportResult, ImportRowError, ImportVoterRecord } from './types'
import { ImportUserResolver } from './user-resolver'
import {
  BATCH_SIZE,
  IMPORT_LINK_TYPE,
  loadRowContext,
  prepareRows,
  resolveAuthors,
  type ResolvedRow,
} from './import-row-resolver'
import {
  replaceImportedPosts,
  VOTE_SOURCE_TYPE,
  type PostReplacement,
  type ResolvedVoter,
} from './import-post-replacements'
import { assertImportWithinPlanLimits } from './import-plan-limits'
import { queuePostLanguageBackfill } from '@/lib/server/domains/posts/post-language.queue'

// Constants
export const MAX_ERRORS = 100

/**
 * Job data validation schema
 */
export const jobDataSchema = z.object({
  boardId: boardIdSchema,
  csvContent: z.string().min(1, 'CSV content is required'),
  totalRows: z.number().int().positive(),
})

/**
 * Result from processing a single batch of rows.
 */
export interface BatchResult {
  imported: number
  updated: number
  skipped: number
  errors: ImportRowError[]
  createdTags: string[]
  createdStatuses: string[]
  createdBoards: string[]
}

/**
 * Parse CSV content from base64-encoded string.
 */
export function parseCSV(csvContent: string): Record<string, string>[] {
  // Decode CSV content from base64
  const csvText = Buffer.from(csvContent, 'base64').toString('utf-8')

  // Parse CSV
  const parseResult = Papa.parse<Record<string, string>>(csvText, {
    header: true,
    skipEmptyLines: true,
    transformHeader: (header) => header.trim().toLowerCase().replace(/\s+/g, '_'),
  })

  if (parseResult.errors.length > 0) {
    throw new ValidationError(
      'VALIDATION_ERROR',
      `CSV parsing failed: ${parseResult.errors[0].message}`
    )
  }

  return parseResult.data
}

/**
 * Validate import input data.
 */
export function validateImportInput(
  data: ImportInput
): { success: true } | { success: false; error: string } {
  const validated = jobDataSchema.safeParse(data)
  if (!validated.success) {
    return { success: false, error: validated.error.issues[0].message }
  }
  return { success: true }
}

/**
 * Process a batch of CSV rows.
 *
 * This is the core business logic that processes a batch of rows,
 * creating tags and posts in the database. Rows carrying a `source_id` that
 * matches a prior import's post_external_links row are UPDATED in place
 * instead of creating a duplicate (§I2 idempotence).
 *
 * New records use pre-generated IDs. Replacements run in short transactions
 * so a failed vote or tag insert cannot leave a batch without its old rows.
 */
export async function processBatch(
  rows: Record<string, string>[],
  defaultBoardId: BoardId,
  startIndex: number,
  userResolver: ImportUserResolver,
  batchTagId?: PostTagId | null,
  voters?: Record<string, ImportVoterRecord[]>
): Promise<BatchResult> {
  const result: BatchResult = {
    imported: 0,
    updated: 0,
    skipped: 0,
    errors: [],
    createdTags: [],
    createdStatuses: [],
    createdBoards: [],
  }

  const ctx = await loadRowContext()
  const tagsToCreate = new Set<string>()
  const statusesToCreate = new Map<string, string>()
  const boardsToCreate = new Map<string, string>()

  const {
    validRows: prepared,
    errors,
    skipped,
  } = prepareRows(
    rows,
    defaultBoardId,
    startIndex,
    ctx,
    tagsToCreate,
    statusesToCreate,
    boardsToCreate
  )
  const validRows = await resolveAuthors(prepared, userResolver)
  result.errors = errors
  result.skipped = skipped

  // Auto-create boards/statuses the CSV references but that don't exist yet
  // (template-driven CSV flow: unknown values become new taxonomy with
  // schema-default access/settings, mirroring tag auto-creation below).
  // Direct inserts — deliberately not createBoard/createStatusFn, so bulk
  // imports don't fan out board/status events per row.
  // While boards are read-only no board is created: a new one is not kept open.
  const closed = await loadClosedBoards(ctx)
  for (const [slug, name] of boardsToCreate) {
    if (closed.open !== null || ctx.boardMap.has(slug)) continue
    const id = createId('board')
    await db.insert(boards).values({ id, name, slug })
    ctx.boardMap.set(slug, { id, slug })
    result.createdBoards.push(name)
  }

  let statusPosition = ctx.nextActiveStatusPosition
  for (const [slug, name] of statusesToCreate) {
    if (ctx.statusMap.has(slug)) continue
    const id = createId('post_status')
    await db.insert(postStatuses).values({
      id,
      name,
      slug,
      color: '#6b7280',
      category: 'active',
      position: statusPosition++,
    })
    ctx.statusMap.set(slug, { id, category: 'active', slug, name })
    result.createdStatuses.push(name)
  }

  // Point rows that referenced not-yet-existing values at the fresh ids.
  for (const { row } of validRows) {
    if (row.pendingBoardSlug) {
      const board = ctx.boardMap.get(row.pendingBoardSlug)
      if (board) {
        row.boardId = board.id
        row.boardSlug = board.slug
      }
    }
    if (row.pendingStatusSlug) {
      const status = ctx.statusMap.get(row.pendingStatusSlug)
      if (status) {
        row.statusId = status.id
        row.statusLabel = status.name
      }
    }
  }

  refuseRowsOnClosedBoards(validRows, ctx, closed, result)

  // Idempotence: match rows carrying a source_id against prior import links.
  const sourceIds = validRows.map(({ row }) => row.sourceId).filter((id): id is string => !!id)
  const existingLinks =
    sourceIds.length > 0
      ? await db.query.postExternalLinks.findMany({
          where: and(
            eq(postExternalLinks.integrationType, IMPORT_LINK_TYPE),
            inArray(postExternalLinks.externalId, sourceIds)
          ),
        })
      : []
  const postBySourceId = new Map(existingLinks.map((l) => [l.externalId, l.postId]))

  // Reserve an ID on the first occurrence so repeats in the same batch
  // use the same ordered replacements as repeats in a later batch.
  const toInsert: ResolvedRow[] = []
  const toUpdate: ResolvedRow[] = []
  const newPostIds: PostId[] = []
  for (const entry of validRows) {
    const { sourceId } = entry.row
    if (sourceId && postBySourceId.has(sourceId)) {
      toUpdate.push(entry)
      continue
    }
    const postId = createId('post')
    toInsert.push(entry)
    newPostIds.push(postId)
    if (sourceId) postBySourceId.set(sourceId, postId)
  }

  // A post already on a read-only board keeps its content and votes.
  await refuseUpdatesOnClosedBoards(toUpdate, postBySourceId, ctx, closed, result)
  await refuseUpdatesOfDeletedPosts(toUpdate, postBySourceId, result)

  // Pre-generate IDs for all new tags (no interactive transaction)
  const tagsToCreateArray = Array.from(tagsToCreate)
  const newTagIds = tagsToCreateArray.map(() => createId('post_tag'))
  const newTagsWithIds = tagsToCreateArray.map((name, index) => ({
    id: newTagIds[index],
    name,
    color: '#6b7280',
  }))
  const tagMap = ctx.tagMap
  for (const newTag of newTagsWithIds) {
    tagMap.set(newTag.name.toLowerCase(), { id: newTag.id })
  }

  // Real per-row voters (§I3): resolve each voter to a principal BEFORE the
  // flush below so their user+member rows land in the same batch insert.
  // Rows whose source_id has no entry here fall back to vote-count backfill.
  const votersBySourceId = new Map<string, ResolvedVoter[]>()
  if (voters) {
    // Only rows that will be written: a refused row creates no one.
    const writableRows = [...toInsert, ...toUpdate]
    await userResolver.preload(
      writableRows.flatMap(({ row }) => (row.sourceId ? (voters[row.sourceId] ?? []) : []))
    )
    for (const { row } of writableRows) {
      if (!row.sourceId) continue
      const rowVoters = voters[row.sourceId]
      if (!rowVoters?.length) continue
      const seen = new Set<PrincipalId>()
      const resolved: ResolvedVoter[] = []
      for (const voter of rowVoters) {
        if (!voter.email?.trim() && !voter.name?.trim()) continue
        const principalId = await userResolver.resolve(voter.email, voter.name ?? null)
        if (seen.has(principalId)) continue
        seen.add(principalId)
        resolved.push({
          principalId,
          createdAt: voter.createdAt ? new Date(voter.createdAt) : null,
        })
      }
      votersBySourceId.set(row.sourceId, resolved)
    }
  }

  // Flush any pending user+member creations before inserting posts
  await userResolver.flushPendingCreates()

  const postsToInsert = toInsert.map(({ row }, index) => {
    const rowVoters = row.sourceId ? votersBySourceId.get(row.sourceId) : undefined
    return {
      id: newPostIds[index],
      boardId: row.boardId,
      title: row.title,
      content: row.content,
      statusId: row.statusId,
      principalId: row.principalId,
      voteCount: rowVoters ? rowVoters.length : (row.voteCount ?? 0),
      createdAt: row.createdAt,
      updatedAt: row.createdAt,
    }
  })

  const externalLinksToInsert = toInsert
    .map(({ row }, index) => ({ row, postId: newPostIds[index] }))
    .filter(({ row }) => !!row.sourceId)
    .map(({ row, postId }) => ({
      id: createId('post_external_link'),
      postId,
      integrationType: IMPORT_LINK_TYPE,
      externalId: row.sourceId!,
      status: 'active',
    }))

  const postTagsToInsert: { postId: PostId; tagId: PostTagId }[] = []
  const postVotesToInsert: {
    id: PostVoteId
    postId: PostId
    principalId: PrincipalId
    sourceType: string
    createdAt: Date
  }[] = []
  for (let i = 0; i < toInsert.length; i++) {
    const { row } = toInsert[i]
    const postId = newPostIds[i]
    for (const tagName of row.tagNames) {
      const tag = tagMap.get(tagName.toLowerCase())
      if (tag) postTagsToInsert.push({ postId, tagId: tag.id })
    }
    if (batchTagId) postTagsToInsert.push({ postId, tagId: batchTagId })

    const rowVoters = row.sourceId ? votersBySourceId.get(row.sourceId) : undefined
    for (const voter of rowVoters ?? []) {
      postVotesToInsert.push({
        id: createId('post_vote'),
        postId,
        principalId: voter.principalId,
        sourceType: VOTE_SOURCE_TYPE,
        createdAt: voter.createdAt ?? row.createdAt,
      })
    }
  }

  // Insert new tags first
  if (newTagsWithIds.length > 0) {
    await db.insert(postTags).values(newTagsWithIds)
    result.createdTags = tagsToCreateArray
  }

  // Insert genuinely new posts
  if (postsToInsert.length > 0) {
    await db.insert(posts).values(postsToInsert)
    result.imported = postsToInsert.length
  }

  if (externalLinksToInsert.length > 0) {
    await db.insert(postExternalLinks).values(externalLinksToInsert)
  }

  if (postTagsToInsert.length > 0) {
    await db.insert(postTagAssignments).values(postTagsToInsert).onConflictDoNothing()
  }

  if (postVotesToInsert.length > 0) {
    await db.insert(postVotes).values(postVotesToInsert).onConflictDoNothing()
  }

  // UPDATE FROM needs one source row per post. Flush before a repeated
  // target so later CSV rows still see changes made by earlier ones,
  // including a blank cell that should preserve an earlier explicit value.
  const updates = new Map<PostId, PostReplacement>()
  for (const { row } of toUpdate) {
    const postId = postBySourceId.get(row.sourceId!)!
    if (updates.has(postId)) {
      await replaceImportedPosts(updates)
      updates.clear()
    }
    const tagIds: PostTagId[] = []
    for (const tagName of row.tagNames) {
      const tag = tagMap.get(tagName.toLowerCase())
      if (tag) tagIds.push(tag.id)
    }
    if (batchTagId) tagIds.push(batchTagId)
    updates.set(postId, { row, tagIds, voters: votersBySourceId.get(row.sourceId!) })
  }
  if (updates.size) await replaceImportedPosts(updates)
  result.updated = toUpdate.length

  return result
}

/**
 * Merge batch results into cumulative results.
 */
export function mergeResults(current: ImportResult, batch: BatchResult): ImportResult {
  return {
    imported: current.imported + batch.imported,
    updated: current.updated + batch.updated,
    skipped: current.skipped + batch.skipped,
    errors: [...current.errors, ...batch.errors].slice(0, MAX_ERRORS),
    createdTags: [...new Set([...current.createdTags, ...batch.createdTags])],
    createdStatuses: [...new Set([...current.createdStatuses, ...batch.createdStatuses])],
    createdBoards: [...new Set([...current.createdBoards, ...batch.createdBoards])],
  }
}

/**
 * Process an entire CSV import.
 */
export async function processImport(data: ImportInput): Promise<ImportResult> {
  const validation = validateImportInput(data)
  if (!validation.success) {
    throw new ValidationError('VALIDATION_ERROR', `Invalid import data: ${validation.error}`)
  }

  const rows = parseCSV(data.csvContent)
  await assertImportWithinPlanLimits(data, rows)
  let result: ImportResult = {
    imported: 0,
    updated: 0,
    skipped: 0,
    errors: [],
    createdTags: [],
    createdStatuses: [],
    createdBoards: [],
  }

  // Single UserResolver instance shared across all batches (caches email->principalId lookups)
  const userResolver = new ImportUserResolver()

  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const batch = rows.slice(i, i + BATCH_SIZE)
    const batchResult = await processBatch(
      batch,
      data.boardId,
      i,
      userResolver,
      data.batchTagId,
      data.voters
    )
    result = mergeResults(result, batchResult)
  }
  // Name the new and rewritten posts' languages on the worker.
  if (result.imported + result.updated > 0) await queuePostLanguageBackfill()

  return result
}
