import { parseTypeId } from '../api/validation'
import { createId, type KbArticleId, type ImportRunId } from '@quackback/ids'
import {
  db,
  eq,
  and,
  sql,
  importRuns,
  importRunReviews,
  helpCenterArticles,
  type Database,
  type Transaction,
} from '@/lib/server/db'
import { assertApiPermissions, type ApiAuthContext } from '@/lib/server/domains/api/auth'
import { assertImportAccess } from '../api/review-access'
import { apiWorkspaceId } from '@/lib/server/domains/api/identity'
import { isFeatureEnabled } from '@/lib/server/domains/settings/settings.service'
import { supportedLanguagesOf } from '../settings/settings.languages'
import { getTierLimits } from '@/lib/server/domains/settings/tier-limits.service'
import { openBoardIds } from '@/lib/server/domains/plan-limits/plan-limits.service'
import { encrypt, decrypt } from '@/lib/server/encryption'
import { kvSet, kvGet, kvDel } from '@/lib/server/kv/pg-kv'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { articleDestination } from './review-articles'

import {
  PLAN_LIFETIME_SECONDS,
  planInputSchema,
  draftDiffQuery,
  reviewSummarySchema,
  type PlanInput,
  type DocsInput,
  type ApplyInput,
  type ReviewSummary,
} from '../api/review-contract'
import {
  initialDigest,
  lockImportSettings,
  stale,
  type Context,
  type Review,
  linksFor,
  targetDigests,
  prepare,
} from './review-plan'
export { sourceRecordKey } from './review-plan'

const purpose = 'reviewed-import-v1'
const cacheKey = (id: string) => 'reviewed-import:v2:' + id
// Plans from a server that kept them for one hour. That server would date posts
// wrongly from a 24-hour plan, so new plans use a key it does not read.
const hourKey = (id: string) => 'reviewed-import:' + id
const unavailable = () =>
  new NotFoundError('IMPORT_NOT_FOUND', 'The review is unavailable or expired.')

export async function checkWebsiteDestination(
  auth: ApiAuthContext,
  input: Pick<DocsInput, 'workspaceId' | 'categoryId' | 'authorId'>
) {
  await context(auth, { kind: 'article', workspaceId: input.workspaceId })
  return db.transaction(async (tx) => {
    const workspace = await lockImportSettings(tx, input.workspaceId)
    await articleDestination(tx, input)
    return supportedLanguagesOf(workspace).defaultLanguage
  })
}

async function context(
  auth: ApiAuthContext,
  input: Exclude<PlanInput, DocsInput> | Pick<DocsInput, 'kind' | 'workspaceId'>
): Promise<Context> {
  assertImportAccess(auth, input.kind)
  const workspaceId = await apiWorkspaceId()
  if (workspaceId !== input.workspaceId) throw stale()
  if (input.kind === 'article') {
    if (!(await isFeatureEnabled('helpCenter'))) throw unavailable()
    return { workspaceId, maxPosts: null, open: null }
  }
  if (input.visibility === 'public') assertApiPermissions(auth, [PERMISSIONS.POST_APPROVE])
  if (input.records.some((row) => row.status))
    assertApiPermissions(auth, [PERMISSIONS.POST_SET_STATUS])
  if (input.records.some((row) => row.tags.length))
    assertApiPermissions(auth, [PERMISSIONS.POST_SET_TAGS])
  if (input.records.some((row) => row.voteCount))
    assertApiPermissions(auth, [PERMISSIONS.POST_VOTE_ON_BEHALF])
  const [limits, open] = await Promise.all([getTierLimits(), openBoardIds()])
  return { workspaceId, maxPosts: limits.maxPosts, open }
}

