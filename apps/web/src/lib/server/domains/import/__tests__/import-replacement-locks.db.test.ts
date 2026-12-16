import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { createId, toUuid } from '@quackback/ids'
import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { requireTestDatabaseUrl, testDatabaseUnusable } from '@/lib/server/__tests__/test-database'

// A delete locks the canonical, then releases its sources. The import must
// never keep a source locked while waiting for that canonical. The connections
// need committed data, so keep it in a schema visible only to this test.
const schema = `import_locks_${crypto.randomUUID().replaceAll('-', '')}`
const connect = () =>
  postgres(requireTestDatabaseUrl(), {
    max: 1,
    onnotice: () => {},
    connection: { search_path: schema, lock_timeout: 10_000 },
  })
const writer = connect()
const deleter = connect()
const database = createDbFromSql(writer)
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: database,
}))
const { replaceImportedPosts } = await import('../import-post-replacements')

const canonical = createId('post')
const source = createId('post')
const voter = createId('principal')

beforeAll(async () => {
  try {
    await writer`CREATE SCHEMA ${writer(schema)}`
    await writer`CREATE TABLE posts (LIKE public.posts INCLUDING ALL)`
    await writer`CREATE TABLE post_tag_assignments (LIKE public.post_tag_assignments INCLUDING ALL)`
    await writer`CREATE TABLE post_votes (LIKE public.post_votes INCLUDING ALL)`
    // LIKE leaves out the foreign keys that lock posts and voters.
    await writer`CREATE TABLE principal (id uuid PRIMARY KEY)`
    await writer`INSERT INTO principal (id) VALUES (${toUuid(voter)})`
    await writer`ALTER TABLE post_votes ADD FOREIGN KEY (post_id) REFERENCES posts(id),
      ADD FOREIGN KEY (principal_id) REFERENCES principal(id)`
  } catch (err) {
    throw testDatabaseUnusable(err)
  }
})

beforeEach(async () => {
  await writer`TRUNCATE posts, post_votes`
  await writer`
    INSERT INTO posts (id, board_id, principal_id, title, content, canonical_post_id)
    VALUES (${toUuid(canonical)}, gen_random_uuid(), gen_random_uuid(), 'Canon', '', NULL),
           (${toUuid(source)}, gen_random_uuid(), gen_random_uuid(), 'Source', '', ${toUuid(canonical)})
  `
})

afterAll(async () => {
  try {
    await writer`DROP SCHEMA IF EXISTS ${writer(schema)} CASCADE`
  } finally {
    await Promise.all([writer.end(), deleter.end()])
  }
})

const replacementRow = {
  title: 'Imported',
  content: 'Body',
  statusGiven: false,
  statusId: null,
  voteCount: null,
  createdAt: new Date(),
}

it.each([false, true])(
  'lets a concurrent delete release the source while importing both posts (voters %s)',
  async (withVoters) => {
    const [{ pid }] = await writer`SELECT pg_backend_pid() AS pid`
    const voters = withVoters ? [{ principalId: voter, createdAt: null }] : undefined
    const batch = new Map(
      [source, canonical].map((id) => [id, { row: replacementRow, voters, tagIds: [] }])
    )
    let replacement: Promise<void> | undefined
    let failure: unknown
    try {
      await deleter.begin(async (tx) => {
        await tx`SELECT id FROM posts WHERE id = ${toUuid(canonical)} FOR UPDATE`
        replacement = replaceImportedPosts(batch).catch((error) => {
          failure = error
        })
        // Observe the actual wait instead of relying on a timing window.
        await expect
          .poll(
            async () => {
              const [lock] =
                await tx`SELECT pg_backend_pid() = ANY(pg_blocking_pids(${pid})) AS waiting`
              return lock.waiting || Boolean(failure)
            },
            { timeout: 5000 }
          )
          .toBe(true)

        await tx`UPDATE posts SET deleted_at = now() WHERE id = ${toUuid(canonical)}`
        await tx`SELECT id FROM posts WHERE id = ${toUuid(source)} FOR UPDATE NOWAIT`
        await tx`UPDATE posts SET canonical_post_id = NULL WHERE id = ${toUuid(source)}`
      })
    } finally {
      await replacement
      if (failure) throw failure
    }
    const votes = await writer`SELECT post_id FROM post_votes`
    expect(votes).toHaveLength(withVoters ? 2 : 0)
    const rows = await writer`
      SELECT title, deleted_at IS NOT NULL AS deleted, canonical_post_id FROM posts ORDER BY deleted
    `
    expect(rows).toEqual([
      { title: 'Imported', deleted: false, canonical_post_id: null },
      { title: 'Imported', deleted: true, canonical_post_id: null },
    ])
  }
)

// The passage splitter moves through its backlog one post per transaction.
// Move the lock before each release so the next attempt meets a different post.
it('keeps making progress when the busy post changes between attempts', async () => {
  const third = createId('post')
  await writer`
    INSERT INTO posts (id, board_id, principal_id, title, content)
    VALUES (${toUuid(third)}, gen_random_uuid(), gen_random_uuid(), 'Third', '')
  `
  const [{ pid }] = await writer`SELECT pg_backend_pid() AS pid`
  const ids = [source, canonical, third]
  const batch = new Map(ids.map((id) => [id, { row: replacementRow, tagIds: [] }]))
  const other = connect()
  const holders = [deleter, other]
  const hold = async (index: number) => {
    const holder = holders[index % 2]
    await holder`BEGIN`
    await holder`SELECT id FROM posts WHERE id = ${toUuid(ids[index])} FOR UPDATE`
  }
  let failure: unknown
  let replacement: Promise<void> | undefined
  try {
    await hold(0)
    replacement = replaceImportedPosts(batch).catch((error) => {
      failure = error
    })
    for (const index of ids.keys()) {
      const holder = holders[index % 2]
      await expect
        .poll(
          async () => {
            const [lock] =
              await holder`SELECT pg_backend_pid() = ANY(pg_blocking_pids(${pid})) AS waiting`
            return lock.waiting || Boolean(failure)
          },
          { timeout: 5000 }
        )
        .toBe(true)
      if (failure) break
      if (index + 1 < ids.length) await hold(index + 1)
      await holder`COMMIT`
    }
  } finally {
    await Promise.all(holders.map((holder) => holder`ROLLBACK`))
    await other.end()
    await replacement
  }
  if (failure) throw failure
  const updated = await writer`SELECT id FROM posts WHERE title = 'Imported'`
  expect(updated).toHaveLength(3)
})
