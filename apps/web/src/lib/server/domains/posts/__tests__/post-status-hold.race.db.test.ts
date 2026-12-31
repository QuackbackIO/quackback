/**
 * Real-Postgres proof that quick status changes racing on one post (two
 * teammates dragging the same card, or one dragging fast) leave exactly one
 * held notice, from the status followers last heard of, to the post's final
 * status: each change locks the post row and takes over or opens the hold in
 * the same transaction.
 *
 * The racing calls need their own connections and must see each other's
 * writes, so the rows are committed (into the private test database) and
 * removed afterwards.
 */
import { requireTestDatabaseUrl, testDatabaseUnusable } from '@/lib/server/__tests__/test-database'
import { afterAll, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import {
  createId,
  toUuid,
  type BoardId,
  type PostId,
  type PostStatusId,
  type PrincipalId,
  type UserId,
} from '@quackback/ids'

const race = vi.hoisted(() => ({ db: null as unknown }))

// Domain code imports the global `db`; point it at a real pool of its own.
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: new Proxy(
    {},
    {
      get(_, prop) {
        const target = race.db as Record<string | symbol, unknown>
        const value = target[prop]
        return typeof value === 'function' ? value.bind(target) : value
      },
    }
  ),
}))

// The status event would enter the outbox; not under test here.
vi.mock('@/lib/server/events/process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/events/process')>()),
  processEvent: async () => undefined,
}))

vi.mock('@/lib/server/events/scheduler', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/events/scheduler')>()),
  scheduleDispatch: async () => undefined,
}))
vi.mock('@/lib/server/events/dispatch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/events/dispatch')>()),
  dispatchPostDeleted: vi.fn(),
  dispatchPostMerged: vi.fn(),
  dispatchPostUnmerged: vi.fn(),
}))

// The comment path reads the portal config (the default here) and the hook
// context for the followers' notice.
vi.mock('@/lib/server/domains/settings/settings.service', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/server/domains/settings/settings.service')>()
  const { DEFAULT_PORTAL_CONFIG } = await import('@/lib/server/domains/settings/settings.types')
  return { ...actual, getPortalConfig: async () => DEFAULT_PORTAL_CONFIG }
})
vi.mock('@/lib/server/events/hook-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/events/hook-context')>()),
  buildHookContext: async () => ({
    workspaceName: 'Acme',
    portalBaseUrl: 'http://localhost:3100',
    logoUrl: null,
  }),
}))

import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import {
  boards,
  postStatuses,
  posts,
  postVotes,
  principal,
  user,
  eq,
  inArray,
  sql,
} from '@/lib/server/db'
import { createComment } from '@/lib/server/domains/comments/comment.service'
import { voteOnPost } from '../post.voting'
import { softDeletePost } from '../post.user-actions'
import { getExecuteRows } from '@/lib/server/utils'
import { mergePost, unmergePost } from '../post.merge'
import type { Actor } from '@/lib/server/policy/types'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import { changeStatus } from '../post.status'

let pool: postgres.Sql | null = null
let available = false
try {
  const url = requireTestDatabaseUrl()
  pool = postgres(url, { max: 6, onnotice: () => {} })
  await pool`select 1`
  race.db = createDbFromSql(pool)
  available = true
} catch (error) {
  // A test database that cannot be used fails this file. It never skips.
  throw testDatabaseUnusable(error)
}

const made = { posts: [] as string[], statuses: [] as string[], boards: [] as string[] }
const people = { principals: [] as string[], users: [] as string[] }

