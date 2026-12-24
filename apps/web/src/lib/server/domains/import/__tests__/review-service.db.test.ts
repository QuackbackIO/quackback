import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type ImportRunId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  boards,
  eq,
  settings,
  principal,
  user,
  posts,
  importRuns,
  importRecordLinks,
  importRunReviews,
  postTags,
  postStatuses,
  postTagAssignments,
  helpCenterCategories,
  helpCenterArticles,
  type TiptapContent,
} from '@/lib/server/db'
import { ALL_PERMISSIONS, PERMISSIONS } from '@/lib/shared/permissions'
import { API_KEY_SCOPES } from '@/lib/shared/api-key-scopes'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import type { ApiAuthContext } from '@/lib/server/domains/api/auth'
import { kvGet, kvSet } from '@/lib/server/kv/pg-kv'
import { stageImport, applyImport, importStatus, readReview, verifyImport } from '../review-service'
import { reviewErrorResponse } from '../../api/review-response'
import {
  digest,
  planInputSchema,
  type FeedbackInput,
  type DocsInput,
  type ReviewSummary,
} from '../../api/review-contract'

const controls = vi.hoisted(() => ({ maxPosts: null as number | null, articles: true }))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/secret-key', () => ({ activeSecretKey: () => 'a'.repeat(64) }))
vi.mock('@/lib/server/domains/settings/tier-limits.service', () => ({
  getTierLimits: async () => ({ maxPosts: controls.maxPosts }),
}))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getMainLanguage: async () => 'en',
  isFeatureEnabled: async () => controls.articles,
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.service', () => ({
  openBoardIds: async () => null,
}))

let onLock: (() => void) | undefined
let draftUpdates = 0
const fixture = await createDbTestFixture({
  logger: {
    logQuery(query) {
      if (query.includes('pg_advisory_xact_lock') && query.includes('quackback:reviewed-import'))
        onLock?.()
      if (/^\s*update\s+"?kb_articles"?\s/i.test(query)) draftUpdates++
    },
  },
})
const workspaceId = createId('workspace')
const boardId = createId('board')
const categoryId = createId('kb_category')
const authorId = createId('principal')
const actor = createId('principal')
const auth: ApiAuthContext = {
  apiKey: {
    id: createId('api_key'),
    kind: 'workspace',
    name: 'Test importer',
    keyPrefix: 'qb_test',
    createdById: null,
    principalId: actor,
    scopes: null,
    lastUsedAt: null,
    expiresAt: null,
    createdAt: new Date(),
    revokedAt: null,
  },
  principalId: actor,
  principal: null,
  permissions: new Set(ALL_PERMISSIONS),
  role: 'admin',
  importMode: false,
}
const common = {
  version: 1 as const,
  workspaceId,
  account: digest('canny:acme'),
  sourceDigest: digest('source'),
  mappingDigest: digest('mapping'),
  excluded: { columns: 0, tables: 0, relatedRecords: 0, authorEmails: 0, voteTotals: 0 },
}
const feedback: FeedbackInput = {
  ...common,
  kind: 'post',
  boardId,
  visibility: 'private',
  records: [
    {
      id: digest('1'),
      title: 'First request',
      content: 'Export secret',
      authorName: 'Historical Person',
      authorKey: digest('local'),
      tags: [],
      voteCount: 20,
      createdAt: '2024-01-01T00:00:00.000Z',
    },
  ],
}
const article = (i: number, total: number) => ({
  id: digest(i),
  title: 'Guide ' + i,
  content: 'A paragraph with a [reference](page-' + ((i + 1) % total) + '.md).',
  links: [{ url: 'page-' + ((i + 1) % total) + '.md', target: digest((i + 1) % total) }],
})
const docs: DocsInput = {
  ...common,
  kind: 'article',
  categoryId,
  authorId,
  records: [article(0, 2), article(1, 2)],
}
const run = (summary: ReviewSummary) =>
  applyImport(auth, { planId: summary.planId, snapshot: summary.snapshot })
