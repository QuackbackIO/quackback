/**
 * These calls must run on independent Postgres connections. Use the guarded
 * test database and an isolated schema so committed rows never leak to other suites.
 * Exercise the real publication claim, with all delivery adapters intercepted.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { createId } from '@quackback/ids'
import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { requireTestDatabaseUrl } from '@/lib/server/__tests__/test-database'
import { ALL_PERMISSIONS } from '@/lib/shared/permissions'
import type { ApiAuthContext } from '../auth'
import {
  boards,
  changelogEntries,
  eq,
  importRecordLinks,
  importRuns,
  posts,
  postStatuses,
  principal,
  settings,
} from '@/lib/server/db'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import { digest, type FeedbackInput, type ReviewSummary } from '../review-contract'
import { applyImport, stageImport, verifyImport } from '../../import/review-service'
import { publishRelease } from '../../changelog/release-publish'

const state = vi.hoisted(() => ({
  db: null as unknown,
  limit: null as number | null,
  dispatch: vi.fn(),
  embed: vi.fn(),
  drafts: vi.fn(),
}))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: new Proxy(
    {},
    {
      get(_, key) {
        const pool = state.db as Record<string | symbol, unknown>
        const value = pool[key]
        return typeof value === 'function' ? value.bind(pool) : value
      },
    }
  ),
}))
vi.mock('@/lib/server/secret-key', () => ({ activeSecretKey: () => 'c'.repeat(64) }))
vi.mock('@/lib/server/domains/settings/tier-limits.service', () => ({
  getTierLimits: async () => ({ maxPosts: state.limit }),
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.service', () => ({
  openBoardIds: async () => null,
}))
vi.mock('@/lib/server/events/dispatch', () => ({
  buildEventActor: (actor: unknown) => actor,
  dispatchChangelogPublished: state.dispatch,
}))
vi.mock('@/lib/server/domains/changelog/changelog-embedding.service', () => ({
  embedChangelogEntryOnPublish: state.embed,
}))
vi.mock('@/lib/server/domains/changelog/changelog-upkeep', () => ({
  queueChangelogDrafts: state.drafts,
}))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getMainLanguage: async () => 'en',
}))

const schema = 'cli_writes_' + randomUUID().replaceAll('-', '')
const pool = postgres(requireTestDatabaseUrl(), {
  max: 8,
  prepare: false,
  onnotice: () => {},
  connection: { search_path: schema },
})
const db = createDbFromSql(pool)
state.db = db
const workspaceId = createId('workspace')
const boardId = createId('board')
const principalId = createId('principal')
const auth: ApiAuthContext = {
  principalId,
  principal: null,
  role: 'admin',
  permissions: new Set(ALL_PERMISSIONS),
  importMode: false,
  apiKey: {
    id: createId('api_key'),
    kind: 'workspace',
    name: 'Release fixture',
    keyPrefix: 'qb_test',
    createdById: null,
    principalId,
    scopes: ['write:changelog'],
    lastUsedAt: null,
    expiresAt: null,
    createdAt: new Date(),
    revokedAt: null,
  },
}
const input = {
  workspaceId,
  key: 'org/repo@v1',
  title: 'Release fixture',
  content: 'New **feature**.',
}

beforeAll(async () => {
  await pool`create schema ${pool(schema)}`
  for (const table of [
    'settings',
    'principal',
    'changelog_entries',
    'changelog_releases',
    'changelog_entry_posts',
    'boards',
    'post_tags',
    'post_statuses',
    'posts',
    'post_tag_assignments',
    'import_record_links',
    'import_runs',
    'import_run_reviews',
    'kv_store',
  ]) {
    await pool`create table ${pool(table)} (like public.${pool(table)} including all)`
  }
  await db
    .insert(settings)
    .values({ id: workspaceId, name: 'Test', slug: 'test', createdAt: new Date() })
  await db.insert(boards).values({
    id: boardId,
    name: 'Feedback',
    slug: 'feedback',
    access: { ...DEFAULT_BOARD_ACCESS, view: 'team' },
  })
  await db.insert(postStatuses).values({ slug: 'open', name: 'Open', isDefault: true })
  await db
    .insert(principal)
    .values({ id: principalId, role: 'admin', type: 'service', createdAt: new Date() })
})
afterAll(async () => {
  try {
    await pool`drop schema if exists ${pool(schema)} cascade`
  } finally {
    await pool.end()
  }
})

it('commits a single receipt and announcement across simultaneous callers and lost acknowledgements', async () => {
  const results = await Promise.all(Array.from({ length: 8 }, () => publishRelease(auth, input)))
  for (const receipt of results) expect(receipt).toEqual(results[0])
  expect(await publishRelease(auth, input)).toEqual(results[0])
  const rows = await db
    .select()
    .from(changelogEntries)
    .where(eq(changelogEntries.principalId, principalId))
  expect(rows).toHaveLength(1)
  expect(rows[0]?.notifiedAt).toBeInstanceOf(Date)
  expect(state.dispatch).toHaveBeenCalledTimes(1)
  expect(state.embed).toHaveBeenCalledTimes(1)
  expect(state.drafts).toHaveBeenCalledTimes(1)
  await expect(publishRelease(auth, { ...input, content: 'Different' })).rejects.toMatchObject({
    code: 'RELEASE_KEY_CONFLICT',
  })
  await db
    .update(changelogEntries)
    .set({ deletedAt: new Date() })
    .where(eq(changelogEntries.id, results[0]!.id))
  expect(await publishRelease(auth, input)).toEqual(results[0])
  expect(state.dispatch).toHaveBeenCalledTimes(1)
})

it('rolls back the key together with a failed entry, and checks scope and destination before any write', async () => {
  const other = { ...input, key: 'org/repo@v2' }
  await expect(
    publishRelease(auth, { ...other, workspaceId: createId('workspace') })
  ).rejects.toMatchObject({ code: 'WRONG_WORKSPACE' })
  await expect(
    publishRelease({ ...auth, apiKey: { ...auth.apiKey, scopes: ['read:feedback'] } }, other)
  ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(
    publishRelease(auth, { ...other, content: '![asset](https://example.invalid/a.jpg)' })
  ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  const receipt = await publishRelease(auth, other)
  expect(receipt.id).toMatch(/^changelog_/)
})

it('keeps a silent release quiet across retries and refuses a change in delivery', async () => {
  const silent = { ...input, key: 'org/repo@quiet', notify: false }
  const calls = state.dispatch.mock.calls.length
  const receipts = await Promise.all(Array.from({ length: 4 }, () => publishRelease(auth, silent)))
  const first = receipts[0]!
  for (const receipt of receipts) expect(receipt).toEqual(first)
  expect(await publishRelease(auth, silent)).toEqual(first)
  for (const notify of [true, undefined]) {
    await expect(publishRelease(auth, { ...silent, notify })).rejects.toMatchObject({
      code: 'RELEASE_KEY_CONFLICT',
    })
  }
  const [row] = await db.select().from(changelogEntries).where(eq(changelogEntries.id, first.id))
  expect(row?.notifyOnPublish).toBe(false)
  expect(row?.notifiedAt).toBeInstanceOf(Date)
  expect(state.dispatch.mock.calls).toHaveLength(calls)
})

it('refuses publication in import mode before claiming a key', async () => {
  const release = { ...input, key: 'org/repo@import-mode' }
  await expect(publishRelease({ ...auth, importMode: true }, release)).rejects.toMatchObject({
    code: 'VALIDATION_ERROR',
  })
  const receipt = await publishRelease(auth, { ...release, title: 'Confirmed later' })
  expect(
    await publishRelease(auth, { ...release, title: 'Confirmed later', notify: true })
  ).toEqual(receipt)
})

const importer: ApiAuthContext = {
  ...auth,
  apiKey: { ...auth.apiKey, scopes: ['read:feedback', 'write:feedback', 'write:settings'] },
}

function feedback(id: string): FeedbackInput {
  return {
    version: 1,
    kind: 'post',
    workspaceId,
    account: digest('canny:test'),
    sourceDigest: digest(id),
    mappingDigest: digest('mapping'),
    excluded: { columns: 0, tables: 0, relatedRecords: 0, authorEmails: 0, voteTotals: 0 },
    boardId,
    visibility: 'private',
    records: [
      {
        id: digest(id),
        title: 'Feature ' + id,
        content: '',
        authorName: 'Historical user',
        authorKey: digest('anonymous'),
        tags: [],
        voteCount: 0,
      },
    ],
  }
}
const apply = ({ planId, snapshot }: ReviewSummary) => applyImport(importer, { planId, snapshot })

it('commits one post and receipt for simultaneous applies and rejects a competing stale plan', async () => {
  const initial = (await db.select().from(importRecordLinks)).length
  const first = await stageImport(importer, feedback('one'))
  const competitor = await stageImport(importer, feedback('one'))
  const receipts = await Promise.all(Array.from({ length: 8 }, () => apply(first)))
  for (const receipt of receipts) expect(receipt).toEqual(receipts[0])
  expect(await apply(first)).toEqual(receipts[0])
  await expect(apply(competitor)).rejects.toMatchObject({ code: 'STALE_IMPORT' })
  expect(await db.select().from(posts).where(eq(posts.title, 'Feature one'))).toHaveLength(1)
  const runs = (await db.select().from(importRuns)).filter(
    (r) => r.id === receipts[0]!.runId || r.id === competitor.planId
  )
  expect(runs).toHaveLength(1)
  expect(runs[0]?.id).toBe(first.planId)
  expect(await db.select().from(importRecordLinks)).toHaveLength(initial + 1)
  expect(await verifyImport(importer, runs[0]!.id)).toMatchObject({
    complete: true,
    matched: 1,
  })
})

it('rechecks the remaining quota across competing plans on separate connections', async () => {
  const before = (await db.select().from(posts)).length
  state.limit = before + 1
  try {
    const pair = await Promise.all(
      ['left', 'right'].map((id) => stageImport(importer, feedback(id)))
    )
    const results = await Promise.allSettled(pair.map(apply))
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'IMPORT_QUOTA' },
    })
    expect(await db.select().from(posts)).toHaveLength(before + 1)
  } finally {
    state.limit = null
  }
})
