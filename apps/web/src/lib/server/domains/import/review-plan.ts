import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { type ImportRunId } from '@quackback/ids'
import {
  sql,
  inArray,
  settings,
  importRunReviews,
  importRecordLinks,
  type Transaction,
} from '@/lib/server/db'
import { ConflictError, PreconditionFailedError, ValidationError } from '@/lib/shared/errors'
import { supportedLanguagesOf } from '../settings/settings.languages'
import { reviewArticles, articleDigests } from './review-articles'
import { reviewFeedback, postDigests } from './review-feedback'
import {
  digest,
  PLAN_LIFETIME_SECONDS,
  reviewSummarySchema,
  type PlanInput,
  type ReviewSummary,
} from '../api/review-contract'

// Old receipts did not store a per-record digest. Keep their original
// comparison point when the first reviewed update advances the live link.
export const initialDigest = (link: Link) => link.targetDigest.split(':')[0]!
const latestDigest = (link: Link) => link.targetDigest.split(':').at(-1)!
export const stale = () =>
  new PreconditionFailedError('STALE_IMPORT', 'The import has changed. Review a new plan.')
type Link = typeof importRecordLinks.$inferSelect
type Receipt = typeof importRunReviews.$inferSelect
export type Context = {
  workspaceId: string
  maxPosts: number | null
  open: string[] | null
}
export type Review = { summary: ReviewSummary; items: Receipt['items'] }

export async function linksFor(tx: Transaction, keys: string[]) {
  const links = await tx
    .select()
    .from(importRecordLinks)
    .where(inArray(importRecordLinks.sourceKey, keys))
  return new Map(links.map((l) => [l.sourceKey, l]))
}

export function sourceRecordKey(
  workspace: string,
  account: string,
  kind: PlanInput['kind'],
  id: string
) {
  return digest([workspace, account, kind, id])
}

export function targetDigests(
  tx: Transaction,
  kind: PlanInput['kind'],
  ids: string[],
  paths?: Map<string, string>
) {
  return kind === 'article' ? articleDigests(tx, ids, paths) : postDigests(tx, ids)
}

// An apply can wait behind another import while the main language changes.
// Read the same row that the language change locks, and hold it through commit.
export async function lockImportSettings(tx: Transaction, workspaceId: string) {
  const [workspace] = await tx
    .select({
      id: settings.id,
      languageConfig: settings.languageConfig,
      helpCenterConfig: settings.helpCenterConfig,
    })
    .from(settings)
    .limit(1)
    .for('share')
  if (workspace?.id !== workspaceId) throw stale()
  return workspace
}