afterAll(async () => {
  if (!pool) return
  const sqlc = pool
  for (const id of made.posts) {
    const uuid = toUuid(id as PostId)
    await sqlc`DELETE FROM job_queue WHERE payload::text LIKE ${`%${id}%`}`
    await sqlc`DELETE FROM post_votes WHERE post_id = ${uuid}`
    await sqlc`DELETE FROM post_subscriptions WHERE post_id = ${uuid}`
    await sqlc`DELETE FROM post_activity WHERE post_id = ${uuid}`
    await sqlc`DELETE FROM post_comments WHERE post_id = ${uuid}`
  }
  for (const id of made.posts) {
    await sqlc`DELETE FROM job_queue WHERE starts_with(dedupe_key, ${`post-status-notice--${id}--`})`
  }
  const db = race.db as typeof import('@/lib/server/db').db
  for (const id of made.posts) await db.delete(posts).where(eq(posts.id, id as PostId))
  for (const id of made.statuses)
    await db.delete(postStatuses).where(eq(postStatuses.id, id as PostStatusId))
  for (const id of made.boards) await db.delete(boards).where(eq(boards.id, id as BoardId))
  for (const id of people.principals)
    await db.delete(principal).where(eq(principal.id, id as PrincipalId))
  for (const id of people.users) await db.delete(user).where(eq(user.id, id as UserId))
  await pool.end()
})

async function seedPerson(role: 'admin' | 'user', tag: string) {
  const db = race.db as typeof import('@/lib/server/db').db
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await db.insert(user).values({ id: userId, name: tag, email: `${tag}-${userId}@example.com` })
  await db.insert(principal).values({
    id: principalId,
    userId,
    role,
    type: 'user',
    displayName: tag,
    createdAt: new Date(),
  })
  people.users.push(userId)
  people.principals.push(principalId)
  return { principalId, userId, name: tag, email: `${tag}-${userId}@example.com` }
}

const actorOf = (principalId: PrincipalId, role: 'admin' | 'user'): Actor => ({
  principalId,
  role,
  principalType: 'user',
  segmentIds: new Set(),
})

async function seed() {
  const db = race.db as typeof import('@/lib/server/db').db
  const sfx = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await db.insert(user).values({ id: userId, name: 'Tess', email: `tess-${sfx}@example.com` })
  await db
    .insert(principal)
    .values({ id: principalId, userId, role: 'admin', type: 'user', createdAt: new Date() })
  people.users.push(userId)
  people.principals.push(principalId)
  const boardId = createId('board') as BoardId
  await db
    .insert(boards)
    .values({ id: boardId, slug: `race-${sfx}`, name: 'Race', access: DEFAULT_BOARD_ACCESS })
  made.boards.push(boardId)
  const ids = [0, 1, 2, 3].map(() => createId('post_status') as PostStatusId)
  await db
    .insert(postStatuses)
    .values(ids.map((id, i) => ({ id, name: `S${i} ${sfx}`, slug: `race-${i}-${sfx}` })))
  made.statuses.push(...ids)
  const postId = createId('post') as PostId
  await db.insert(posts).values({
    id: postId,
    boardId,
    title: 'Raced',
    content: 'x',
    statusId: ids[0],
    principalId,
  })
  made.posts.push(postId)
  return { postId, boardId, ids, by: { principalId, userId } }
}

