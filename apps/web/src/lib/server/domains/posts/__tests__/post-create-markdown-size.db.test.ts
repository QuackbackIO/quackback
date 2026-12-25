/**
 * What a post written as markdown puts in the database. The parsed document is
 * stored as it comes from the parser, and the `content` column is written
 * from it, so a body that asks for far more table than it writes must not
 * reach either as more than a small multiple of its text.
 */
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createId, type BoardId, type PostId, type PrincipalId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { boards, eq, postStatuses, posts, principal, sql, user } from '@/lib/server/db'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import { DEFAULT_PORTAL_CONFIG } from '@/lib/server/domains/settings/settings.types'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/events/dispatch', async (original) => ({
  ...(await original<typeof import('@/lib/server/events/dispatch')>()),
  dispatchPostStatusChanged: vi.fn(),
  dispatchPostUpdated: vi.fn(),
  dispatchPostOwnerAssigned: vi.fn(),
  dispatchPostVoted: vi.fn(),
}))
vi.mock('@/lib/server/domains/activity/activity.service', () => ({ createActivity: vi.fn() }))
vi.mock('@/lib/server/content/rehost-images', () => ({
  rehostExternalImages: async (json: unknown) => json,
}))
vi.mock('@/lib/server/domains/posts/post.autotag', () => ({ autoTagPost: async () => [] }))
vi.mock('@/lib/server/domains/embeddings/embedding.service', () => ({
  generatePostEmbedding: async () => undefined,
}))
vi.mock('@/lib/server/domains/settings/settings.service', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/settings/settings.service')>()),
  getPortalConfig: async () => DEFAULT_PORTAL_CONFIG,
}))

import { createPost, updatePost } from '../post.service'

const fixture = await createDbTestFixture()
let admin: PrincipalId
let boardId: BoardId

const teamAuthor = () => ({
  principalId: admin,
  actor: { principalId: admin, principalType: 'user', role: 'admin' } as never,
})

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  admin = createId('principal')
  const adminUser = createId('user')
  await testDb.insert(user).values({ id: adminUser, name: 'Admin', email: 'admin@example.com' })
  await testDb
    .insert(principal)
    .values({ id: admin, userId: adminUser, type: 'user', role: 'admin', createdAt: new Date() })
  boardId = createId('board')
  await testDb
    .insert(boards)
    .values({ id: boardId, name: 'Feedback', slug: String(boardId), access: DEFAULT_BOARD_ACCESS })
  // Only the status below is live, and the open slug is free to insert.
  await testDb.update(postStatuses).set({
    deletedAt: new Date(),
    isDefault: false,
    slug: sql`${postStatuses.slug} || '-was-' || ${postStatuses.id}`,
  })
  await testDb
    .insert(postStatuses)
    .values({ id: createId('post_status'), name: 'Open', slug: 'open' })
})
afterEach(fixture.rollback)
afterAll(fixture.close)

/** What the row holds, measured by the database. */
async function storedSizes(postId: PostId) {
  const [row] = await testDb
    .select({
      jsonBytes: sql<number>`octet_length(${posts.contentJson}::text)`.mapWith(Number),
      contentChars: sql<number>`length(${posts.content})`.mapWith(Number),
      hasTable: sql<boolean>`${posts.contentJson}::text like '%"table"%'`,
    })
    .from(posts)
    .where(eq(posts.id, postId))
  return row!
}

it('stores a wide header over short rows as its text, not as the table it asks for', async () => {
  // 250 columns over 499 rows of one character: 125,000 cells from 2,000 characters.
  const content = ['|a'.repeat(250), '|-'.repeat(250), ...Array<string>(499).fill('x')].join('\n')
  expect(content.length).toBeLessThanOrEqual(2_000)

  const post = await createPost({ boardId, title: 'Wide', content }, teamAuthor(), {
    skipDispatch: true,
  })

  const stored = await storedSizes(post.id)
  expect(stored.hasTable).toBe(false)
  expect(stored.jsonBytes).toBeLessThan(64 * content.length)
  expect(stored.contentChars).toBeLessThan(4 * content.length)
  // Every line is still there to read.
  expect(post.content.split('\n').filter((line) => line.trim() === 'x')).toHaveLength(499)
})

