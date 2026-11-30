/**
 * Change status with an optional comment and a notify switch.
 *
 * - Notify on with a comment: each follower gets ONE status email and ONE
 *   in-app notice, both carrying the new status and the comment, and no
 *   separate new-comment email or notice.
 * - Notify off: the status changes and the comment is posted, but no follower
 *   gets an email or a notice.
 * - No flag: today's behaviour (one status email and notice, no comment).
 * - "Notify N followers" counts exactly the emails the status change sends.
 *
 * Real database (rolled back per test) and the real domain call. Every event
 * the call dispatches is captured where it would enter the outbox, and is
 * resolved through the notification resolver the relay uses (the payload as
 * stored, the actor known by principal id only), then sent through the email
 * hook. The email package records what it was asked to send (the template's
 * comment block is pinned in packages/email).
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

// The portal config is the one setting the comment path reads; the default.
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

// The author-name lookup for a status comment, broken on demand.
const authorLookup = vi.hoisted(() => ({ fail: false }))
vi.mock('@/lib/server/domains/principals/principal-display', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/server/domains/principals/principal-display')>()
  return {
    ...actual,
    loadApiKeyFeedbackAuthors: async (
      ...args: Parameters<typeof actual.loadApiKeyFeedbackAuthors>
    ) => {
      if (authorLookup.fail) throw new Error('lookup failed')
      return actual.loadApiKeyFeedbackAuthors(...args)
    },
  }
})

// Where a dispatched event would enter the outbox: kept here instead.
const dispatched = vi.hoisted(() => [] as Array<Record<string, unknown>>)
vi.mock('@/lib/server/events/process', () => ({
  processEvent: async (event: Record<string, unknown>) => {
    dispatched.push(JSON.parse(JSON.stringify(event)))
  },
}))

interface SentStatus {
  to: string
  newStatus: string
  comment?: { authorName: string; text: string }
}
const sent = vi.hoisted(() => ({
  status: [] as SentStatus[],
  comment: [] as Array<{ to: string }>,
}))
vi.mock('@quackback/email', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@quackback/email')>()
  return {
    ...actual,
    sendStatusChangeEmail: async (opts: Parameters<typeof actual.sendStatusChangeEmail>[0]) => {
      sent.status.push({ to: opts.to, newStatus: opts.newStatus, comment: opts.comment })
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
  notificationPreferences,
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
import {
  followerCountForStatusEmail,
  statusEmailFollowerSummary,
} from '@/lib/server/events/targets'
import type { DomainEvent } from '@/lib/server/events/envelope'
import type { HookTarget } from '@/lib/server/events/hook-types'
import type { Actor } from '@/lib/server/policy/types'
import { changeStatus } from '../post.status'

const fixture = await createDbTestFixture()

const suffix = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

async function seedPerson(
  role: 'admin' | 'user',
  name: string
): Promise<{ id: PrincipalId; userId: UserId; email: string; name: string }> {
  const userId = createId('user') as UserId
  const id = createId('principal') as PrincipalId
  const email = `${name.toLowerCase()}-${suffix()}@example.com`
  await testDb.insert(user).values({ id: userId, name, email })
  await testDb
    .insert(principal)
    .values({ id, userId, role, type: 'user', displayName: name, createdAt: new Date() })
  return { id, userId, email, name }
}

/** A post Ann wrote and Vic voted on; Tess (a teammate) changes its status. */
async function seed() {
  const ann = await seedPerson('user', 'Ann')
  const vic = await seedPerson('user', 'Vic')
  const tess = await seedPerson('admin', 'Tess')
  const boardId = createId('board') as BoardId
  await testDb
    .insert(boards)
    .values({ id: boardId, slug: `ideas-${suffix()}`, name: 'Ideas', access: DEFAULT_BOARD_ACCESS })
  const open = createId('post_status') as PostStatusId
  const planned = createId('post_status') as PostStatusId
  await testDb.insert(postStatuses).values([
    { id: open, name: 'Open', slug: `open-${open}` },
    { id: planned, name: 'Planned', slug: `planned-${planned}` },
  ])
  const postId = createId('post') as PostId
  await testDb.insert(posts).values({
    id: postId,
    boardId,
    title: 'Dark mode',
    content: 'Please',
    statusId: open,
    principalId: ann.id,
  })
  await testDb.insert(postSubscriptions).values([
    { postId, principalId: ann.id, reason: 'author' },
    { postId, principalId: vic.id, reason: 'vote' },
  ])
  const policyActor: Actor = {
    principalId: tess.id,
    role: 'admin',
    principalType: 'user',
    segmentIds: new Set(),
  }
  const commentBy = (content: string) => ({
    content,
    author: {
      principalId: tess.id,
      userId: tess.userId,
      name: tess.name,
      email: tess.email,
      role: 'admin' as const,
    },
    actor: policyActor,
  })
  return { ann, vic, tess, postId, open, planned, commentBy }
}

