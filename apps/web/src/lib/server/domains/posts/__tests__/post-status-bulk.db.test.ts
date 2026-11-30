/**
 * Bulk status change (changeStatuses): many posts in one call, each through
 * the single-post path.
 *
 * - Every post changes; each follower gets one email per post they follow,
 *   carrying the comment, and the comment is posted on every post.
 * - Notify off: every post changes and carries the comment, nobody is told.
 * - Per post: a post the caller cannot see, a deleted post or a missing one
 *   is refused alone, with a reason; the rest still change.
 * - The whole call is refused, writing nothing, above the cap or for a status
 *   that does not exist.
 *
 * Real database (rolled back per test) and the real domain call; events are
 * captured where they would enter the outbox and resolved and delivered as
 * the relay does (as in post-status-notify.db.test.ts).
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createId,
  type BoardId,
  type PostId,
  type PostStatusId,
  type PrincipalId,
  type UserId,
} from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

vi.mock('@/lib/server/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/config')>()),
  config: { s3PublicUrl: undefined, baseUrl: 'http://localhost:3000' },
  getBaseUrl: () => 'http://localhost:3000',
}))

vi.mock('@/lib/server/domains/settings/settings.service', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/server/domains/settings/settings.service')>()
  const { DEFAULT_PORTAL_CONFIG } = await import('@/lib/server/domains/settings/settings.types')
  return { ...actual, getPortalConfig: async () => DEFAULT_PORTAL_CONFIG }
})

const CONTEXT = { workspaceName: 'Acme', portalBaseUrl: 'http://localhost:3100', logoUrl: null }
vi.mock('@/lib/server/events/hook-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/events/hook-context')>()),
  buildHookContext: async () => CONTEXT,
}))

const dispatched = vi.hoisted(() => [] as Array<Record<string, unknown>>)
vi.mock('@/lib/server/events/process', () => ({
  processEvent: async (event: Record<string, unknown>) => {
    dispatched.push(JSON.parse(JSON.stringify(event)))
  },
}))

const sent = vi.hoisted(() => ({
  status: [] as Array<{ to: string; postTitle: string; comment?: { text: string } }>,
  comment: [] as Array<{ to: string }>,
}))
vi.mock('@quackback/email', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@quackback/email')>()
  return {
    ...actual,
    sendStatusChangeEmail: async (opts: Parameters<typeof actual.sendStatusChangeEmail>[0]) => {
      sent.status.push({ to: opts.to, postTitle: opts.postTitle, comment: opts.comment })
      return { sent: true }
    },
    sendNewCommentEmail: async (opts: { to: string }) => {
      sent.comment.push({ to: opts.to })
      return { sent: true }
    },
  }
})

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  boards,
  eq,
  inArray,
  postComments,
  postStatuses,
  postSubscriptions,
  posts,
  principal,
  user,
} from '@/lib/server/db'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import { notificationResolver } from '@/lib/server/events/resolvers/notification.resolver'
import { emailHook } from '@/lib/server/events/handlers/email'
import { toLegacyEvent } from '@/lib/server/events/to-legacy-event'
import type { DomainEvent } from '@/lib/server/events/envelope'
import type { HookTarget } from '@/lib/server/events/hook-types'
import type { Actor } from '@/lib/server/policy/types'
import { STATUS_CHANGE_MAX_POSTS } from '@/lib/shared/status-change-limit'
import { changeStatuses } from '../post.status-bulk'

const fixture = await createDbTestFixture()

const suffix = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

async function seedPerson(role: 'admin' | 'user', name: string) {
  const userId = createId('user') as UserId
  const id = createId('principal') as PrincipalId
  const email = `${name.toLowerCase()}-${suffix()}@example.com`
  await testDb.insert(user).values({ id: userId, name, email })
  await testDb
    .insert(principal)
    .values({ id, userId, role, type: 'user', displayName: name, createdAt: new Date() })
  return { id, userId, email, name }
}

async function seedBoard(access = DEFAULT_BOARD_ACCESS): Promise<BoardId> {
  const id = createId('board') as BoardId
  await testDb.insert(boards).values({ id, slug: `b-${suffix()}`, name: 'Ideas', access })
  return id
}

async function seedPost(
  boardId: BoardId,
  statusId: PostStatusId,
  author: PrincipalId,
  title: string
) {
  const id = createId('post') as PostId
  await testDb
    .insert(posts)
    .values({ id, boardId, title, content: '.', statusId, principalId: author })
  await testDb
    .insert(postSubscriptions)
    .values({ postId: id, principalId: author, reason: 'author' })
  return id
}

/**
 * Three posts on one board: Ann wrote the first two, Ben the third; Vic voted
 * on the first and third. Tess (an admin) changes them.
 */