export async function prepare(
  tx: Transaction,
  ctx: Context,
  input: PlanInput,
  planId: ImportRunId,
  expiresAt: string
) {
  const workspace = await lockImportSettings(tx, input.workspaceId)
  const records = input.records.map((record) => ({
    key: sourceRecordKey(ctx.workspaceId, input.account, input.kind, record.id),
    value: digest([
      input.kind === 'post' ? input.boardId : [input.categoryId, input.authorId],
      record,
    ]),
  }))
  if (new Set(records.map((r) => r.key)).size !== records.length)
    throw new ValidationError('IMPORT_DUPLICATE', 'Each source ID may occur only once.')
  const links = await linksFor(
    tx,
    records.map((r) => r.key)
  )
  const digests = await targetDigests(
    tx,
    input.kind,
    [...links.values()].map((l) => l.targetId)
  )
  const existing = new Map<number, string>()
  const adding: number[] = []
  const updating: number[] = []
  const sync = input.kind === 'article' && input.updateDrafts === true
  const updates: NonNullable<ReviewSummary['updates']> = []
  const items: Receipt['items'] = records.map(({ key, value }, i) => {
    const original = input.kind === 'post' ? { historicalVotes: input.records[i]!.voteCount } : {}
    const link = links.get(key)
    if (!link) {
      adding.push(i)
      return { key, action: 'created', ...original }
    }
    if (link.kind !== input.kind || (!sync && link.inputDigest !== value))
      throw new ConflictError(
        'IMPORT_SOURCE_CHANGED',
        'An imported source record changed. It cannot be overwritten by this transfer.',
        { record: i + 1 }
      )
    if (digests.get(link.targetId) !== latestDigest(link))
      throw new ConflictError(
        'IMPORT_TARGET_CHANGED',
        'A previous destination record is missing or changed.',
        { record: i + 1 }
      )
    existing.set(i, link.targetId)
    if (sync && link.inputDigest !== value) {
      updating.push(i)
      updates.push({
        record: i + 1,
        articleId: link.targetId,
        previous: latestDigest(link),
        proposed: value,
      })
      return { key, action: 'updated' }
    }
    return { key, action: 'unchanged', ...original }
  })
  const adapter =
    input.kind === 'post'
      ? await reviewFeedback(tx, input, adding.length, ctx)
      : await reviewArticles(
          tx,
          input,
          supportedLanguagesOf(workspace).defaultLanguage,
          existing,
          updating
        )
  const proposed = {
    planId,
    expiresAt,
    kind: input.kind,
    workspaceId: ctx.workspaceId,
    sourceDigest: input.sourceDigest,
    mappingDigest: input.mappingDigest,
    destination: adapter.destination,
    excluded: input.excluded,
    ...(input.kind === 'post'
      ? { historicalVotes: items.reduce((sum, item) => sum + (item.historicalVotes ?? 0), 0) }
      : {}),
    ...(sync ? { updates } : {}),
    totals: {
      rows: items.length,
      create: adding.length,
      ...(sync ? { update: updating.length } : {}),
      unchanged: existing.size - updating.length,
    },
  }
  const summary = reviewSummarySchema.parse({
    ...proposed,
    // Include the link state even when a second sync would update exactly
    // the same number of pages. A concurrent sync cannot rebase this plan.
    snapshot: digest(
      sync
        ? [
            proposed,
            records,
            items,
            [...existing].map(([i, id]) => [
              i,
              id,
              digests.get(id),
              links.get(records[i]!.key)?.inputDigest,
            ]),
          ]
        : [proposed, records, items]
    ),
  })
  async function commit() {
    const ids = await adapter.create(
      adding,
      new Date(Date.parse(expiresAt) - PLAN_LIFETIME_SECONDS * 1000)
    )
    const actual = await targetDigests(tx, input.kind, [
      ...ids,
      ...updating.map((i) => existing.get(i)!),
    ])
    const created: Link[] = adding.map((index, j) => {
      const targetId = ids[j]!
      const targetDigest = actual.get(targetId)
      if (!targetDigest) throw stale()
      return {
        kind: input.kind,
        sourceKey: records[index]!.key,
        inputDigest: records[index]!.value,
        targetId,
        targetDigest,
      }
    })
    if (created.length) await tx.insert(importRecordLinks).values(created)
    if (updating.length) {
      const rows = updating.map((i) => {
        const record = records[i]!
        const previous = links.get(record.key)!
        const after = actual.get(previous.targetId)
        if (!after) throw stale()
        return sql`(${record.key},${record.value},${previous.inputDigest},${previous.targetDigest},${initialDigest(previous) + ':' + after})`
      })
      const saved =
        await tx.execute(sql`UPDATE ${importRecordLinks} SET input_digest=v.input,target_digest=v.target
       FROM (VALUES ${sql.join(rows, sql`, `)}) AS v(key,input,old_input,old_target,target)
       WHERE ${importRecordLinks.sourceKey}=v.key AND ${importRecordLinks.inputDigest}=v.old_input
         AND ${importRecordLinks.targetDigest}=v.old_target RETURNING ${importRecordLinks.sourceKey}`)
      if (getExecuteRows(saved).length !== updating.length) throw stale()
    }
    // Verification of this receipt is permanently tied to this version.
    if (input.kind === 'article') {
      const createdTargets = new Map(created.map((link) => [link.sourceKey, link.targetDigest]))
      for (const [i, item] of items.entries()) {
        const target = existing.get(i)
        const current = target
          ? (actual.get(target) ?? digests.get(target))
          : createdTargets.get(item.key)
        if (!current) throw stale()
        item.targetDigest = current
      }
    }
  }
  return { summary, items, commit }
}
