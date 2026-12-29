import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { boards, eq, posts, principal, settings, sql } from '@/lib/server/db'
import { encrypt } from '@/lib/server/encryption'
import { kvGet, kvSet } from '@/lib/server/kv/pg-kv'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import { personalContext } from '../../api/__tests__/personal-context'
import { digest, type FeedbackInput } from '../../api/review-contract'
import { prepare } from '../review-plan'
import { applyImport, stageImport } from '../review-service'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/secret-key', () => ({ activeSecretKey: () => 'a'.repeat(64) }))
vi.mock('@/lib/server/domains/settings/tier-limits.service', () => ({
  getTierLimits: async () => ({ maxPosts: null }),
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.service', () => ({
  openBoardIds: async () => null,
}))

const fixture = await createDbTestFixture()
const auth = personalContext(
  ['write:settings', 'read:feedback', 'write:feedback'],
  P.SETTINGS_MANAGE,
  P.POST_VIEW_PRIVATE,
  P.POST_CREATE,
  P.POST_SET_AUTHOR
)
const workspaceId = createId('workspace')
const boardId = createId('board')
const input: FeedbackInput = {
  version: 1,
  kind: 'post',
  workspaceId,
  boardId,
  visibility: 'private',
  account: digest('account'),
  sourceDigest: digest('source'),
  mappingDigest: digest('mapping'),
  excluded: { columns: 0, tables: 0, relatedRecords: 0, authorEmails: 0, voteTotals: 0 },
  records: [
    {
      id: digest('1'),
      title: 'First request',
      content: 'Example',
      authorName: 'Author',
      authorKey: digest('author'),
      tags: [],
      voteCount: 0,
    },
  ],
}
const hour = 60 * 60 * 1000
const start = Date.now()
const imported = () => testDb.select().from(posts).where(eq(posts.boardId, boardId))

beforeEach(async () => {
  await fixture.begin()
  vi.spyOn(Date, 'now').mockReturnValue(start)
  await testDb.insert(principal).values({
    id: auth.principalId,
    role: 'admin',
    type: 'service',
    createdAt: new Date(),
  })
  await testDb.insert(settings).values({
    id: workspaceId,
    name: 'Test workspace',
    slug: workspaceId,
    createdAt: new Date(),
  })
  await testDb.insert(boards).values({
    id: boardId,
    name: 'Review',
    slug: boardId,
    access: { ...DEFAULT_BOARD_ACCESS, view: 'team' },
  })
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fixture.rollback()
})
afterAll(() => fixture.close())

it('hides a new plan from a server that would misdate its posts', async () => {
  const review = await stageImport(auth, input)
  expect(await kvGet('reviewed-import:' + review.planId)).toBeNull()
})

it('expires both the review and its encrypted selection after 24 hours', async () => {
  const review = await stageImport(auth, input)
  const stored = await testDb.execute(sql`
    SELECT EXTRACT(EPOCH FROM (expires_at - now()))::int AS seconds
    FROM kv_store WHERE key = ${'reviewed-import:v2:' + review.planId}
  `)
  expect(getExecuteRows(stored)).toEqual([{ seconds: 86400 }])
  expect(Date.parse(review.expiresAt)).toBe(start + 24 * hour)
})

it('applies at 23 hours and replays the receipt after expiry', async () => {
  const review = await stageImport(auth, input)
  vi.mocked(Date.now).mockReturnValue(start + 23 * hour)
  const receipt = await applyImport(auth, review)
  expect(receipt.status).toBe('completed')
  expect(await imported()).toMatchObject([{ createdAt: new Date(start) }])
  vi.mocked(Date.now).mockReturnValue(start + 25 * hour)
  expect(await applyImport(auth, review)).toEqual(receipt)
})

it('refuses an unapplied plan at 25 hours', async () => {
  const review = await stageImport(auth, input)
  vi.mocked(Date.now).mockReturnValue(start + 25 * hour)
  await expect(applyImport(auth, review)).rejects.toMatchObject({ code: 'IMPORT_NOT_FOUND' })
  expect(await imported()).toEqual([])
})

it('refuses a changed destination after 23 hours', async () => {
  const review = await stageImport(auth, input)
  await testDb.update(boards).set({ name: 'Renamed' }).where(eq(boards.id, boardId))
  vi.mocked(Date.now).mockReturnValue(start + 23 * hour)
  await expect(applyImport(auth, review)).rejects.toMatchObject({ code: 'STALE_IMPORT' })
  expect(await imported()).toEqual([])
})

it('preserves the staging time for undated posts in a previous one-hour plan', async () => {
  const planId = createId('import_run')
  const { summary } = await testDb.transaction((tx) =>
    prepare(
      tx,
      { workspaceId, maxPosts: null, open: null },
      input,
      planId,
      new Date(start + hour).toISOString()
    )
  )
  const payload = JSON.stringify({ key: auth.apiKey.id, actor: auth.principalId, input, summary })
  await kvSet('reviewed-import:' + planId, encrypt(payload, 'reviewed-import-v1'), 3600)
  await applyImport(auth, summary)
  expect(await imported()).toMatchObject([{ createdAt: new Date(start) }])
  expect(await kvGet('reviewed-import:' + planId)).toBeNull()
})