async function seed() {
  const ann = await seedPerson('user', 'Ann')
  const ben = await seedPerson('user', 'Ben')
  const vic = await seedPerson('user', 'Vic')
  const tess = await seedPerson('admin', 'Tess')
  const boardId = await seedBoard()
  const open = createId('post_status') as PostStatusId
  const planned = createId('post_status') as PostStatusId
  await testDb.insert(postStatuses).values([
    { id: open, name: 'Open', slug: `open-${open}` },
    { id: planned, name: 'Planned', slug: `planned-${planned}` },
  ])
  const p1 = await seedPost(boardId, open, ann.id, 'One')
  const p2 = await seedPost(boardId, open, ann.id, 'Two')
  const p3 = await seedPost(boardId, open, ben.id, 'Three')
  await testDb.insert(postSubscriptions).values([
    { postId: p1, principalId: vic.id, reason: 'vote' },
    { postId: p3, principalId: vic.id, reason: 'vote' },
  ])
  const adminActor: Actor = {
    principalId: tess.id,
    role: 'admin',
    principalType: 'user',
    segmentIds: new Set(),
  }
  const comment = (content: string) => ({
    content,
    author: {
      principalId: tess.id,
      userId: tess.userId,
      name: tess.name,
      email: tess.email,
      role: 'admin' as const,
    },
    actor: adminActor,
  })
  return { ann, ben, vic, tess, boardId, open, planned, p1, p2, p3, adminActor, comment }
}

async function deliverAll() {
  for (const event of dispatched) {
    const actor = event.actor as { type: string; principalId: string }
    const domainEvent = {
      eventId: event.id,
      seq: 0n,
      type: event.type,
      entityType: 'post',
      entityId: (event.data as { post: { id: string } }).post.id,
      actorType: actor.type === 'user' ? 'user' : 'service',
      actorId: actor.principalId,
      payload: event.data,
      context: { depth: 0 },
      schemaVersion: 1,
      occurredAt: new Date(event.timestamp as string),
    } as unknown as DomainEvent
    const legacy = toLegacyEvent(domainEvent)
    const targets: HookTarget[] = notificationResolver.interestedIn(domainEvent.type)
      ? await notificationResolver.resolve(domainEvent)
      : []
    for (const t of targets) {
      if (t.type === 'email') await emailHook.run(legacy, t.target, t.config)
    }
  }
}

async function statusOf(ids: PostId[]) {
  const rows = await testDb
    .select({ id: posts.id, statusId: posts.statusId })
    .from(posts)
    .where(inArray(posts.id, ids))
  return Object.fromEntries(rows.map((r) => [r.id, r.statusId]))
}