/** Resolve every dispatched event as the relay does and deliver its emails. */
async function deliverAll() {
  const notices: Array<{ type: string; principalIds: string[]; config: Record<string, unknown> }> =
    []
  let emailTargets = 0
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
      if (t.type === 'email') {
        emailTargets++
        await emailHook.run(legacy, t.target, t.config)
      } else if (t.type === 'notification') {
        notices.push({
          type: legacy.type,
          principalIds: (t.target as { principalIds: string[] }).principalIds,
          config: t.config as Record<string, unknown>,
        })
      }
    }
  }
  return { notices, emailTargets }
}

describe.skipIf(!fixture.available)('change status: comment and notify', () => {
  beforeEach(fixture.begin)
  beforeEach(() => {
    dispatched.length = 0
    authorLookup.fail = false
    sent.status.length = 0
    sent.comment.length = 0
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('notify on with a comment: one status email and one notice each, carrying the comment', async () => {
    const { ann, vic, postId, planned, commentBy } = await seed()

    const result = await changeStatus(
      postId,
      planned,
      { principalId: commentBy('').author.principalId },
      { notifySubscribers: true, comment: commentBy('Shipping in **March**.\nThanks all!') }
    )
    expect(result.statusId).toBe(planned)
    expect(result.newStatus).toBe('Planned')

    const { notices } = await deliverAll()

    // One status email per follower, with the comment as plain text, and no comment email.
    expect(sent.comment).toEqual([])
    expect(sent.status.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
    for (const s of sent.status) {
      expect(s.newStatus).toBe('Planned')
      expect(s.comment).toEqual({ authorName: 'Tess', text: 'Shipping in March.\nThanks all!' })
    }

    // One in-app notice, the status one, to both followers, carrying the comment.
    expect(notices).toHaveLength(1)
    expect(notices[0]!.type).toBe('post.status_changed')
    expect(notices[0]!.principalIds.sort()).toEqual([ann.id, vic.id].sort())
    expect(notices[0]!.config).toMatchObject({
      newStatus: 'Planned',
      commenterName: 'Tess',
      commentPreview: 'Shipping in March.\nThanks all!',
    })

    // The comment is the teammate's own, and shows the move it was posted with.
    const [comment] = await testDb
      .select()
      .from(postComments)
      .where(eq(postComments.postId, postId))
    expect(comment).toMatchObject({ principalId: commentBy('').author.principalId })
    expect(comment!.statusChangeToId).toBe(planned)
  })

  it('notify off: the status changes and the comment posts, but nobody is emailed or notified', async () => {
    const { postId, planned, commentBy } = await seed()

    await changeStatus(
      postId,
      planned,
      { principalId: commentBy('').author.principalId },
      { notifySubscribers: false, comment: commentBy('Quiet move') }
    )

    const { notices, emailTargets } = await deliverAll()
    expect(emailTargets).toBe(0)
    expect(notices).toEqual([])
    expect(sent.status).toEqual([])
    expect(sent.comment).toEqual([])

    const [post] = await testDb.select().from(posts).where(eq(posts.id, postId))
    expect(post!.statusId).toBe(planned)
    const comments = await testDb.select().from(postComments).where(eq(postComments.postId, postId))
    expect(comments.map((c) => c.content)).toEqual(['Quiet move'])
    // Webhooks and integrations still hear of both.
    expect(dispatched.map((e) => e.type).sort()).toEqual(['comment.created', 'post.status_changed'])
  })

  it('notify off without a comment: the status changes and nobody is told', async () => {
    const { postId, planned, tess } = await seed()

    await changeStatus(postId, planned, { principalId: tess.id }, { notifySubscribers: false })

    const { notices, emailTargets } = await deliverAll()
    expect(emailTargets).toBe(0)
    expect(notices).toEqual([])
    const [post] = await testDb.select().from(posts).where(eq(posts.id, postId))
    expect(post!.statusId).toBe(planned)
  })

  it('no flag: today’s single status email and notice, without a comment', async () => {
    const { ann, vic, postId, planned, tess } = await seed()

    await changeStatus(postId, planned, { principalId: tess.id })

    const { notices } = await deliverAll()
    expect(sent.status.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
    expect(sent.status.every((s) => s.comment === undefined)).toBe(true)
    expect(notices).toHaveLength(1)
    expect(notices[0]!.config).not.toHaveProperty('commentPreview')
    expect(dispatched[0]!.data).not.toHaveProperty('notifySubscribers')
  })

  it('a comment on an unchanged status posts as a plain comment and notifies as one', async () => {
    const { ann, vic, postId, open, commentBy } = await seed()

    await changeStatus(
      postId,
      open,
      { principalId: commentBy('').author.principalId },
      { comment: commentBy('Still looking at this') }
    )

    await deliverAll()
    expect(dispatched.map((e) => e.type)).toEqual(['comment.created'])
    expect(sent.status).toEqual([])
    expect(sent.comment.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
  })

  it('counts exactly the followers the status email reaches', async () => {
    const { postId, planned, tess } = await seed()
    // The teammate follows too (never told of their own change), and a third
    // follower paused all email.
    const muted = await seedPerson('user', 'Mo')
    await testDb.insert(postSubscriptions).values([
      { postId, principalId: tess.id, reason: 'manual' },
      { postId, principalId: muted.id, reason: 'vote' },
    ])
    await testDb.insert(notificationPreferences).values({ principalId: muted.id, emailMuted: true })
    // A blocked customer follows too: automated email never reaches them.
    const blocked = await seedPerson('user', 'Bo')
    await testDb
      .insert(postSubscriptions)
      .values({ postId, principalId: blocked.id, reason: 'vote' })
    await testDb
      .update(principal)
      .set({ blockedAt: new Date() })
      .where(eq(principal.id, blocked.id))

    const count = await followerCountForStatusEmail(postId, tess.id)

    await changeStatus(postId, planned, { principalId: tess.id })
    await deliverAll()
    expect(sent.status).toHaveLength(2)
    expect(count).toBe(sent.status.length)
  })

  it('sums the emails over many posts and counts each person once', async () => {
    const { ann, vic, tess, postId, planned } = await seed()
    // A second post Ann also follows, with one more follower: Ann gets two emails.
    const cal = await seedPerson('user', 'Cal')
    const [first] = await testDb.select().from(posts).where(eq(posts.id, postId))
    const second = createId('post') as PostId
    await testDb.insert(posts).values({
      id: second,
      boardId: first.boardId,
      title: 'Export',
      content: 'Please',
      statusId: first.statusId,
      principalId: ann.id,
    })
    await testDb.insert(postSubscriptions).values([
      { postId: second, principalId: ann.id, reason: 'author' },
      { postId: second, principalId: cal.id, reason: 'vote' },
    ])

    const summary = await statusEmailFollowerSummary([postId, second], tess.id)
    expect(summary).toEqual({ people: 3, emails: 4 })

    await changeStatus(postId, planned, { principalId: tess.id })
    await changeStatus(second, planned, { principalId: tess.id })
    await deliverAll()
    expect(sent.status.map((s) => s.to).sort()).toEqual(
      [ann.email, ann.email, vic.email, cal.email].sort()
    )
  })

  it('a follower who wants comments but not status emails still hears the comment, once', async () => {
    const { ann, vic, postId, planned, commentBy } = await seed()
    // Cal turned status emails and notices off, but keeps comments on.
    const cal = await seedPerson('user', 'Cal')
    await testDb.insert(postSubscriptions).values({ postId, principalId: cal.id, reason: 'vote' })
    await testDb.insert(notificationPreferences).values({
      principalId: cal.id,
      matrix: { post_status_changed: { email: false, inApp: false } },
    })

    await changeStatus(
      postId,
      planned,
      { principalId: commentBy('').author.principalId },
      { comment: commentBy('Planned for spring') }
    )
    const { notices } = await deliverAll()

    // Ann and Vic hear it once, from the status email and bell.
    expect(sent.status.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
    // Cal hears it once, as the comment.
    expect(sent.comment.map((s) => s.to)).toEqual([cal.email])
    const commentNotice = notices.find((n) => n.type === 'comment.created')
    expect(commentNotice?.principalIds).toEqual([cal.id])
  })

  it('a failing author lookup refuses the change before anything is written', async () => {
    const { postId, open, planned, commentBy } = await seed()
    authorLookup.fail = true

    await expect(
      changeStatus(
        postId,
        planned,
        { principalId: commentBy('').author.principalId },
        { comment: commentBy('Never posted') }
      )
    ).rejects.toThrow()

    const [post] = await testDb.select().from(posts).where(eq(posts.id, postId))
    expect(post!.statusId).toBe(open)
    expect(await testDb.select().from(postComments).where(eq(postComments.postId, postId))).toEqual(
      []
    )
    expect(dispatched).toEqual([])
  })
})