describe.skipIf(!available)('held notices under racing status changes', () => {
  it('many quick changes at once leave one held notice, from the first status to the final one', async () => {
    for (let round = 0; round < 5; round++) {
      const { postId, ids, by } = await seed()
      const [, s1, s2, s3] = ids
      await Promise.all(
        [s1, s2, s3, s1, s2, s3].map((statusId) =>
          changeStatus(postId, statusId!, by, { holdNotice: true })
        )
      )
      const holds = await pool!<{ payload: { config: Record<string, unknown> } }[]>`
        SELECT payload FROM job_queue
        WHERE queue = 'events' AND status = 'pending'
          AND starts_with(dedupe_key, ${`post-status-notice--${postId}--`})`
      const [post] = await pool!<{ status_id: string }[]>`
        SELECT status_id FROM posts WHERE id = ${(await import('@quackback/ids')).toUuid(postId)}`
      const final = (await import('@quackback/ids')).fromUuid('post_status', post!.status_id)
      if (final === ids[0]) {
        expect(holds).toEqual([])
      } else {
        expect(holds).toHaveLength(1)
        expect(holds[0]!.payload.config).toMatchObject({ fromStatusId: ids[0], toStatusId: final })
      }
    }
  })

  it('a teammate status comment racing votes and customer comments: no deadlock, one notice', async () => {
    for (let round = 0; round < 4; round++) {
      const { postId, ids, by } = await seed()
      const tess = { principalId: by.principalId, userId: by.userId }
      const customers = await Promise.all([0, 1, 2, 3].map((i) => seedPerson('user', `c${i}`)))
      // A drag moments ago: its notice is held, and the comment takes it over.
      await changeStatus(postId, ids[1]!, tess, { holdNotice: true })
      const results = await Promise.allSettled([
        createComment(
          { postId, content: `Moving on ${round}`, statusId: ids[2]! },
          { principalId: tess.principalId, userId: tess.userId, name: 'Tess', role: 'admin' },
          actorOf(tess.principalId, 'admin')
        ),
        ...customers.map((c) => voteOnPost(postId, c.principalId)),
        ...customers.map((c) =>
          createComment(
            { postId, content: `Me too ${c.name}` },
            { principalId: c.principalId, userId: c.userId, name: c.name, role: 'user' },
            actorOf(c.principalId, 'user')
          )
        ),
      ])
      const failed = results.filter((r) => r.status === 'rejected')
      // A deadlock (40P01) would fail one of them; the cause names it.
      const reasons = failed.map((r) => {
        const reason = (r as PromiseRejectedResult).reason as { cause?: { code?: string } }
        return reason.cause?.code ?? String(reason)
      })
      expect(reasons).toEqual([])
      // The held notice was taken over by the comment, once.
      const waiting = await pool!`
        SELECT 1 FROM job_queue WHERE queue = 'events' AND status = 'pending'
          AND starts_with(dedupe_key, ${`post-status-notice--${postId}--`})`
      expect(waiting).toHaveLength(0)
      const teamComment = results[0] as PromiseFulfilledResult<{ comment: { id: string } }>
      const bells = await pool!`
        SELECT 1 FROM job_queue
        WHERE starts_with(dedupe_key, ${`${teamComment.value.comment.id}:notification:`})`
      expect(bells).toHaveLength(1)
    }
  })
})

const waitForBlocked = (pid: number, n: number) =>
  vi.waitFor(
    async () => {
      const [{ count }] = await pool!`
        WITH RECURSIVE blocked(pid) AS (
          SELECT pid FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))
          UNION
          SELECT a.pid FROM pg_stat_activity a JOIN blocked b ON b.pid = ANY(pg_blocking_pids(a.pid))
        )
        SELECT count(*)::int AS count FROM blocked`
      expect(count).toBeGreaterThanOrEqual(n)
    },
    { interval: 20, timeout: 5000 }
  )

