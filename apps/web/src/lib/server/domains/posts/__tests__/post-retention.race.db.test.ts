/**
 * Real-Postgres proof of what `post-retention` does while somebody else is
 * using a post: a restore that has passed its check always wins, a restore
 * that waited past the deadline is refused, and a locked vote makes the job
 * give up instead of hang.
 *
 * The two sides need their own connections and must see each other's writes,
 * so the rows are committed (into the private test database) and removed
 * afterwards.
 */
import { requireTestDatabaseUrl, testDatabaseUnusable } from '@/lib/server/__tests__/test-database'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { createId, toUuid, type BoardId, type PostId, type PrincipalId } from '@quackback/ids'

const race = vi.hoisted(() => ({
  db: null as unknown,
  /** Holds the next post update until it resolves. */
  hold: null as Promise<void> | null,
  onHeld: () => {},
}))

type Target = Record<string | symbol, unknown>
type Fn = (...args: unknown[]) => unknown

vi.mock('@/lib/server/db', async (importOriginal) => {
  /** The database, except that an update waits for `race.hold` before it is sent. */
  const pausing = (get: () => Target): Target =>
    new Proxy({} as Target, {
      get(_, prop) {
        const target = get()
        const value = target[prop]
        if (typeof value !== 'function') return value
        if (prop === 'transaction') {
          return (body: Fn, ...rest: unknown[]) =>
            (value as Fn).call(target, (tx: unknown) => body(pausing(() => tx as Target)), ...rest)
        }
        if (prop === 'update' && race.hold) {
          const hold = race.hold
          race.hold = null
          return (table: unknown) => ({
            set: (values: unknown) => ({
              where: (condition: unknown) => ({
                returning: async () => {
                  race.onHeld()
                  await hold
                  const real = target as unknown as typeof import('@/lib/server/db').db
                  return real
                    .update(table as never)
                    .set(values as never)
                    .where(condition as never)
                    .returning()
                },
              }),
            }),
          })
        }
        return value.bind(target)
      },
    })
  return {
    ...(await importOriginal<typeof import('@/lib/server/db')>()),
    db: pausing(() => race.db as Target),
  }
})
vi.mock('@/lib/server/events/dispatch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/events/dispatch')>()),
  dispatchPostRestored: vi.fn(),
}))
vi.mock('@/lib/server/domains/activity/activity.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/activity/activity.service')>()),
  createActivity: vi.fn(),
}))

import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { purgeDeletedPosts } from '../post.retention'
import { restorePost } from '../post.user-actions'

const WINDOW_MS = 30 * 86_400_000
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

let sql: postgres.Sql
const boardId = createId('board') as BoardId
const authorId = createId('principal') as PrincipalId

/** A post whose restore window closes `ms` from now. */
async function postExpiringIn(ms: number): Promise<PostId> {
  const id = createId('post') as PostId
  await sql`
    INSERT INTO posts (id, board_id, title, content, principal_id, deleted_at)
    VALUES (${toUuid(id)}, ${toUuid(boardId)}, 'Dark mode', 'Please', ${toUuid(authorId)},
            ${new Date(Date.now() - WINDOW_MS + ms).toISOString()})
  `
  return id
}

async function stateOf(id: PostId): Promise<'live' | 'deleted' | 'gone'> {
  const [row] = await sql`SELECT deleted_at FROM posts WHERE id = ${toUuid(id)}`
  if (!row) return 'gone'
  return row.deleted_at ? 'deleted' : 'live'
}

describe('post retention beside other writers', () => {
  beforeAll(async () => {
    try {
      sql = postgres(requireTestDatabaseUrl(), { max: 6, onnotice: () => {} })
      await sql`SELECT 1`
    } catch (error) {
      // A test database that cannot be used fails this file. It never skips.
      throw testDatabaseUnusable(error)
    }
    race.db = createDbFromSql(sql)
    await sql`INSERT INTO principal (id, type, role, created_at)
              VALUES (${toUuid(authorId)}, 'anonymous', 'user', now())`
    await sql`INSERT INTO boards (id, slug, name)
              VALUES (${toUuid(boardId)}, ${`race-${boardId}`}, 'Race')`
  })
  afterAll(async () => {
    if (!sql) return
    await sql`DELETE FROM posts WHERE board_id = ${toUuid(boardId)}`
    await sql`DELETE FROM boards WHERE id = ${toUuid(boardId)}`
    await sql`DELETE FROM principal WHERE id = ${toUuid(authorId)}`
    await sql.end()
  })

  it('leaves a post whose restore passed its check just before the deadline', async () => {
    const id = await postExpiringIn(1_000)
    let release = () => {}
    race.hold = new Promise((resolve) => (release = resolve))
    const held = new Promise<void>((resolve) => (race.onHeld = resolve))

    const restoring = restorePost(id)
    await held
    await sleep(1_100)
    await purgeDeletedPosts()
    release()

    await expect(restoring).resolves.toMatchObject({ id, deletedAt: null })
    expect(await stateOf(id)).toBe('live')
  })

  it('refuses a restore that waited for the post until after the deadline', async () => {
    const id = await postExpiringIn(500)
    const blocker = await sql.reserve()
    try {
      await blocker`BEGIN`
      await blocker`SELECT id FROM posts WHERE id = ${toUuid(id)} FOR UPDATE`
      const restoring = restorePost(id)
      const outcome = expect(restoring).rejects.toMatchObject({ code: 'RESTORE_EXPIRED' })
      await sleep(700)
      await blocker`COMMIT`
      await outcome
    } finally {
      blocker.release()
    }
    expect(await stateOf(id)).toBe('deleted')
  })

  it('gives up on a batch when somebody holds one of its votes, and takes it next time', async () => {
    const id = await postExpiringIn(-60_000)
    await sql`INSERT INTO post_votes (id, post_id, principal_id)
              VALUES (${toUuid(createId('post_vote'))}, ${toUuid(id)}, ${toUuid(authorId)})`
    const blocker = await sql.reserve()
    try {
      await blocker`BEGIN`
      await blocker`SELECT id FROM post_votes WHERE post_id = ${toUuid(id)} FOR UPDATE`
      await expect(purgeDeletedPosts({ lockWaitMs: 100 })).rejects.toMatchObject({
        cause: { code: '55P03' },
      })
      expect(await stateOf(id)).toBe('deleted')
    } finally {
      await blocker`ROLLBACK`
      blocker.release()
    }

    await purgeDeletedPosts()
    expect(await stateOf(id)).toBe('gone')
  })
})
