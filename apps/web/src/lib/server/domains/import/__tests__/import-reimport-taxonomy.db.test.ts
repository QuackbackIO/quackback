/**
 * Two import rules over real rows:
 *
 * - A re-import (a row whose source_id was imported before) updates the post,
 *   but a blank status or vote_count cell keeps what the post has; an explicit
 *   0 still writes 0, and a new post with blank cells still gets the defaults.
 * - A row naming a deleted board, status or tag gets a fresh live one, never
 *   the deleted row, and a deleted default status is not the fallback.
 *
 * Real Postgres in a rolled-back transaction.
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { createId, type BoardId, type PostStatusId, type PrincipalId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  boards,
  eq,
  postStatuses,
  postTagAssignments,
  postTags,
  postVotes,
  posts,
  principal,
  user,
} from '@/lib/server/db'
import { OSS_TIER_LIMITS } from '@/lib/server/domains/settings/tier-limits.types'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/settings/tier-limits.service', () => ({
  getTierLimits: async () => OSS_TIER_LIMITS,
}))
vi.mock('@/lib/server/domains/settings/cloud/cloud.service', async () => {
  const { DISABLED_CLOUD_CONFIG } = await import('@/lib/server/domains/settings/cloud/cloud.types')
  return { getCloudConfig: async () => DISABLED_CLOUD_CONFIG }
})

const queuePostLanguageBackfill = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('@/lib/server/domains/posts/post-language.queue', () => ({ queuePostLanguageBackfill }))

const { processImport } = await import('../import-service')
const { previewImport, MAX_PREVIEW_SAMPLE } = await import('../import-preview')
const { ensureBatchTag } = await import('../import-run.service')

const queries: string[] = []
const fixture = await createDbTestFixture({ logger: { logQuery: (query) => queries.push(query) } })
const tag = Math.random().toString(36).slice(2, 8)

type Row = Partial<
  Record<'title' | 'status' | 'vote_count' | 'board' | 'tags' | 'source_id', string>
>
const COLUMNS = ['title', 'status', 'vote_count', 'board', 'tags', 'source_id'] as const

function csv(rows: Row[]): string {
  const cell = (v: string | undefined) => `"${(v ?? '').replace(/"/g, '""')}"`
  const lines = [`${COLUMNS.join(',')},content,author_name`]
  for (const r of rows) lines.push(`${COLUMNS.map((c) => cell(r[c])).join(',')},body,Alice`)
  return Buffer.from(lines.join('\n')).toString('base64')
}

async function postTitled(title: string) {
  const [row] = await testDb.select().from(posts).where(eq(posts.title, title))
  return row
}

describe.skipIf(!fixture.available)('CSV import (real DB)', () => {
  let boardId: BoardId
  let importer: PrincipalId

  async function run(rows: Row[]) {
    return processImport({
      boardId,
      csvContent: csv(rows),
      totalRows: rows.length,
      initiatedByPrincipalId: importer,
    })
  }

  async function status(slug: string, extra: Partial<typeof postStatuses.$inferInsert> = {}) {
    const id = createId('post_status') as PostStatusId
    await testDb.insert(postStatuses).values({ id, name: slug, slug, ...extra })
    return id
  }

  beforeEach(async () => {
    await fixture.begin()
    const userId = createId('user')
    importer = createId('principal') as PrincipalId
    await testDb.insert(user).values({ id: userId, name: 'Importer', email: `i-${tag}@x.io` })
    await testDb
      .insert(principal)
      .values({ id: importer, userId, role: 'admin', type: 'user', createdAt: new Date() })
    boardId = createId('board') as BoardId
    await testDb.insert(boards).values({ id: boardId, name: `Home ${tag}`, slug: `home-${tag}` })
  })
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  it('checks the whole preview but only looks up authors for the first valid sample', async () => {
    const source = 'existing-' + tag
    await run([{ title: 'Earlier', source_id: source }])
    const lines = [
      'title,content,source_id,author_name,author_email',
      'First,Body,,Alice,',
      'Second,Body,,Different name,i-' + tag + '@x.io',
      'Third,Body,,Sam,new-' + tag + '@x.io',
      'Repeated,Body,,Another name,NEW-' + tag + '@x.io',
      ...Array.from(
        { length: 210 },
        (_, i) => 'Idea ' + i + ',Body,,Someone,visitor-' + i + '-' + tag + '@x.io'
      ),
      'Late update,Body,' + source + ',Someone,late-' + tag + '@x.io',
      ',Body,,Bad row,invalid-' + tag + '@x.io',
    ]
    queries.length = 0
    const preview = await previewImport({
      boardId,
      initiatedByPrincipalId: importer,
      totalRows: lines.length - 1,
      csvContent: Buffer.from(lines.join('\n')).toString('base64'),
    })
    expect(preview.sample).toHaveLength(MAX_PREVIEW_SAMPLE)
    expect(preview.sample.slice(0, 4).map((row) => row.isNewAuthor)).toEqual([
      false,
      false,
      true,
      false,
    ])
    expect(preview.updatedCount).toBe(1)
    expect(preview.errors).toMatchObject([{ row: lines.length - 1, field: 'title' }])
    expect(preview.counts.byAuthor['late-' + tag + '@x.io']).toBe(1)
    expect(queries.filter((q) => q.includes('from "user"'))).toHaveLength(2)
    expect(queries.some((q) => /^\s*(insert|update|delete)\b/i.test(q))).toBe(false)
  })

  describe('re-import by source_id', () => {
    it('creates one post for a new source ID and applies later rows in order', async () => {
      const source = `same-file-${tag}`
      const rows = [
        { title: 'First', source_id: source, vote_count: '7' },
        { title: 'Middle', source_id: source, vote_count: '3' },
        { title: 'Last', source_id: source },
      ]
      const input = {
        boardId,
        initiatedByPrincipalId: importer,
        totalRows: rows.length,
        csvContent: csv(rows),
      }
      const preview = await previewImport(input)
      expect.soft(preview.sample.map((row) => row.action)).toEqual(['create', 'update', 'update'])
      expect.soft(preview.updatedCount).toBe(2)

      const result = await run(rows)
      expect.soft(result).toMatchObject({ imported: 1, updated: 2, errors: [] })
      const saved = await testDb
        .select({ title: posts.title, votes: posts.voteCount })
        .from(posts)
        .where(eq(posts.boardId, boardId))
      expect(saved).toEqual([{ title: 'Last', votes: 3 }])
      expect((await previewImport(input)).updatedCount).toBe(3)
    })

    it('updates a batch in one statement and applies repeated source IDs in file order', async () => {
      const a = `repeat-a-${tag}`
      const b = `repeat-b-${tag}`
      const statusId = await status(`planned_${tag}`)
      await run([
        { title: 'Initial A', source_id: a, vote_count: '4' },
        { title: 'Initial B', source_id: b, vote_count: '7' },
      ])
      queries.length = 0
      const result = await run([
        {
          title: 'First A',
          source_id: a,
          vote_count: '0',
          status: `planned_${tag}`,
          tags: `before-${tag}`,
        },
        { title: `Final B ${tag}`, source_id: b },
        { title: `Final A ${tag}`, source_id: a, tags: `after-${tag}` },
      ])
      expect(result).toMatchObject({ updated: 3, imported: 0, errors: [] })
      expect(queries.filter((q) => /update "posts" /i.test(q))).toHaveLength(2)
      const finalA = await postTitled(`Final A ${tag}`)
      expect(finalA).toMatchObject({ statusId, voteCount: 0 })
      expect((await postTitled(`Final B ${tag}`)).voteCount).toBe(7)
      const tags = await testDb
        .select({ name: postTags.name })
        .from(postTagAssignments)
        .innerJoin(postTags, eq(postTags.id, postTagAssignments.tagId))
        .where(eq(postTagAssignments.postId, finalA.id))
      expect(tags).toEqual([{ name: `after-${tag}` }])
    })

    it('refuses a row whose post was deleted, and still updates the others', async () => {
      const gone = `gone-${tag}`
      const live = `live-${tag}`
      await run([
        { title: `Gone ${tag}`, source_id: gone },
        { title: `Live ${tag}`, source_id: live },
      ])
      const deletedAt = new Date(Date.now() - 40 * 86_400_000)
      await testDb
        .update(posts)
        .set({ deletedAt })
        .where(eq(posts.title, `Gone ${tag}`))

      const result = await run([
        { title: `Gone again ${tag}`, source_id: gone },
        { title: `Live again ${tag}`, source_id: live },
      ])

      expect(result).toMatchObject({ imported: 0, updated: 1, skipped: 1 })
      expect(result.errors).toEqual([
        { row: 1, field: 'source_id', message: 'This post was deleted, so it was not updated' },
      ])
      expect(await postTitled(`Gone ${tag}`)).toMatchObject({ deletedAt })
      expect(await postTitled(`Gone again ${tag}`)).toBeUndefined()
      expect(await postTitled(`Live again ${tag}`)).toBeDefined()
    })

    it('keeps native votes, rolls back a failed replacement, and leaves other posts alone', async () => {
      const a = `votes-a-${tag}`
      const b = `votes-b-${tag}`
      const initial = [
        { title: `Initial A ${tag}`, source_id: a },
        { title: `Initial B ${tag}`, source_id: b },
      ]
      const input = {
        boardId,
        csvContent: csv(initial),
        totalRows: 2,
        initiatedByPrincipalId: importer,
      }
      const email = `source-${tag}@example.com`
      await processImport({ ...input, voters: { [a]: [{ email }], [b]: [{ email }] } })
      const first = await postTitled(initial[0].title)
      const second = await postTitled(initial[1].title)
      await testDb
        .insert(postVotes)
        .values({ postId: first.id, principalId: importer, sourceType: 'portal' })
      const votes = (postId: typeof first.id) =>
        testDb.select().from(postVotes).where(eq(postVotes.postId, postId)).orderBy(postVotes.id)
      const beforeA = await votes(first.id)
      const beforeB = await votes(second.id)
      const update = {
        ...input,
        csvContent: csv([{ title: `Replacement ${tag}`, source_id: a }, initial[1]]),
      }
      const newVoter = { email: `next-${tag}@example.com` }
      await expect(
        processImport({ ...update, voters: { [a]: [{ ...newVoter, createdAt: 'invalid-date' }] } })
      ).rejects.toThrow()
      expect(await postTitled(initial[0].title)).toMatchObject({ id: first.id })
      expect(await votes(first.id)).toEqual(beforeA)
      queries.length = 0
      const result = await processImport({ ...update, voters: { [a]: [newVoter, newVoter] } })
      expect(result).toMatchObject({ updated: 2, errors: [] })
      // Coordinate with merges, take votes before posts like a portal vote,
      // then check the whole group before updating any post.
      const lock = queries.findIndex((q) => /pg_advisory_xact_lock/i.test(q))
      const voteDelete = queries.findIndex((q) => /delete from "post_votes"/i.test(q))
      const targets = queries.findIndex((q) => /for no key update skip locked/i.test(q))
      const voteInsert = queries.findIndex((q) => /insert into "post_votes"/i.test(q))
      expect(lock).toBeGreaterThanOrEqual(0)
      expect(voteDelete).toBeGreaterThan(lock)
      expect(voteInsert).toBeGreaterThan(voteDelete)
      expect(targets).toBeGreaterThan(voteInsert)
      expect(queries.findIndex((q) => /update "posts" /i.test(q))).toBeGreaterThan(targets)
      const afterA = await votes(first.id)
      expect(afterA).toHaveLength(2)
      expect(afterA).toContainEqual(beforeA.find((v) => v.sourceType === 'portal'))
      expect(afterA.find((v) => v.sourceType === 'import')?.principalId).not.toEqual(
        beforeA.find((v) => v.sourceType === 'import')?.principalId
      )
      expect(await votes(second.id)).toEqual(beforeB)
    })

    it('keeps the stored status and vote count when the cells are blank', async () => {
      const planned = await status(`planned_${tag}`)
      const source = `src-${tag}`
      await run([
        { title: `first ${tag}`, status: `planned_${tag}`, vote_count: '7', source_id: source },
      ])
      queuePostLanguageBackfill.mockClear()
      const result = await run([{ title: `retitled ${tag}`, source_id: source }])

      expect(result.updated).toBe(1)
      // Rewritten words need their language named again: one walk per import.
      expect(queuePostLanguageBackfill).toHaveBeenCalledTimes(1)
      const post = await postTitled(`retitled ${tag}`)
      expect(post.voteCount).toBe(7)
      expect(post.statusId).toBe(planned)
    })

    it('writes an explicit 0 vote count', async () => {
      const source = `src0-${tag}`
      await run([{ title: `counted ${tag}`, vote_count: '7', source_id: source }])
      await run([{ title: `zeroed ${tag}`, vote_count: '0', source_id: source }])

      expect((await postTitled(`zeroed ${tag}`)).voteCount).toBe(0)
    })

    it('gives a new post with blank cells the default status and no votes', async () => {
      await testDb.update(postStatuses).set({ isDefault: false })
      const open = await status(`open_${tag}`, { isDefault: true })
      await run([{ title: `fresh ${tag}` }])

      const post = await postTitled(`fresh ${tag}`)
      expect(post.voteCount).toBe(0)
      expect(post.statusId).toBe(open)
    })
  })

  describe('deleted boards, statuses and tags', () => {
    it('gives a row naming a deleted board, status and tag fresh live ones', async () => {
      const gone = new Date()
      const goneBoard = createId('board') as BoardId
      await testDb
        .insert(boards)
        .values({ id: goneBoard, name: `Gone ${tag}`, slug: `gone-${tag}`, deletedAt: gone })
      const goneStatus = await status(`gone_${tag}`, { deletedAt: gone })
      const goneTag = createId('post_tag')
      await testDb
        .insert(postTags)
        .values({ id: goneTag, name: `gone-tag-${tag}`, deletedAt: gone })

      const result = await run([
        {
          title: `names deleted ${tag}`,
          board: `gone-${tag}`,
          status: `gone_${tag}`,
          tags: `gone-tag-${tag}`,
        },
      ])
      expect(result.imported).toBe(1)

      const post = await postTitled(`names deleted ${tag}`)
      expect(post.boardId).not.toBe(goneBoard)
      expect(post.statusId).not.toBe(goneStatus)
      const [board] = await testDb.select().from(boards).where(eq(boards.id, post.boardId))
      expect(board).toMatchObject({ slug: `gone-${tag}`, deletedAt: null })
      const [st] = await testDb
        .select()
        .from(postStatuses)
        .where(eq(postStatuses.id, post.statusId!))
      expect(st).toMatchObject({ name: `gone_${tag}`, deletedAt: null })
      const tags = await testDb
        .select({ id: postTags.id, deletedAt: postTags.deletedAt })
        .from(postTagAssignments)
        .innerJoin(postTags, eq(postTags.id, postTagAssignments.tagId))
        .where(eq(postTagAssignments.postId, post.id))
      expect(tags).toEqual([{ id: expect.not.stringMatching(goneTag), deletedAt: null }])
    })

    it('does not fall back to a deleted default status', async () => {
      await testDb.update(postStatuses).set({ isDefault: false })
      await status(`gone_default_${tag}`, { isDefault: true, deletedAt: new Date() })
      await run([{ title: `no status ${tag}` }])

      expect((await postTitled(`no status ${tag}`)).statusId).toBeNull()
    })

    it('makes a fresh batch tag when the day’s batch tag was deleted', async () => {
      const first = await ensureBatchTag('csv')
      await testDb.update(postTags).set({ deletedAt: new Date() }).where(eq(postTags.id, first.id))

      const second = await ensureBatchTag('csv')
      expect(second.id).not.toBe(first.id)
      expect(second.name).toBe(first.name)
    })
  })
})