it('stores one long cell over short rows without padding every row to it', async () => {
  const content = ['|a|b', '|-|-', `|${'y'.repeat(1_000)}`, ...Array<string>(490).fill('x')].join(
    '\n'
  )
  expect(content.length).toBeLessThanOrEqual(2_000)

  const post = await createPost({ boardId, title: 'Padded', content }, teamAuthor(), {
    skipDispatch: true,
  })

  const stored = await storedSizes(post.id)
  expect(stored.hasTable).toBe(true)
  expect(stored.contentChars).toBeLessThan(4 * content.length)
  expect(stored.jsonBytes).toBeLessThan(64 * content.length)
})

it('stores an ordinary table as a table', async () => {
  const content = '| Plan | Seats |\n| --- | --- |\n| Pro | 5 |\n| Business | 20 |'

  const post = await createPost({ boardId, title: 'Plans', content }, teamAuthor(), {
    skipDispatch: true,
  })

  const stored = await storedSizes(post.id)
  expect(stored.hasTable).toBe(true)
  expect(post.content).toContain('| Pro')
})

it('an edit that sends only a document writes the copy from that document, never the old or a blank one', async () => {
  const post = await createPost(
    { boardId, title: 'Edited', content: 'The first version.' },
    teamAuthor(),
    { skipDispatch: true }
  )
  const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
  const row = (text: string) => ({
    type: 'tableRow',
    content: [{ type: 'tableCell', content: [paragraph(text)] }],
  })
  // One long cell over many short rows: as markdown, every row is padded to the long one.
  const contentJson = {
    type: 'doc',
    content: [
      paragraph('The second version.'),
      { type: 'table', content: [row(`wide ${'y'.repeat(4_000)}`), ...Array(120).fill(row('x'))] },
    ],
  }

  const updated = await updatePost(post.id, { contentJson }, { principalId: admin })

  const stored = await storedSizes(post.id)
  expect(updated.content).toContain('The second version.')
  expect(updated.content).toContain('wide yyyy')
  expect(updated.content).not.toContain('The first version.')
  expect(stored.contentChars).toBeLessThan(6_000)
  expect(stored.hasTable).toBe(true)
})

it('an edit that sends only an embed or an image does not blank the copy', async () => {
  const post = await createPost(
    { boardId, title: 'Media', content: 'The first version.' },
    teamAuthor(),
    { skipDispatch: true }
  )

  // A link embed has no text of its own: the copy names what it embeds.
  const embed = { type: 'quackbackEmbed', attrs: { kind: 'article', id: 'getting-started' } }
  const embedded = await updatePost(
    post.id,
    { contentJson: { type: 'doc', content: [embed] } },
    { principalId: admin }
  )
  expect(embedded.content).toContain('getting-started')
  expect(embedded.content).not.toContain('The first version.')

  const emptied = await updatePost(
    post.id,
    { contentJson: { type: 'doc', content: [{ type: 'paragraph' }] } },
    { principalId: admin }
  )
  expect(emptied.content).toBe('')
})

it('writes lines many levels deep to the copy as they were sent', async () => {
  // A post body at its cap. Written from the document it would be a megabyte.
  const content = '> '.repeat(100) + 'a\n'.repeat(4_900)
  expect(content.length).toBe(10_000)

  const post = await createPost({ boardId, title: 'Deep', content }, teamAuthor(), {
    skipDispatch: true,
  })

  const stored = await storedSizes(post.id)
  expect(stored.contentChars).toBeLessThanOrEqual(content.length)
  expect(stored.jsonBytes).toBeLessThan(64 * content.length)
})