describe.skipIf(!available)('concurrent votes on merged posts', () => {
  it('counts both toggles when deleting a canonical post releases the original link', async () => {
    const { postId: source } = await seed()
    const { postId: target, by } = await seed()
    const { principalId } = await seedPerson('user', 'voter')
    await voteOnPost(source, principalId)
    await mergePost(source, target, by.principalId)

    // Keep the first toggle waiting at the vote row after the deletion
    // commits. The second toggle follows the same, now independent, link.
    const sqlc = pool!
    const votes: ReturnType<typeof voteOnPost>[] = []
    let result: Awaited<ReturnType<typeof voteOnPost>>[]
    try {
      await sqlc.begin(async (gate) => {
        const [{ pid }] = await gate`
          SELECT pg_backend_pid() AS pid FROM post_votes
          WHERE post_id = ${toUuid(source)} AND principal_id = ${toUuid(principalId)}
          FOR UPDATE`
        await softDeletePost(target, { ...by, role: 'admin' }, async (tx) => {
          const [deleter] = getExecuteRows<{ pid: number }>(
            await tx.execute(sql`SELECT pg_backend_pid() AS pid`)
          )
          votes.push(voteOnPost(source, principalId))
          await waitForBlocked(deleter.pid, 1)
        })
        await waitForBlocked(pid, 1)
        votes.push(voteOnPost(source, principalId))
        await waitForBlocked(pid, 2)
      })
    } finally {
      result = await Promise.all(votes)
    }
    const rows = await sqlc`
      SELECT vote_count, (SELECT count(*)::int FROM post_votes WHERE post_id = p.id) AS votes
      FROM posts p WHERE id = ${toUuid(source)}`
    expect(result.map((r) => r.voted)).toEqual([false, true])
    expect(rows[0]).toEqual({ vote_count: 1, votes: 1 })
  })

  it.each(['merge', 'unmerge', 'unmerge of a sibling'] as const)(
    'uses the current thread after waiting for %s',
    async (action) => {
      const db = race.db as typeof import('@/lib/server/db').db
      const { postId: source, by } = await seed()
      const { postId: target } = await seed()
      const { principalId } = await seedPerson('user', 'voter')
      const merging = action === 'merge'
      if (!merging) {
        await voteOnPost(source, principalId)
        await mergePost(source, target, by.principalId)
      }

      // The vote may follow another link to the thread. Holding just that
      // link still allows a sibling to leave with a vote on its original row.
      let link = merging ? source : target
      if (action === 'unmerge of a sibling') {
        link = (await seed()).postId
        await mergePost(link, target, by.principalId)
      }

      // Run the real link change in a savepoint. The outer transaction
      // keeps its locks until the voter is waiting on the change itself.
      // Queuing both operations behind a third session leaves their order
      // up to Postgres, especially for a vote through a sibling link.
      const pending: Promise<unknown>[] = []
      try {
        await db.transaction(async (tx) => {
          race.db = tx
          try {
            if (merging) await mergePost(source, target, by.principalId)
            else await unmergePost(source, by.principalId)
          } finally {
            // The vote must use a different connection and its own snapshot.
            race.db = db
          }
          const [writer] = getExecuteRows<{ pid: number }>(
            await tx.execute(sql`SELECT pg_backend_pid() AS pid`)
          )
          pending.push(voteOnPost(link, principalId))
          await waitForBlocked(writer.pid, 1)
        })
      } finally {
        await Promise.all(pending)
      }

      const votes = await db
        .select({ id: postVotes.postId })
        .from(postVotes)
        .where(inArray(postVotes.postId, [source, target]))
      const counts = await db
        .select({ id: posts.id, count: posts.voteCount })
        .from(posts)
        .where(inArray(posts.id, [source, target]))
      expect(votes.map((v) => v.id).sort()).toEqual(merging ? [target] : [source, target].sort())
      expect(counts.find((p) => p.id === target)?.count).toBe(1)
      if (!merging) expect(counts.find((p) => p.id === source)?.count).toBe(1)
    }
  )

  it('counts every toggle by the same person through either link to a merged post', async () => {
    const db = race.db as typeof import('@/lib/server/db').db
    const { postId, boardId, ids, by } = await seed()
    const other = createId('post')
    await db.insert(posts).values({
      id: other,
      boardId,
      title: 'Merged',
      content: 'x',
      statusId: ids[0],
      principalId: by.principalId,
      canonicalPostId: postId,
    })
    made.posts.unshift(other)
    const { principalId } = await seedPerson('user', 'voter')
    const links = [postId, other, postId, other, postId, other]
    const vote = (desired?: boolean) =>
      Promise.all(links.map((id) => voteOnPost(id, principalId, desired)))
    async function checkVotes(count: number) {
      const rows = await db
        .select({ id: postVotes.postId })
        .from(postVotes)
        .where(inArray(postVotes.postId, [postId, other]))
      expect(rows).toEqual(count ? [{ id: postId }] : [])
      const [post] = await db
        .select({ count: posts.voteCount })
        .from(posts)
        .where(eq(posts.id, postId))
      expect(post.count).toBe(count)
    }

    // Each pair of toggles adds and removes the same vote. Six explicit
    // requests for the same choice should leave that choice in place.
    for (let round = 0; round < 3; round++) {
      const results = await vote()
      expect(results.filter((result) => result.voted)).toHaveLength(3)
      await checkVotes(0)
    }
    await vote(true)
    await checkVotes(1)
    await vote(false)
    await checkVotes(0)
  })
})