const stage = (input: FeedbackInput | DocsInput) => stageImport(auth, planInputSchema.parse(input))

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  controls.maxPosts = null
  controls.articles = true
  const userId = createId('user')
  await testDb.insert(user).values({ id: userId, name: 'Editor', email: userId + '@example.org' })
  await testDb.insert(principal).values([
    { id: actor, role: 'admin', type: 'service', createdAt: new Date() },
    { id: authorId, userId, role: 'admin', type: 'user', createdAt: new Date() },
  ])
  await testDb.insert(settings).values({
    id: workspaceId,
    name: 'Test workspace',
    slug: 'cli-' + workspaceId,
    createdAt: new Date(),
  })
  await testDb.insert(boards).values({
    id: boardId,
    name: 'Review',
    slug: 'review-' + boardId,
    access: { ...DEFAULT_BOARD_ACCESS, view: 'team' },
  })
  await testDb
    .insert(helpCenterCategories)
    .values({ id: categoryId, name: 'Documentation', slug: categoryId })
})
afterEach(() => fixture.rollback())
afterAll(() => fixture.close())

describe('reviewed imports', () => {
  it.each([
    PERMISSIONS.SETTINGS_MANAGE,
    PERMISSIONS.POST_VIEW_PRIVATE,
    PERMISSIONS.POST_CREATE,
    PERMISSIONS.POST_SET_AUTHOR,
    PERMISSIONS.POST_APPROVE,
    PERMISSIONS.POST_SET_STATUS,
    PERMISSIONS.POST_SET_TAGS,
    PERMISSIONS.POST_VOTE_ON_BEHALF,
  ])('rechecks %s on a public import with a status, tags and votes', async (missing) => {
    await testDb.update(boards).set({ access: DEFAULT_BOARD_ACCESS }).where(eq(boards.id, boardId))
    const [status] = await testDb
      .select()
      .from(postStatuses)
      .where(eq(postStatuses.isDefault, true))
    const tagId = createId('post_tag')
    await testDb.insert(postTags).values({ id: tagId, name: 'cli-' + tagId })
    const input: FeedbackInput = {
      ...feedback,
      visibility: 'public',
      records: [{ ...feedback.records[0]!, status: status!.slug, tags: ['cli-' + tagId] }],
    }
    const revoked = { ...auth, permissions: new Set(ALL_PERMISSIONS.filter((p) => p !== missing)) }
    const review = await stage(input)
    await expect(stageImport(revoked, input)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining(missing),
    })
    await expect(applyImport(revoked, review)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining(missing),
    })
    expect(await testDb.select().from(posts).where(eq(posts.boardId, boardId))).toEqual([])
  })
  it('rechecks the independent article read scope and destination permissions', async () => {
    const review = await stage(docs)
    for (const missing of [
      PERMISSIONS.SETTINGS_MANAGE,
      PERMISSIONS.HELP_CENTER_MANAGE,
      'read:article',
    ] as const) {
      const revoked: ApiAuthContext =
        missing === 'read:article'
          ? {
              ...auth,
              apiKey: {
                ...auth.apiKey,
                scopes: API_KEY_SCOPES.filter((k) => k !== missing && k !== 'write:article'),
              },
            }
          : { ...auth, permissions: new Set(ALL_PERMISSIONS.filter((p) => p !== missing)) }
      await expect(stageImport(revoked, docs)).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: expect.stringContaining(missing),
      })
      await expect(applyImport(revoked, review)).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: expect.stringContaining(missing),
      })
    }
    expect(
      await testDb
        .select()
        .from(helpCenterArticles)
        .where(eq(helpCenterArticles.categoryId, categoryId))
    ).toEqual([])
  })
  it('keeps committed receipts, verification and replay with the initiating principal', async () => {
    const review = await stage(docs)
    const receipt = await run(review)
    const other = {
      ...auth,
      principalId: authorId,
      apiKey: { ...auth.apiKey, id: createId('api_key'), principalId: authorId },
    }
    const id = receipt.runId as ImportRunId
    for (const read of [importStatus, verifyImport, readReview]) {
      await expect(read(other, id)).rejects.toMatchObject({ code: 'IMPORT_NOT_FOUND' })
    }
    await expect(applyImport(other, review)).rejects.toMatchObject({ code: 'IMPORT_NOT_FOUND' })
    expect(await importStatus(auth, id)).toEqual(receipt)
  })
  it('refuses a plan that expires while waiting for the commit lock', async () => {
    const review = await stage(feedback)
    const now = vi.spyOn(Date, 'now')
    try {
      onLock = () => now.mockReturnValue(Date.parse(review.expiresAt))
      await expect(run(review)).rejects.toMatchObject({ code: 'IMPORT_NOT_FOUND' })
      expect(Date.now()).toBe(Date.parse(review.expiresAt))
    } finally {
      onLock = undefined
      now.mockRestore()
    }
    expect(await testDb.select().from(posts).where(eq(posts.boardId, boardId))).toEqual([])
    expect(
      await testDb
        .select()
        .from(importRuns)
        .where(eq(importRuns.id, review.planId as ImportRunId))
    ).toEqual([])
  })
  const invalidArticles: [string, Partial<DocsInput['records'][number]>][] = [
    ['IMPORT_LOCALE', { locale: 'fr' }],
    [
      'IMPORT_CODE',
      { content: '- Example\n\n\t~~~text\n  const title = "example"\n\t~~~\n', links: [] },
    ],
    ['IMPORT_ASSET', { content: '![Diagram](https://example.test/diagram.png)', links: [] }],
    ['IMPORT_LINK', { content: '[Missing](other.md)', links: [] }],
    ['IMPORT_LINK', { content: '[Local](#missing)', links: [] }],
    [
      'IMPORT_LINK',
      {
        content: '[Other](page-0.md#missing)',
        links: [{ url: 'page-0.md#missing', target: digest(0) }],
      },
    ],
  ]
  it.each(invalidArticles)(
    'reports the source record for %s in the second of three articles (case %#)',
    async (code, change) => {
      const records = [article(0, 3), { ...article(1, 3), ...change }, article(2, 3)]
      const error = await stage({ ...docs, records }).catch((e: unknown) => e)
      expect(error).toMatchObject({ code, cause: { record: 2 } })
      const response = reviewErrorResponse(error)
      expect(response.status).toBe(400)
      const body = await response.json()
      expect(body.error.code).toBe(code)
      expect(body.error.details).toEqual({ record: 2 })
    }
  )

  it('requires the main language and never takes over an unrelated article slug', async () => {
    await expect(
      stage({ ...docs, records: docs.records.map((r) => ({ ...r, locale: 'fr' })) })
    ).rejects.toMatchObject({ code: 'IMPORT_LOCALE' })
    const review = await stage(docs)
    const slug = 'guide-0-' + digest([docs.account, docs.records[0]!.id]).slice(0, 12)
    await testDb.insert(helpCenterArticles).values({
      id: createId('kb_article'),
      categoryId,
      principalId: authorId,
      locale: 'en',
      slug,
      title: 'Unrelated',
      position: 0,
      content: 'Original',
    })
    await expect(run(review)).rejects.toMatchObject({ code: 'IMPORT_SLUG' })
    await expect(stage(docs)).rejects.toMatchObject({ code: 'IMPORT_SLUG' })
    expect(
      await testDb
        .select({ content: helpCenterArticles.content })
        .from(helpCenterArticles)
        .where(eq(helpCenterArticles.categoryId, categoryId))
    ).toEqual([{ content: 'Original' }])
  })
  it.each([
    ['a changed source link', 'STALE_IMPORT'],
    ['an article leaving draft state', 'IMPORT_LINK'],
  ] as const)('rolls back a draft edit after preparation with %s', async (_, code) => {
    const { prepare, sourceRecordKey } = await import('../review-plan')
    const id = (await run(await stage(docs))).runId as ImportRunId
    const original = await verifyImport(auth, id)
    const changes: DocsInput = {
      ...docs,
      updateDrafts: true,
      records: docs.records.map((r, i) =>
        i === 0 ? { ...r, content: 'Revised ' + r.content } : r
      ),
    }
    const review = await stage(changes)
    const key = sourceRecordKey(workspaceId, docs.account, 'article', docs.records[0]!.id)
    await expect(
      testDb.transaction(async (tx) => {
        const plan = await prepare(
          tx,
          { workspaceId, maxPosts: null, open: null },
          changes,
          review.planId as ImportRunId,
          review.expiresAt
        )
        expect(plan.summary.totals.update).toBe(1)
        // Simulate a failed write guard in the same savepoint. Another connection
        // would wait on the article's shared lock until this transaction finished.
        if (code === 'STALE_IMPORT') {
          await tx
            .update(importRecordLinks)
            .set({ inputDigest: digest('newer') })
            .where(eq(importRecordLinks.sourceKey, key))
        } else {
          await tx
            .update(helpCenterArticles)
            .set({ publishedAt: new Date() })
            .where(eq(helpCenterArticles.categoryId, categoryId))
        }
        await plan.commit()
      })
    ).rejects.toMatchObject({ code })
    expect((await verifyImport(auth, id)).records).toEqual(original.records)
    await expect(run(review)).resolves.toMatchObject({ runId: review.planId })
  })

  it('encrypts the selection and keeps the preview out of the import hub and customer tables', async () => {
    const review = await stage(feedback)
    expect(review.totals).toEqual({ rows: 1, create: 1, unchanged: 0 })
    const blob = await kvGet('reviewed-import:' + review.planId)
    expect(typeof blob).toBe('string')
    expect(JSON.stringify([review, blob])).not.toMatch(
      /Export secret|Historical Person|First request/
    )
    expect(await testDb.select().from(posts).where(eq(posts.boardId, boardId))).toEqual([])
    expect(
      await testDb
        .select()
        .from(importRuns)
        .where(eq(importRuns.id, review.planId as ImportRunId))
    ).toEqual([])
    expect(await readReview(auth, review.planId as ImportRunId)).toEqual(review)
    expect(
      await testDb.select().from(principal).where(eq(principal.displayName, 'Historical Person'))
    ).toEqual([])
  })

  it('replays a lost acknowledgement once, then reconciles a fresh plan and detects edits', async () => {
    const tagId = createId('post_tag')
    await testDb.insert(postTags).values({ id: tagId, name: 'cli-' + tagId })
    const input: FeedbackInput = {
      ...feedback,
      records: [{ ...feedback.records[0]!, tags: ['cli-' + tagId] }],
    }
    const review = await stage(input)
    const receipt = await run(review)
    const id = receipt.runId as ImportRunId
    expect(await kvGet('reviewed-import:' + id)).toBeNull()
    expect(await run(review)).toEqual(receipt)
    expect(await importStatus(auth, id)).toEqual(receipt)
    expect(await readReview(auth, id)).toEqual(review)
    const stored = await testDb.select().from(posts).where(eq(posts.boardId, boardId))
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({ voteCount: 20, createdAt: new Date('2024-01-01T00:00:00Z') })
    const [author] = await testDb
      .select()
      .from(principal)
      .where(eq(principal.id, stored[0]!.principalId))
    expect(author).toMatchObject({
      userId: null,
      type: 'anonymous',
      role: 'user',
      contactEmail: null,
      displayName: 'Historical Person',
    })
    expect(
      await testDb
        .select()
        .from(postTagAssignments)
        .where(eq(postTagAssignments.postId, stored[0]!.id))
    ).toHaveLength(1)
    const report = await verifyImport(auth, id)
    expect(report).toMatchObject({
      complete: true,
      matched: 1,
      summary: { historicalVotes: 20 },
      records: [{ historicalVotes: 20, targetId: stored[0]!.id, match: 'matched' }],
    })
    const next = await stage(input)
    expect(next.totals).toEqual({ rows: 1, create: 0, unchanged: 1 })
    expect((await run(next)).status).toBe('completed')
    const changed = { ...input, records: [{ ...input.records[0]!, title: 'Edited upstream' }] }
    await expect(stage(changed)).rejects.toMatchObject({ code: 'IMPORT_SOURCE_CHANGED' })
    await testDb.update(posts).set({ title: 'Edited here' }).where(eq(posts.id, stored[0]!.id))
    expect(await verifyImport(auth, id)).toMatchObject({
      complete: false,
      matched: 0,
      records: [{ match: 'changed' }],
    })
    await expect(stage(input)).rejects.toMatchObject({ code: 'IMPORT_TARGET_CHANGED' })
    await testDb.update(posts).set({ deletedAt: new Date() }).where(eq(posts.id, stored[0]!.id))
    expect((await verifyImport(auth, id)).records[0]?.match).toBe('missing')
    await expect(stage(input)).rejects.toMatchObject({ code: 'IMPORT_TARGET_CHANGED' })
  })

  it('detects audience changes after a transfer, including soft-deleted boards', async () => {
    const id = (await run(await stage(feedback))).runId as ImportRunId
    await testDb.update(boards).set({ access: DEFAULT_BOARD_ACCESS }).where(eq(boards.id, boardId))
    expect(await verifyImport(auth, id)).toMatchObject({
      complete: false,
      matched: 0,
      records: [{ match: 'changed' }],
    })
    await testDb.update(boards).set({ deletedAt: new Date() }).where(eq(boards.id, boardId))
    expect((await verifyImport(auth, id)).records[0]?.match).toBe('missing')
  })

  it('keeps identical IDs from different accounts separate and refuses racing stale plans', async () => {
    const a = await stage(feedback)
    const b = await stage(feedback)
    await run(a)
    await expect(run(b)).rejects.toMatchObject({ code: 'STALE_IMPORT' })
    await run(await stage({ ...feedback, account: digest('canny:other') }))
    expect(await testDb.select().from(posts).where(eq(posts.boardId, boardId))).toHaveLength(2)
  })

  it('rechecks authority, storage integrity, visibility, quota and closed boards', async () => {
    const review = await stage(feedback)
    const key = 'reviewed-import:' + review.planId
    const req = { planId: review.planId, snapshot: review.snapshot }
    const revoked = {
      ...auth,
      permissions: new Set(ALL_PERMISSIONS.filter((p) => p !== PERMISSIONS.POST_CREATE)),
    }
    await expect(applyImport(revoked, req)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(
      applyImport({ ...auth, apiKey: { ...auth.apiKey, id: createId('api_key') } }, req)
    ).rejects.toMatchObject({ code: 'IMPORT_NOT_FOUND' })
    await expect(applyImport(auth, { ...req, snapshot: digest('modified') })).rejects.toMatchObject(
      { code: 'STALE_IMPORT' }
    )
    await expect(stage({ ...feedback, workspaceId: createId('workspace') })).rejects.toMatchObject({
      code: 'STALE_IMPORT',
    })
    await expect(stage({ ...feedback, visibility: 'public' })).rejects.toMatchObject({
      code: 'IMPORT_VISIBILITY',
    })
    controls.maxPosts = 0
    await expect(run(review)).rejects.toMatchObject({ code: 'IMPORT_QUOTA' })
    controls.maxPosts = null
    await testDb.update(boards).set({ readOnly: true }).where(eq(boards.id, boardId))
    await expect(run(review)).rejects.toMatchObject({ code: 'BOARD_READ_ONLY' })
    await testDb
      .update(boards)
      .set({ readOnly: false, access: DEFAULT_BOARD_ACCESS })
      .where(eq(boards.id, boardId))
    await expect(run(review)).rejects.toMatchObject({ code: 'IMPORT_VISIBILITY' })
    await kvSet(key, 'unreadable', 60)
    await expect(run(review)).rejects.toMatchObject({ code: 'IMPORT_NOT_FOUND' })
    expect(await testDb.select().from(posts).where(eq(posts.boardId, boardId))).toEqual([])
  })

  it('rejects unreviewed taxonomy, duplicate rows and excess privileges in the payload', async () => {
    await expect(
      stage({ ...feedback, records: [{ ...feedback.records[0]!, status: 'no-such-status' }] })
    ).rejects.toMatchObject({ code: 'IMPORT_STATUS' })
    await expect(
      stage({ ...feedback, records: [...feedback.records, ...feedback.records] })
    ).rejects.toMatchObject({ code: 'IMPORT_DUPLICATE' })
    expect(
      planInputSchema.safeParse({
        ...feedback,
        records: [{ ...feedback.records[0], email_verified: true }],
      }).success
    ).toBe(false)
    await expect(
      stageImport({ ...auth, apiKey: { ...auth.apiKey, scopes: ['read:feedback'] } }, feedback)
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('rolls back new posts, authors and mappings when recording a receipt fails', async () => {
    const review = await stage(feedback)
    // Freeze one receipt ID to exercise the actual unique constraint after the inserts.
    await testDb.insert(importRuns).values({
      id: review.planId as ImportRunId,
      source: 'csv',
      fileName: 'prior.csv',
      initiatedByPrincipalId: actor,
    })
    await expect(run(review)).rejects.toThrow()
    expect(await testDb.select().from(posts).where(eq(posts.boardId, boardId))).toEqual([])
    expect(
      await testDb.select().from(principal).where(eq(principal.displayName, 'Historical Person'))
    ).toEqual([])
    expect(
      await testDb
        .select()
        .from(importRunReviews)
        .where(eq(importRunReviews.runId, review.planId as ImportRunId))
    ).toEqual([])
    expect(
      await testDb
        .select()
        .from(importRecordLinks)
        .where(
          eq(
            importRecordLinks.sourceKey,
            digest([workspaceId, feedback.account, 'post', feedback.records[0]!.id])
          )
        )
    ).toEqual([])
  })

  it('imports 367 linked drafts, verifies all of them and refuses silent overwrites', async () => {
    const input = { ...docs, records: Array.from({ length: 367 }, (_, i) => article(i, 367)) }
    const plan = await stage(input)
    expect(plan.destination.visibility).toBe('draft')
    draftUpdates = 0
    const runId = (await run(plan)).runId as ImportRunId
    // One update per 100 new articles, including links across batch boundaries.
    expect(draftUpdates).toBe(4)
    const report = await verifyImport(auth, runId)
    expect(report).toMatchObject({ matched: 367, complete: true })
    const pages = await testDb
      .select()
      .from(helpCenterArticles)
      .where(eq(helpCenterArticles.categoryId, categoryId))
    expect(pages).toHaveLength(367)
    const byTitle = new Map(pages.map((row) => [row.title, row]))
    for (let i = 0; i < 367; i++) {
      const page = byTitle.get('Guide ' + i)!
      expect(page.position).toBe(i)
      expect(page.publishedAt).toBeNull()
      expect(page.principalId).toBe(authorId)
      const next = byTitle.get('Guide ' + ((i + 1) % 367))!
      const path = '/hc/en/articles/' + next.urlId + '-' + next.slug
      expect(page.content).toContain(path)
      expect(page.contentJson).toMatchObject({ type: 'doc' })
      expect(JSON.stringify(page.contentJson)).toContain(path)
    }
    expect((await stage(input)).totals).toEqual({ rows: 367, create: 0, unchanged: 367 })
    input.records[0]!.title = 'Edited article'
    await expect(stage(input)).rejects.toMatchObject({ code: 'IMPORT_SOURCE_CHANGED' })
  })

  it('explicit draft sync preserves cycles, URLs, article identity, provenance and pre-sync receipts', async () => {
    const run1 = (await run(await stage(docs))).runId as ImportRunId
    const initial = await verifyImport(auth, run1)
    const first = initial.records[0]!
    const pages = () =>
      testDb.select().from(helpCenterArticles).where(eq(helpCenterArticles.categoryId, categoryId))
    const before = (await pages()).find((a) => a.id === first.targetId)!
    // Simulate a receipt created before target digests were stored per run.
    const [old] = await testDb
      .select()
      .from(importRunReviews)
      .where(eq(importRunReviews.runId, run1))
    await testDb
      .update(importRunReviews)
      .set({ items: old!.items.map(({ key, action }) => ({ key, action })) })
      .where(eq(importRunReviews.runId, run1))
    const proposed = {
      ...docs,
      updateDrafts: true as const,
      records: [{ ...article(0, 2), title: 'Updated guide' }, article(1, 2), article(2, 3)],
    }
    const selection = await stage(proposed)
    expect(selection.totals).toEqual({ rows: 3, create: 1, update: 1, unchanged: 1 })
    expect(selection.updates).toMatchObject([{ record: 1, articleId: first.targetId }])
    expect(await pages()).toHaveLength(2)
    const run2 = (await run(selection)).runId as ImportRunId
    expect((await run(selection)).runId).toBe(run2)
    const second = await verifyImport(auth, run2)
    expect(second.complete).toBe(true)
    expect(second.records[0]).toMatchObject({
      action: 'updated',
      targetPath: first.targetPath,
      targetId: first.targetId,
    })
    expect((await verifyImport(auth, run1)).records[0]?.match).toBe('changed')
    expect(await pages()).toHaveLength(3)
    const after = (await pages()).find((a) => a.id === first.targetId)!
    expect(after).toMatchObject({
      publishedAt: null,
      slug: before.slug,
      position: before.position,
      title: 'Updated guide',
      textRevision: before.textRevision + 1,
    })
    expect(after.content).toContain(initial.records[1]!.targetPath)
    expect((await stage(proposed)).totals).toMatchObject({ create: 0, update: 0, unchanged: 3 })
    const run3 = await run(await stage({ ...docs, updateDrafts: true }))
    expect((await verifyImport(auth, run3.runId as ImportRunId)).complete).toBe(true)
    expect((await verifyImport(auth, run2)).records[0]?.match).toBe('changed')
    expect((await verifyImport(auth, run1)).complete).toBe(true)
    // Missing files are never an instruction to delete.
    expect(await pages()).toHaveLength(3)
  })

  const setLanguage = async (mainLanguage: string) => {
    const languageConfig = JSON.stringify({ mainLanguage })
    await testDb.update(settings).set({ languageConfig }).where(eq(settings.id, workspaceId))
  }

  // Simulate the change that committed while apply waited. The settings
  // service mock still reports English, but the locked row says French.
  it.each(['create', 'replace'])('checks the locked language on draft %s', async (action) => {
    const replace = action === 'replace'
    if (replace) await run(await stage(docs))
    const records = [{ ...article(0, 2), title: 'Revised' }, article(1, 2)]
    const review = await stage({ ...docs, updateDrafts: true, records })
    const id = review.planId as ImportRunId
    const pages = () => testDb.select().from(helpCenterArticles).orderBy(helpCenterArticles.id)
    const before = await pages()

    await setLanguage('fr')
    const code = replace ? 'IMPORT_TARGET_CHANGED' : 'STALE_IMPORT'
    await expect(run(review)).rejects.toMatchObject({ code })
    if (replace) {
      const { draftDifference } = await import('../review-service')
      const url = new URL('https://example.org/?record=1')
      await expect(draftDifference(auth, id, url)).rejects.toMatchObject({ code })
    }
    expect(await pages()).toEqual(before)
    await expect(importStatus(auth, id)).rejects.toMatchObject({ code: 'IMPORT_NOT_FOUND' })

    await setLanguage('en')
    expect((await run(review)).status).toBe('completed')
  })

  it('keeps a reviewed feedback import valid when only the language changes', async () => {
    const review = await stage(feedback)
    await setLanguage('fr')
    expect((await run(review)).status).toBe('completed')
  })

  it('never rebases a sync over another approved sync with the same counts', async () => {
    await run(await stage(docs))
    const change = (title: string) =>
      stage({ ...docs, updateDrafts: true, records: [{ ...article(0, 2), title }, article(1, 2)] })
    const earlier = await change('Left')
    const later = await change('Right')
    await run(earlier)
    await expect(run(later)).rejects.toMatchObject({ code: 'STALE_IMPORT' })
    await run(await change('Right'))
  })
  it('refuses changes to the destination author or category, human edits and publication during review', async () => {
    await run(await stage(docs))
    const input = {
      ...docs,
      updateDrafts: true as const,
      records: [{ ...article(0, 2), title: 'Change' }, article(1, 2)],
    }
    const review = await stage(input)
    const otherId = createId('kb_category')
    await testDb.insert(helpCenterCategories).values({ id: otherId, name: 'Other', slug: otherId })
    await expect(stage({ ...input, categoryId: otherId })).rejects.toMatchObject({
      code: 'IMPORT_TARGET_CHANGED',
    })
    await testDb
      .update(helpCenterArticles)
      .set({ publishedAt: new Date() })
      .where(eq(helpCenterArticles.categoryId, categoryId))
    await expect(run(review)).rejects.toMatchObject({ code: 'IMPORT_TARGET_CHANGED' })
    await testDb
      .update(helpCenterArticles)
      .set({ publishedAt: null, title: 'Manual edit' })
      .where(eq(helpCenterArticles.categoryId, categoryId))
    await expect(stage(input)).rejects.toMatchObject({ code: 'IMPORT_TARGET_CHANGED' })
    expect(planInputSchema.safeParse({ ...feedback, updateDrafts: true }).success).toBe(false)
  })

  it('appends new pages in reader order and detects changes to the category audience', async () => {
    await run(await stage(docs))
    const third = { ...docs, records: [...docs.records, article(2, 3)] }
    const receipt = await run(await stage(third))
    const pages = await testDb
      .select()
      .from(helpCenterArticles)
      .where(eq(helpCenterArticles.categoryId, categoryId))
    expect(pages.find((p) => p.title === 'Guide 2')?.position).toBe(2)
    await testDb
      .update(helpCenterCategories)
      .set({ isPublic: false })
      .where(eq(helpCenterCategories.id, categoryId))
    expect(await verifyImport(auth, receipt.runId as ImportRunId)).toMatchObject({
      complete: false,
      matched: 0,
    })
  })

  it('resolves source heading slugs to the actual help-center heading IDs, including local jumps', async () => {
    const jumps = ['reportingtools', 'overview-1', 'overview-1-1']
    const [from, to] = docs.records
    const input = {
      ...docs,
      records: [
        {
          ...from!,
          content: jumps.map((anchor) => '[Read](second.md#' + anchor + ')').join('\n\n'),
          links: jumps.map((anchor) => ({ url: 'second.md#' + anchor, target: to!.id })),
        },
        {
          ...to!,
          content:
            '[Jump](#reportingtools)\n\n## Reporting/Tools\n\n## Overview\n\n## Overview\n\n## Overview-1',
          links: [],
        },
      ],
    }
    await run(await stage(input))
    const rows = await testDb
      .select()
      .from(helpCenterArticles)
      .where(eq(helpCenterArticles.categoryId, categoryId))
    const origin = rows.find((r) => r.title === from!.title)!
    const target = rows.find((r) => r.title === to!.title)!
    const base = '/hc/en/articles/' + target.urlId + '-' + target.slug
    const body = origin.content!
    const fragments = [...body.matchAll(/#([\w-]+)\)/g)].map((m) => m[1])
    expect(fragments).toEqual(['reporting-tools', 'overview-2', 'overview-1'])
    for (const f of fragments) expect(body).toContain(base + '#' + f)
    expect(target.content).toContain('](#reporting-tools)')
  })

  it.each(['#missing', 'first.md#missing', 'first.md#%ff'])(
    'refuses a missing or malformed heading %s before writing',
    async (link) => {
      const row = docs.records[0]!
      const record = {
        ...row,
        content: '## Existing\n\n[Here](' + link + ')',
        links: link.startsWith('#') ? [] : [{ url: link, target: row.id }],
      }
      await expect(stage({ ...docs, records: [record] })).rejects.toMatchObject({
        code: 'IMPORT_LINK',
        cause: { record: 1 },
      })
      expect(
        await testDb
          .select()
          .from(helpCenterArticles)
          .where(eq(helpCenterArticles.categoryId, categoryId))
      ).toHaveLength(0)
    }
  )

  it('preserves exact code indentation from fenced blocks under list items', async () => {
    const text =
      '1. Sample\n\n   ```text\n   alpha\n   \tbeta\n   ```\n\n2. Done\n\n```text\n  final\n```\n\n- Example\n\n\t~~~text\n\tconst title = "example"\n\t~~~\n'
    const record = { ...docs.records[0]!, content: text, links: [] }
    const request = { ...docs, records: [record] }
    const receipt = await run(await stage(request))
    const [page] = await testDb
      .select()
      .from(helpCenterArticles)
      .where(eq(helpCenterArticles.categoryId, categoryId))
    const code: string[] = []
    function visit(n: TiptapContent) {
      if (n.type === 'codeBlock') code.push(n.content?.map((c) => c.text).join('') ?? '')
      else for (const c of n.content ?? []) visit(c)
    }
    visit(page!.contentJson!)
    expect(code).toEqual(['alpha\n\tbeta', '  final', 'const title = "example"'])
    expect(page!.publishedAt).toBeNull()
    expect(await verifyImport(auth, receipt.runId as ImportRunId)).toMatchObject({
      complete: true,
      matched: 1,
    })
    expect((await stage(request)).totals.unchanged).toBe(1)
  })

  it('refuses a non-human author, disabled help center and unmapped files', async () => {
    await expect(stage({ ...docs, authorId: actor })).rejects.toMatchObject({
      code: 'IMPORT_AUTHOR',
    })
    await expect(
      stage({ ...docs, records: [{ ...docs.records[0]!, links: [] }] })
    ).rejects.toMatchObject({ code: 'IMPORT_LINK' })
    await expect(
      stage({
        ...docs,
        records: [
          { ...docs.records[0]!, content: '![secret](https://example.com/test.png)', links: [] },
        ],
      })
    ).rejects.toMatchObject({ code: 'IMPORT_ASSET' })
    controls.articles = false
    await expect(stage(docs)).rejects.toMatchObject({ code: 'IMPORT_NOT_FOUND' })
  })
})
