import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type BoardId, type PostId, type PrincipalId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  boards,
  conversationMessages,
  conversations,
  eq,
  postCommentReactions,
  postComments,
  postVotes,
  posts,
  principal,
  sql,
  user,
} from '@/lib/server/db'
import { ANONYMOUS_ACTOR } from '@/lib/server/policy/types'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import { listPortalUsers } from '../user.service'
import { getPortalUserDetail } from '../user.detail'
import { getPublicUserProfile } from '../user.public-profile'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ marker: principal.testOwnerPrincipalId }).from(principal).limit(0)
  },
})
let boardId: BoardId, owner: PrincipalId, other: PrincipalId, testCustomer: PrincipalId
let label: string

async function person(type: 'user' | 'anonymous' = 'user') {
  const userId = createId('user')
  const id = createId('principal')
  await testDb.insert(user).values({ id: userId, name: label, email: `${userId}@example.com` })
  await testDb.insert(principal).values({ id, userId, type, role: 'user', createdAt: new Date() })
  return id
}

async function post(by: PrincipalId, metadata: Record<string, unknown> | null = null) {
  const id = createId('post')
  await testDb.insert(posts).values({
    id,
    boardId,
    principalId: by,
    title: 'Acme idea',
    content: 'Please add this.',
    widgetMetadata: metadata as Record<string, string> | null,
  })
  return id
}

async function commentAndVote(by: PrincipalId, postId: PostId) {
  await testDb.insert(postComments).values({ postId, principalId: by, content: 'Acme comment' })
  await testDb.insert(postVotes).values({ postId, principalId: by })
}

/** Test content is what a test customer authored; engaging with it is not real activity. */
async function testActivity() {
  const testPostId = await post(testCustomer, { test: 'false' })
  await commentAndVote(owner, testPostId)
  return [testPostId]
}

async function realActivity() {
  const authored = await post(owner)
  const engaged = await post(other)
  await commentAndVote(owner, engaged)
  await testDb.insert(postComments).values({
    postId: authored,
    principalId: testCustomer,
    content: 'Acme test comment',
  })
  return { authored, engaged }
}