// No run, customer, taxonomy or content writes during preview. Only a bounded,
// encrypted, workspace-scoped selection survives until apply or expiry.
export async function stageImport(auth: ApiAuthContext, input: PlanInput) {
  const ctx = await context(auth, input)
  const planId = createId('import_run')
  const stagedAt = Date.now()
  const expiresAt = new Date(stagedAt + PLAN_LIFETIME_SECONDS * 1000).toISOString()
  const summary = await db.transaction(
    async (tx) => (await prepare(tx, ctx, input, planId, expiresAt)).summary
  )
  const payload = JSON.stringify({
    key: auth.apiKey.id,
    actor: auth.principalId,
    input,
    summary,
    stagedAt,
  })
  await kvSet(cacheKey(planId), encrypt(payload, purpose), PLAN_LIFETIME_SECONDS)
  return summary
}

async function staged(auth: ApiAuthContext, planId: ImportRunId) {
  const encrypted =
    (await kvGet<string>(cacheKey(planId))) ?? (await kvGet<string>(hourKey(planId)))
  if (!encrypted) throw unavailable()
  let data
  try {
    const value = JSON.parse(decrypt(encrypted, purpose))
    if (value.key !== auth.apiKey.id || value.actor !== auth.principalId) throw unavailable()
    const summary = reviewSummarySchema.parse(value.summary)
    data = {
      summary,
      input: planInputSchema.parse(value.input),
      // One-hour plans stored only the expiry.
      stagedAt: new Date(
        typeof value.stagedAt === 'number'
          ? value.stagedAt
          : Date.parse(summary.expiresAt) - 60 * 60 * 1000
      ),
    }
  } catch {
    throw unavailable()
  }
  if (data.summary.planId !== planId || Date.parse(data.summary.expiresAt) <= Date.now())
    throw unavailable()
  assertImportAccess(auth, data.input.kind)
  return data
}

async function completed(
  executor: Database | Transaction,
  auth: ApiAuthContext,
  id: ImportRunId
): Promise<Review | null> {
  const [row] = await executor
    .select({ summary: importRunReviews.summary, items: importRunReviews.items })
    .from(importRunReviews)
    .innerJoin(importRuns, eq(importRuns.id, importRunReviews.runId))
    .where(
      and(eq(importRunReviews.runId, id), eq(importRuns.initiatedByPrincipalId, auth.principalId))
    )
  if (!row) return null
  const summary = reviewSummarySchema.parse(row.summary)
  assertImportAccess(auth, summary.kind)
  return { summary, items: row.items }
}

// A second client may commit this review and clear staging between the
// receipt lookup and the KV read. Recheck only on a missing review so the
// loser of that race can still recover the original acknowledgement.
async function resolveReview(auth: ApiAuthContext, id: ImportRunId) {
  const done = await completed(db, auth, id)
  if (done) return done
  try {
    return await staged(auth, id)
  } catch (error) {
    if (error instanceof NotFoundError) {
      const receipt = await completed(db, auth, id)
      if (receipt) return receipt
    }
    throw error
  }
}

// Explicit single-record read. Keep source text encrypted in staging only.
export async function draftDifference(auth: ApiAuthContext, id: string, url: URL) {
  const planId = parseTypeId<ImportRunId>(id, 'import_run', 'plan ID')
  const parsed = draftDiffQuery.safeParse(Object.fromEntries(url.searchParams))
  if (!parsed.success)
    throw new ValidationError('VALIDATION_ERROR', 'Specify a one-based record in this review')
  const record = Number(parsed.data.record)
  const { input, summary } = await staged(auth, planId)
  const change = summary.updates?.find((entry) => entry.record === record)
  if (input.kind !== 'article' || !input.updateDrafts || !change) throw unavailable()
  const row = input.records[record - 1]!
  const ctx = await context(auth, input)
  return db.transaction(async (tx) => {
    const current = await prepare(tx, ctx, input, planId, summary.expiresAt)
    if (current.summary.snapshot !== summary.snapshot) throw stale()
    const [before] = await tx
      .select({ title: helpCenterArticles.title, content: helpCenterArticles.content })
      .from(helpCenterArticles)
      .where(eq(helpCenterArticles.id, change.articleId as KbArticleId))
    if (!before) throw unavailable()
    return {
      planId,
      workspaceId: summary.workspaceId,
      snapshot: summary.snapshot,
      record,
      articleId: change.articleId,
      before,
      source: { title: row.title, content: row.content },
    }
  })
}

