/**
 * Plan caps for a CSV import run. The commit path inserts boards and posts
 * directly (no per-row events), so it never passes through the board and post
 * services' count gates; this check applies the same `maxBoards` / `maxPosts`
 * caps to the whole run before the first write, so a refused run leaves
 * nothing half-imported.
 */
import {
  and,
  boards,
  db,
  eq,
  inArray,
  isNull,
  postExternalLinks,
  posts,
  sql,
  type Database,
  type Transaction,
} from '@/lib/server/db'
import { TierLimitError } from '@/lib/server/errors/tier-limit-error'
import { getTierLimits } from '@/lib/server/domains/settings/tier-limits.service'
import { getCloudConfig } from '@/lib/server/domains/settings/cloud/cloud.service'
import { PLAN_CATALOGUE } from '@/lib/server/domains/settings/cloud/cloud.types'
import { notTestPrincipal } from '@/lib/server/test-data'
import type { ImportInput } from './types'
import { BATCH_SIZE, IMPORT_LINK_TYPE, loadRowContext, prepareRows } from './import-row-resolver'

/** "Not imported: the Free plan allows 1 board." Names the plan when billing sets the cap. */
async function refusalMessage(noun: 'board' | 'post', max: number): Promise<string> {
  const { plan } = await getCloudConfig()
  const who = plan ? `the ${PLAN_CATALOGUE[plan].name} plan` : 'this workspace'
  return `Not imported: ${who} allows ${max} ${noun}${max === 1 ? '' : 's'}.`
}

/**
 * Throws a TierLimitError when the run would create more boards or posts than
 * the plan allows. Rows that update a previously imported post do not count.
 * Does nothing when both limits are unlimited.
 */
export async function assertImportWithinPlanLimits(
  data: ImportInput,
  rows: Record<string, string>[]
): Promise<void> {
  const limits = await getTierLimits()
  if (limits.maxBoards === null && limits.maxPosts === null) return

  const ctx = await loadRowContext()
  const tagsToCreate = new Set<string>()
  const statusesToCreate = new Map<string, string>()
  const boardsToCreate = new Map<string, string>()
  const uniqueSourceIds = new Set<string>()
  let withoutSourceId = 0

  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const { validRows } = prepareRows(
      rows.slice(i, i + BATCH_SIZE),
      data.boardId,
      i,
      ctx,
      tagsToCreate,
      statusesToCreate,
      boardsToCreate
    )
    for (const { row } of validRows) {
      if (row.sourceId) uniqueSourceIds.add(row.sourceId)
      else withoutSourceId++
    }
  }

  if (limits.maxBoards !== null && boardsToCreate.size > 0) {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(boards)
      .where(isNull(boards.deletedAt))
    const current = row?.count ?? 0
    if (current + boardsToCreate.size > limits.maxBoards) {
      throw new TierLimitError({
        limit: 'maxBoards',
        current,
        max: limits.maxBoards,
        message: await refusalMessage('board', limits.maxBoards),
      })
    }
  }

  const validCount = withoutSourceId + uniqueSourceIds.size
  if (limits.maxPosts !== null && validCount > 0) {
    const sourceIds = [...uniqueSourceIds]
    const linked =
      sourceIds.length > 0
        ? await db.query.postExternalLinks.findMany({
            where: and(
              eq(postExternalLinks.integrationType, IMPORT_LINK_TYPE),
              inArray(postExternalLinks.externalId, sourceIds)
            ),
          })
        : []
    const updating = new Set(linked.map((l) => l.externalId))
    const adding = validCount - sourceIds.filter((id) => updating.has(id)).length
    const current = await countPostsForImport(db)
    if (adding > 0 && current + adding > limits.maxPosts) {
      throw new TierLimitError({
        limit: 'maxPosts',
        current,
        max: limits.maxPosts,
        message: await refusalMessage('post', limits.maxPosts),
      })
    }
  }
}

/** The same quota definition for the admin wizard and a reviewed import transaction. */
export async function countPostsForImport(executor: Database | Transaction) {
  const [row] = await executor
    .select({ count: sql<number>`count(*)::int` })
    .from(posts)
    .where(and(isNull(posts.deletedAt), notTestPrincipal(posts.principalId)))
  return row?.count ?? 0
}