describe.skipIf(!fixture.available)('bulk status change', () => {
  beforeEach(fixture.begin)
  beforeEach(() => {
    dispatched.length = 0
    sent.status.length = 0
    sent.comment.length = 0
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('changes every post; each follower gets one email per post they follow, with the comment', async () => {
    const { ann, ben, vic, tess, planned, p1, p2, p3, adminActor, comment } = await seed()

    const result = await changeStatuses(
      [p1, p2, p3],
      planned,
      { principalId: tess.id },
      {
        notifySubscribers: true,
        comment: comment('Shipping in March'),
        policyActor: adminActor,
      }
    )

    expect(result).toEqual({ succeeded: [p1, p2, p3], failed: [] })
    expect(await statusOf([p1, p2, p3])).toEqual({ [p1]: planned, [p2]: planned, [p3]: planned })

    await deliverAll()
    // Ann follows two posts, Ben one, Vic two: five emails, no comment emails.
    const byPerson = (email: string) => sent.status.filter((s) => s.to === email)
    expect(
      byPerson(ann.email)
        .map((s) => s.postTitle)
        .sort()
    ).toEqual(['One', 'Two'])
    expect(byPerson(ben.email).map((s) => s.postTitle)).toEqual(['Three'])
    expect(
      byPerson(vic.email)
        .map((s) => s.postTitle)
        .sort()
    ).toEqual(['One', 'Three'])
    expect(sent.status).toHaveLength(5)
    expect(sent.status.every((s) => s.comment?.text === 'Shipping in March')).toBe(true)
    expect(sent.comment).toEqual([])

    // The comment is on each post, as Tess's, showing the move.
    const comments = await testDb
      .select()
      .from(postComments)
      .where(inArray(postComments.postId, [p1, p2, p3]))
    expect(comments).toHaveLength(3)
    for (const c of comments) {
      expect(c.principalId).toBe(tess.id)
      expect(c.content).toBe('Shipping in March')
      expect(c.statusChangeToId).toBe(planned)
    }
  })

  it('notify off: every post changes and carries the comment, and nobody is emailed', async () => {
    const { tess, planned, p1, p2, p3, adminActor, comment } = await seed()

    const result = await changeStatuses(
      [p1, p2, p3],
      planned,
      { principalId: tess.id },
      {
        notifySubscribers: false,
        comment: comment('Quiet move'),
        policyActor: adminActor,
      }
    )

    expect(result.failed).toEqual([])
    expect(await statusOf([p1, p2, p3])).toEqual({ [p1]: planned, [p2]: planned, [p3]: planned })
    await deliverAll()
    expect(sent.status).toEqual([])
    expect(sent.comment).toEqual([])
    const comments = await testDb
      .select()
      .from(postComments)
      .where(inArray(postComments.postId, [p1, p2, p3]))
    expect(comments.map((c) => c.content)).toEqual(['Quiet move', 'Quiet move', 'Quiet move'])
    // Webhooks and integrations still hear of each change.
    expect(dispatched.filter((e) => e.type === 'post.status_changed')).toHaveLength(3)
  })

  it('without a comment, followers get the plain status email per post', async () => {
    const { ann, tess, planned, p1, p2, adminActor } = await seed()

    await changeStatuses([p1, p2], planned, { principalId: tess.id }, { policyActor: adminActor })

    await deliverAll()
    expect(sent.status.filter((s) => s.to === ann.email)).toHaveLength(2)
    expect(sent.status.every((s) => s.comment === undefined)).toBe(true)
    expect(await testDb.select().from(postComments).where(eq(postComments.postId, p1))).toEqual([])
  })

  it('refuses a deleted post and a missing one alone, with a reason; the rest change', async () => {
    const { ann, tess, open, planned, p1, p2, p3, adminActor, comment } = await seed()
    await testDb.update(posts).set({ deletedAt: new Date() }).where(eq(posts.id, p2))
    const missing = createId('post') as PostId

    const result = await changeStatuses(
      [p1, p2, missing, p3],
      planned,
      { principalId: tess.id },
      {
        comment: comment('Planned'),
        policyActor: adminActor,
      }
    )

    expect(result.succeeded).toEqual([p1, p3])
    expect(result.failed).toEqual([
      { id: p2, code: 'POST_NOT_FOUND', reason: expect.any(String) },
      { id: missing, code: 'POST_NOT_FOUND', reason: expect.any(String) },
    ])
    expect(await statusOf([p1, p2, p3])).toEqual({ [p1]: planned, [p2]: open, [p3]: planned })
    // Nothing was posted or sent about the refused post.
    expect(await testDb.select().from(postComments).where(eq(postComments.postId, p2))).toEqual([])
    await deliverAll()
    expect(sent.status.filter((s) => s.to === ann.email).map((s) => s.postTitle)).toEqual(['One'])
  })

  it('checks access per post: a post on a board the caller cannot see is refused, the others change', async () => {
    const { ben, tess, open, planned, p1, p3 } = await seed()
    const teamBoard = await seedBoard({ ...DEFAULT_BOARD_ACCESS, view: 'team' })
    const hidden = await seedPost(teamBoard, open, ben.id, 'Hidden')
    // A caller who is not on the team (the server function refuses such a
    // caller outright; the per-post check holds on its own too).
    const outsider: Actor = {
      principalId: tess.id,
      role: 'user',
      principalType: 'user',
      segmentIds: new Set(),
    }

    const result = await changeStatuses(
      [p1, hidden, p3],
      planned,
      { principalId: tess.id },
      {
        policyActor: outsider,
      }
    )

    expect(result.succeeded).toEqual([p1, p3])
    expect(result.failed).toEqual([
      { id: hidden, code: 'POST_NOT_FOUND', reason: expect.any(String) },
    ])
    expect(await statusOf([hidden])).toEqual({ [hidden]: open })
  })

  it('a comment from someone off the team is refused per post, and nothing is written', async () => {
    const { tess, open, planned, p1, p2, adminActor, comment } = await seed()
    const notTeam = { ...comment('Hi'), author: { ...comment('Hi').author, role: 'user' as const } }

    const result = await changeStatuses(
      [p1, p2],
      planned,
      { principalId: tess.id },
      {
        comment: notTeam,
        policyActor: adminActor,
      }
    )

    expect(result.succeeded).toEqual([])
    expect(result.failed.map((f) => f.code)).toEqual([
      'STATUS_CHANGE_FORBIDDEN',
      'STATUS_CHANGE_FORBIDDEN',
    ])
    expect(await statusOf([p1, p2])).toEqual({ [p1]: open, [p2]: open })
    expect(dispatched).toEqual([])
  })

  it('a post named twice is changed once', async () => {
    const { tess, planned, p1, adminActor, comment } = await seed()

    const result = await changeStatuses(
      [p1, p1],
      planned,
      { principalId: tess.id },
      {
        comment: comment('Once'),
        policyActor: adminActor,
      }
    )

    expect(result).toEqual({ succeeded: [p1], failed: [] })
    expect(
      await testDb.select().from(postComments).where(eq(postComments.postId, p1))
    ).toHaveLength(1)
  })

  it(`refuses more than ${STATUS_CHANGE_MAX_POSTS} posts, writing nothing`, async () => {
    const { tess, open, planned, p1, adminActor } = await seed()
    const ids = [
      p1,
      ...Array.from({ length: STATUS_CHANGE_MAX_POSTS }, () => createId('post') as PostId),
    ]

    await expect(
      changeStatuses(ids, planned, { principalId: tess.id }, { policyActor: adminActor })
    ).rejects.toMatchObject({ code: 'TOO_MANY_POSTS' })
    expect(await statusOf([p1])).toEqual({ [p1]: open })
  })

  it('refuses a status that does not exist, writing nothing', async () => {
    const { tess, open, p1, adminActor } = await seed()

    await expect(
      changeStatuses(
        [p1],
        createId('post_status') as PostStatusId,
        { principalId: tess.id },
        {
          policyActor: adminActor,
        }
      )
    ).rejects.toMatchObject({ code: 'STATUS_NOT_FOUND' })
    expect(await statusOf([p1])).toEqual({ [p1]: open })
    expect(dispatched).toEqual([])
  })
})