export async function readReview(auth: ApiAuthContext, id: ImportRunId) {
  return (await resolveReview(auth, id)).summary
}

function status(summary: ReviewSummary) {
  return { runId: summary.planId, status: 'completed' as const, summary }
}

// One bounded transaction per plan. Serialize only reviewed commits in this
// database. The durable primary keys also protect concurrent plans, retries
// and a disconnect after commit. No webhook, email or live activity replay.
export async function applyImport(auth: ApiAuthContext, request: ApplyInput) {
  const id = request.planId as ImportRunId
  const replay = (review: Review) => {
    if (review.summary.snapshot !== request.snapshot) throw stale()
    return status(review.summary)
  }
  const resolved = await resolveReview(auth, id)
  if (!('input' in resolved)) return replay(resolved)
  const { summary, input } = resolved
  if (summary.snapshot !== request.snapshot) throw stale()
  const ctx = await context(auth, input)
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('quackback:reviewed-import'))`)
    const existing = await completed(tx, auth, id)
    if (existing) return replay(existing)
    if (Date.parse(summary.expiresAt) <= Date.now()) throw unavailable()
    const current = await prepare(tx, ctx, input, id, summary.expiresAt)
    if (current.summary.snapshot !== summary.snapshot) throw stale()
    await current.commit(resolved.stagedAt)
    const totals = summary.totals
    await tx.insert(importRuns).values({
      id,
      source: 'api',
      fileName: input.kind === 'post' ? 'reviewed-posts' : 'draft-articles',
      initiatedByPrincipalId: auth.principalId,
      status: 'completed',
      finishedAt: new Date(),
      totals: {
        rows: totals.rows,
        created: totals.create,
        skipped: totals.unchanged,
        updated: totals.update ?? 0,
        errors: 0,
      },
    })
    await tx.insert(importRunReviews).values({ runId: id, summary, items: current.items })
    return status(summary)
  })
  // Expiry remains the fallback if the cache is unavailable after commit.
  await Promise.all([kvDel(cacheKey(id)), kvDel(hourKey(id))]).catch(() => {})
  return result
}

export async function importStatus(auth: ApiAuthContext, id: ImportRunId) {
  const review = await completed(db, auth, id)
  if (!review) throw unavailable()
  return status(review.summary)
}

export async function verifyImport(auth: ApiAuthContext, id: ImportRunId) {
  return db.transaction(async (tx) => {
    const review = await completed(tx, auth, id)
    if (!review) throw unavailable()
    const { items, summary } = review
    const mappings = await linksFor(
      tx,
      items.map((i) => i.key)
    )
    const paths = new Map<string, string>()
    const digests = await targetDigests(
      tx,
      summary.kind,
      [...mappings.values()].map((link) => link.targetId),
      paths
    )
    const records = items.map(({ key, action, historicalVotes, targetDigest }, i) => {
      const link = mappings.get(key)
      const current = link && digests.get(link.targetId)
      const match =
        !link || !current
          ? 'missing'
          : current === (targetDigest ?? initialDigest(link))
            ? 'matched'
            : 'changed'
      const targetPath = match === 'matched' && link ? paths.get(link.targetId) : undefined
      return {
        record: i + 1,
        sourceKey: key,
        action,
        ...(targetPath ? { targetPath } : {}),
        ...(historicalVotes !== undefined ? { historicalVotes } : {}),
        targetId: link?.targetId ?? null,
        match,
      }
    })
    const matched = records.filter((r) => r.match === 'matched').length
    return { ...status(summary), records, matched, complete: matched === summary.totals.rows }
  })
}