describe('test activity stays outside people and public profiles', () => {
  beforeEach(async () => {
    expect(fixture.available).toBe(true)
    await fixture.begin()
    const [database] = await testDb.execute(sql`select current_database() as name`)
    expect(String(database.name)).toMatch(/^quackback_test(?:_\w+)?$/)
    label = `Acme ${createId('user')}`
    owner = await person()
    other = await person()
    testCustomer = createId('principal')
    await testDb.insert(principal).values({
      id: testCustomer,
      type: 'anonymous',
      role: 'user',
      createdAt: new Date(),
      testOwnerPrincipalId: owner,
    })
    boardId = createId('board')
    await testDb.insert(boards).values({ id: boardId, name: 'Acme', slug: String(boardId) })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('includes a lead with only a pending post in the full workspace archive', async () => {
    const { createUsersExporter } = await import('../../export/entities/users')
    const lead = await person('anonymous')
    const id = await post(lead)
    await testDb.update(posts).set({ moderationState: 'pending' }).where(eq(posts.id, id))
    const restricted = await listPortalUsers({ search: label, lifecycle: 'leads' }, [])
    expect(restricted.items.map((item) => item.principalId)).not.toContain(lead)
    const archive = createUsersExporter()
    const people = await archive.fetchPage(0, 5000)
    const row = people.find((item) => item.principalId === lead)
    expect(row).toMatchObject({ isLead: true, postCount: 1 })
    expect(archive.serialize(row!)).toContain(',1,0,0,')
  })

  it('counts activity beyond the detail preview and honors the same grants as the directory', async () => {
    const visible = await post(other)
    await commentAndVote(owner, visible)
    await testDb.insert(postComments).values([
      { postId: visible, principalId: owner, content: 'Internal', isPrivate: true },
      { postId: visible, principalId: owner, content: 'Queued', moderationState: 'pending' },
    ])
    const hidden = await post(other)
    await testDb.update(posts).set({ moderationState: 'pending' }).where(eq(posts.id, hidden))
    await commentAndVote(owner, hidden)
    for (let i = 0; i < 105; i++) {
      const postId = await post(other)
      await testDb.insert(postVotes).values({ postId, principalId: owner })
    }
    const grants = ['post.view_private', 'comment.view_private', 'comment.moderate'] as const
    for (let mask = 0; mask < 8; mask++) {
      const permissions = grants.filter((_, index) => (mask & (1 << index)) !== 0)
      const page = await listPortalUsers({ search: label }, permissions)
      const row = page.items.find((item) => item.principalId === owner)!
      const detail = (await getPortalUserDetail(owner, { permissions }))!
      expect(row.voteCount).toBeGreaterThan(100)
      expect(detail).toMatchObject({
        postCount: row.postCount,
        commentCount: row.commentCount,
        voteCount: row.voteCount,
      })
      if (!permissions.includes('post.view_private')) {
        expect(detail.engagedPosts.map((item) => item.id)).not.toContain(hidden)
      }
    }
  })

  it('matches interactive counts on wide export pages for people and leads', async () => {
    const inactive = await person()
    const lead = await person('anonymous')
    const { engaged } = await realActivity()
    const [testPost] = await testActivity()
    await commentAndVote(inactive, testPost)
    await commentAndVote(lead, engaged)
    await post(lead)
    await testDb.insert(postComments).values([
      { postId: engaged, principalId: owner, content: 'Internal', isPrivate: true },
      { postId: engaged, principalId: owner, content: 'Queued', moderationState: 'pending' },
      { postId: engaged, principalId: lead, content: 'Removed', deletedAt: new Date() },
    ])

    const filters = { search: label, limit: 5000 }
    const wide = await listPortalUsers(filters, [])
    expect(wide).toEqual(await listPortalUsers({ ...filters, limit: 20 }, []))
    expect(wide.items.find((row) => row.principalId === owner)).toMatchObject({
      postCount: 1,
      commentCount: 1,
      voteCount: 1,
    })
    expect(wide.items.find((row) => row.principalId === inactive)).toMatchObject({
      postCount: 0,
      commentCount: 0,
      voteCount: 0,
    })
    const elevated = await listPortalUsers(filters, ['comment.view_private', 'comment.moderate'])
    expect(elevated.items.find((row) => row.principalId === owner)?.commentCount).toBe(3)
    const leads = await listPortalUsers({ ...filters, lifecycle: 'leads' }, [])
    expect(leads.items).toMatchObject([
      { principalId: lead, postCount: 1, commentCount: 1, voteCount: 1 },
    ])
    const tail = await listPortalUsers({ ...filters, offset: 1 }, [])
    expect(tail.items).toEqual(wide.items.slice(1))
    const empty = await listPortalUsers({ ...filters, offset: wide.total }, [])
    expect(empty.items).toEqual([])
  })

  it('agrees on activity counts across query paths for every visibility combination', async () => {
    const visible = await post(other)
    await commentAndVote(owner, visible)
    await testActivity()
    await testDb.insert(postComments).values([
      { postId: visible, principalId: owner, content: 'Private', isPrivate: true },
      { postId: visible, principalId: owner, content: 'Queued', moderationState: 'pending' },
      { postId: visible, principalId: owner, content: 'Removed', moderationState: 'deleted' },
      { postId: visible, principalId: owner, content: 'Hidden', deletedAt: new Date() },
    ])

    for (const state of ['pending', 'deleted', 'trashed'] as const) {
      const postId = await post(other)
      const change = state === 'trashed' ? { deletedAt: new Date() } : { moderationState: state }
      await testDb.update(posts).set(change).where(eq(posts.id, postId))
      await commentAndVote(owner, postId)
    }

    const grants = ['post.view_private', 'comment.view_private', 'comment.moderate'] as const
    for (let mask = 0; mask < 8; mask++) {
      const permissions = grants.filter((_, index) => (mask & (1 << index)) !== 0)
      const regular = await listPortalUsers({ search: label, limit: 20 }, permissions)
      const bulk = await listPortalUsers({ search: label, limit: 500 }, permissions)
      expect(bulk).toEqual(regular)
      const ranked = await listPortalUsers({ search: label, sort: 'most_active' }, permissions)
      expect(new Map(ranked.items.map((entry) => [entry.principalId, entry]))).toEqual(
        new Map(bulk.items.map((entry) => [entry.principalId, entry]))
      )
      const visiblePosts = permissions.includes('post.view_private') ? 2 : 1
      const extraComments =
        Number(permissions.includes('comment.view_private')) +
        Number(permissions.includes('comment.moderate'))
      expect(bulk.items.find((row) => row.principalId === other)?.postCount).toBe(visiblePosts)
      expect(bulk.items.find((row) => row.principalId === owner)).toMatchObject({
        voteCount: visiblePosts,
        commentCount: visiblePosts + extraComments,
      })
    }
  })

  it('keeps directory counters and count filters on real posts, comments and votes', async () => {
    await testActivity()
    await realActivity()
    const directory = await listPortalUsers({ search: label }, [])
    expect(directory.items.find((item) => item.principalId === owner)).toMatchObject({
      postCount: 1,
      commentCount: 1,
      voteCount: 1,
    })
    for (const field of ['postCount', 'commentCount', 'voteCount'] as const) {
      const filtered = await listPortalUsers({ search: label, [field]: { op: 'gt', value: 1 } }, [])
      expect(filtered.items).toHaveLength(0)
      expect(filtered.total).toBe(0)
    }
    // A legacy client marker on the person's own idea is real activity.
    await post(owner, { test: 'true' })
    const after = await listPortalUsers({ search: label }, [])
    expect(after.items.find((item) => item.principalId === owner)?.postCount).toBe(2)
  })

  it('ranks all people by real activity, retaining customers with no activity', async () => {
    const inactive = await person()
    const lead = await person('anonymous')
    const popular = await post(other)
    await post(other)
    await post(other)
    await post(owner)
    await commentAndVote(owner, popular)
    await commentAndVote(owner, await post(other))
    // A more active anonymous visitor belongs in Leads, even without a search filter.
    for (let i = 0; i < 4; i++) await commentAndVote(lead, await post(lead))
    // More interactions with test content must not put the inactive user on top.
    for (let i = 0; i < 4; i++) await commentAndVote(inactive, await post(testCustomer))

    for (const sort of ['most_active', 'most_posts', 'most_comments', 'most_votes'] as const) {
      const page = await listPortalUsers({ sort, limit: 100 }, [])
      const people = page.items.filter((row) => row.name === label)
      expect(people).toHaveLength(3)
      expect(people[0].principalId).toBe(sort === 'most_posts' ? other : owner)
      expect(people.find((row) => row.principalId === inactive)).toMatchObject({
        postCount: 0,
        commentCount: 0,
        voteCount: 0,
      })
      const filtered = await listPortalUsers({ sort, search: label }, [])
      expect(filtered.items[0].principalId).toBe(people[0].principalId)
      const leads = await listPortalUsers({ sort, lifecycle: 'leads', limit: 100 }, [])
      expect(leads.items.find((row) => row.principalId === lead)).toMatchObject({
        postCount: 4,
        commentCount: 4,
        voteCount: 4,
      })
    }
  })

  it('keeps user detail activity and per-post comments on real content', async () => {
    await testActivity()
    const real = await realActivity()
    const detail = await getPortalUserDetail(owner, { permissions: [] })
    expect(detail).toMatchObject({ postCount: 1, commentCount: 1, voteCount: 1 })
    expect(detail!.engagedPosts.map((item) => item.id).sort()).toEqual(
      [real.authored, real.engaged].sort()
    )
    expect(detail!.engagedPosts.find((item) => item.id === real.authored)?.commentCount).toBe(0)
  })

  it('hides test-only public profiles and keeps real activity lists and counts', async () => {
    await testActivity()
    expect(await getPublicUserProfile(owner, ANONYMOUS_ACTOR)).toBeNull()
    const real = await realActivity()
    const profile = await getPublicUserProfile(owner, ANONYMOUS_ACTOR)
    expect(profile).toMatchObject({ postCount: 1, commentCount: 1, voteCount: 1 })
    expect(profile!.posts.map((item) => item.postId)).toEqual([real.authored])
    expect(profile!.comments.map((item) => item.postId)).toEqual([real.engaged])
    expect(profile!.upvotes.map((item) => item.postId)).toEqual([real.engaged])
  })

  it('does not promote anonymous visitors with only test activity into Leads', async () => {
    const [commenter, voter, reactor, realLead, legacyLead] = await Promise.all(
      Array.from({ length: 5 }, () => person('anonymous'))
    )
    const testPost = await post(testCustomer)
    const [testComment] = await testDb
      .insert(postComments)
      .values({ postId: testPost, principalId: commenter, content: 'Acme test comment' })
      .returning({ id: postComments.id })
    await testDb.insert(postVotes).values({ postId: testPost, principalId: voter })
    await testDb.insert(postCommentReactions).values({
      commentId: testComment.id,
      principalId: reactor,
      emoji: '👍',
    })
    const [conversation] = await testDb
      .insert(conversations)
      .values({ visitorPrincipalId: testCustomer, channel: 'messenger' })
      .returning({ id: conversations.id })
    await testDb.insert(conversationMessages).values({
      conversationId: conversation.id,
      principalId: testCustomer,
      senderType: 'visitor',
      content: 'Acme test message',
    })
    await post(realLead)
    await post(legacyLead, { test: true })
    const leads = await listPortalUsers({ lifecycle: 'leads', search: label }, [])
    expect(leads.items.map((item) => item.principalId).sort()).toEqual(
      [realLead, legacyLead].sort()
    )
    expect(leads.total).toBe(2)
  })
})
