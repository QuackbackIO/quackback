/**
 * A held status notice: a quick status change (roadmap drag, portal team
 * action) is saved at once, but its followers are told 30 seconds later, so
 * the teammate can add a comment, choose quiet, or undo first.
 *
 * - The change itself reaches webhooks and integrations at once; its event
 *   tells no follower.
 * - After the hold the job runner sends one status email per follower and one
 *   in-app notice.
 * - "Don't notify" cancels the held notice; nothing is sent.
 * - "Add comment" sends one combined email with the comment instead.
 * - Several moves inside the window send one email, for the final move.
 * - Undo inside the window sends nothing.
 * - A comment-form status change sends one email, carrying the comment.
 *
 * Real database (rolled back per test). Events the domain dispatches are
 * captured where they would enter the outbox and resolved as the relay does;
 * the held notice is the real delayed job row, run through the real job
 * handler, and the email and bell jobs it queues are run through it too.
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

vi.mock('@tanstack/react-start', async (original) => ({
  ...(await original<typeof import('@tanstack/react-start')>()),
  createServerOnlyFn: <T>(fn: T) => fn,
}))
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeaders: () => new Headers() }))

// Where a dispatched event would enter the outbox: kept here instead. The
// rest of the module (the delayed-job and hook-job enqueues) is real.
const dispatched = vi.hoisted(() => [] as Array<Record<string, unknown>>)
vi.mock('@/lib/server/events/process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/events/process')>()),
  processEvent: async (event: Record<string, unknown>) => {
    dispatched.push(JSON.parse(JSON.stringify(event)))
  },
}))

// A held notice's follower send, broken on demand (a comment must still save).
const announce = vi.hoisted(() => ({ fail: false }))
vi.mock('@/lib/server/domains/posts/post.status-hold', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/server/domains/posts/post.status-hold')>()
  return {
    ...actual,
    announceStatusChangeToFollowers: async (
      ...args: Parameters<typeof actual.announceStatusChangeToFollowers>
    ) => {
      if (announce.fail) throw new Error('notice send failed')
      return actual.announceStatusChangeToFollowers(...args)
    },
  }
})

interface SentStatus {
  to: string
  previousStatus: string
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
      sent.status.push({
        to: opts.to,
        previousStatus: opts.previousStatus,
        newStatus: opts.newStatus,
        comment: opts.comment,
      })
      return { sent: true }
    },
    sendNewCommentEmail: async (opts: { to: string }) => {
      sent.comment.push({ to: opts.to })
      return { sent: true }
    },
  }
})

import { sql } from 'drizzle-orm'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  boards,
  eq,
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
import { runHookJob } from '@/lib/server/events/hook-job'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import type { DomainEvent } from '@/lib/server/events/envelope'
import type { HookTarget } from '@/lib/server/events/hook-types'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import type { Actor } from '@/lib/server/policy/types'
import type { AuthContext } from '@/lib/server/functions/auth-helpers'
import { STATUS_NOTICE_HOLD_MS } from '@/lib/shared/status-change-limit'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { changeStatus } from '../post.status'
import { changeStatuses } from '../post.status-bulk'
import { updatePost } from '../post.service'
import { normaliseStatusRules } from '@/lib/server/integrations/status-mapping'
import { applySyncedPostStatus } from '../post-status-sync'
import { createComment } from '@/lib/server/domains/comments/comment.service'
import { events, postComments } from '@/lib/server/db'
import { cancelHeldStatusNotice, pauseHeldStatusNotice } from '../post.status-hold'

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

/** A post Ann wrote and Vic voted on; Tess (a teammate) moves it. */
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
  const building = createId('post_status') as PostStatusId
  await testDb.insert(postStatuses).values([
    { id: open, name: 'Open', slug: `open-${open}` },
    { id: planned, name: 'Planned', slug: `planned-${planned}` },
    { id: building, name: 'In Progress', slug: `building-${building}` },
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
  const by = { principalId: tess.id, userId: tess.userId, email: tess.email }
  return { ann, vic, tess, by, boardId, postId, open, planned, building, commentBy }
}

/** Resolve every event dispatched so far as the relay does and deliver its emails. */
async function deliverDispatched() {
  const notices: Array<{ type: string; principalIds: string[]; config: Record<string, unknown> }> =
    []
  for (const event of dispatched.splice(0)) {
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
      else if (t.type === 'notification')
        notices.push({
          type: legacy.type,
          principalIds: (t.target as { principalIds: string[] }).principalIds,
          config: t.config as Record<string, unknown>,
        })
    }
  }
  return notices
}

interface JobRow {
  id: string
  job_id: string
  dedupe_key: string | null
  payload: Record<string, unknown>
  run_at: Date | string
}

function claimed(row: JobRow): ClaimedJob {
  return {
    id: String(row.id),
    jobId: row.job_id,
    queue: 'events',
    dedupeKey: row.dedupe_key,
    payload: row.payload,
    workspaceKey: null,
    attempts: 1,
    maxAttempts: 1,
    leaseToken: crypto.randomUUID(),
    lockedUntil: new Date(Date.now() + 60_000),
    runAt: new Date(row.run_at),
  }
}

async function pendingHolds(postId: PostId): Promise<JobRow[]> {
  return getExecuteRows<JobRow>(
    await testDb.execute(sql`
      SELECT id, job_id, dedupe_key, payload, run_at FROM job_queue
      WHERE queue = 'events' AND status = 'pending'
        AND starts_with(coalesce(dedupe_key, ''), ${`post-status-notice--${postId}--`})
    `)
  )
}

/**
 * Let the hold run out: run every held notice for the post through the job
 * handler, then the email and bell jobs it queued. Returns the bells.
 */
async function runOutHold(postId: PostId) {
  for (const row of await pendingHolds(postId)) {
    await testDb.execute(sql`DELETE FROM job_queue WHERE id = ${row.id}`)
    await runHookJob(claimed(row))
  }
  const hookRows = getExecuteRows<JobRow>(
    await testDb.execute(sql`
      SELECT id, job_id, dedupe_key, payload, run_at FROM job_queue
      WHERE queue = 'events' AND status = 'pending'
        AND payload ->> 'hookType' IN ('email', 'notification')
        AND payload::text LIKE ${`%${postId}%`}
    `)
  )
  const bells: Array<{ principalIds: string[]; config: Record<string, unknown> }> = []
  for (const row of hookRows) {
    await testDb.execute(sql`DELETE FROM job_queue WHERE id = ${row.id}`)
    if (row.payload.hookType === 'notification') {
      bells.push({
        principalIds: (row.payload.target as { principalIds: string[] }).principalIds,
        config: row.payload.config as Record<string, unknown>,
      })
    } else {
      await runHookJob(claimed(row))
    }
  }
  return bells
}

beforeEach(async () => {
  if (!fixture.available) return
  announce.fail = false
  await fixture.begin()
  dispatched.length = 0
  sent.status.length = 0
  sent.comment.length = 0
})
afterEach(async () => {
  if (fixture.available) await fixture.rollback()
})
afterAll(async () => {
  if (fixture.available) await fixture.close()
})

describe.skipIf(!fixture.available)('a held status notice', () => {
  it('saves the move at once, tells webhooks at once, and tells followers once after 30 seconds', async () => {
    const { ann, vic, by, postId, planned } = await seed()
    const before = Date.now()

    const result = await changeStatus(postId, planned, by, { holdNotice: true })
    expect(result.statusId).toBe(planned)
    expect(result.heldNotice).toMatchObject({ followers: 2 })
    expect(typeof result.heldNotice?.token).toBe('string')

    // The status event goes out now (webhooks, integrations) and tells no follower.
    expect(dispatched.map((e) => e.type)).toEqual(['post.status_changed'])
    expect(dispatched[0]!.data).toMatchObject({ followersToldSeparately: true })
    expect(dispatched[0]!.data).not.toHaveProperty('notifySubscribers')
    expect(await deliverDispatched()).toEqual([])
    expect(sent.status).toEqual([])

    // The notice is one delayed job, due when the hold runs out.
    const holds = await pendingHolds(postId)
    expect(holds).toHaveLength(1)
    const due = new Date(holds[0]!.run_at).getTime()
    expect(due).toBeGreaterThanOrEqual(before + STATUS_NOTICE_HOLD_MS - 1000)
    expect(due).toBeLessThanOrEqual(Date.now() + STATUS_NOTICE_HOLD_MS + 1000)
    expect(holds[0]!.dedupe_key).toContain(result.heldNotice!.token)

    const bells = await runOutHold(postId)
    expect(sent.status.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
    for (const s of sent.status) {
      expect(s).toMatchObject({ previousStatus: 'Open', newStatus: 'Planned' })
      expect(s.comment).toBeUndefined()
    }
    expect(bells).toHaveLength(1)
    expect(bells[0]!.principalIds.sort()).toEqual([ann.id, vic.id].sort())
    expect(sent.comment).toEqual([])
  })

  it("Don't notify cancels the held notice: nothing is sent", async () => {
    const { by, postId, planned } = await seed()
    const { heldNotice } = await changeStatus(postId, planned, by, { holdNotice: true })

    // Another token cancels nothing.
    expect(await cancelHeldStatusNotice(postId, 'not-the-token')).toBe(false)
    expect(await pendingHolds(postId)).toHaveLength(1)

    expect(await cancelHeldStatusNotice(postId, heldNotice!.token)).toBe(true)
    expect(await pendingHolds(postId)).toEqual([])
    expect(await runOutHold(postId)).toEqual([])
    expect(sent.status).toEqual([])

    // The status stays changed.
    const [post] = await testDb.select().from(posts).where(eq(posts.id, postId))
    expect(post!.statusId).toBe(planned)
  })

  it('Add comment replaces the held notice with one combined email carrying the comment', async () => {
    const { ann, vic, by, postId, planned, commentBy } = await seed()
    await changeStatus(postId, planned, by, { holdNotice: true })
    await deliverDispatched()

    // The dialog confirms the status the post already has, with a comment.
    await changeStatus(postId, planned, by, {
      notifySubscribers: true,
      comment: commentBy('Starting next sprint.'),
    })
    expect(await pendingHolds(postId)).toEqual([])
    const notices = await deliverDispatched()
    const bells = [...notices, ...(await runOutHold(postId))]

    expect(sent.comment).toEqual([])
    expect(sent.status.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
    for (const s of sent.status) {
      expect(s).toMatchObject({ previousStatus: 'Open', newStatus: 'Planned' })
      expect(s.comment).toEqual({ authorName: 'Tess', text: 'Starting next sprint.' })
    }
    // One bell, the status one, carrying the comment.
    expect(bells).toHaveLength(1)
    expect(bells[0]!.config).toMatchObject({
      newStatus: 'Planned',
      commentPreview: 'Starting next sprint.',
    })
  })

  it('Add comment with notify unticked cancels the held notice and tells nobody', async () => {
    const { by, postId, planned, commentBy } = await seed()
    await changeStatus(postId, planned, by, { holdNotice: true })
    await deliverDispatched()

    await changeStatus(postId, planned, by, {
      notifySubscribers: false,
      comment: commentBy('Quiet note'),
    })
    expect(await pendingHolds(postId)).toEqual([])
    expect(await deliverDispatched()).toEqual([])
    expect(await runOutHold(postId)).toEqual([])
    expect(sent.status).toEqual([])
    expect(sent.comment).toEqual([])
  })

  it('several moves inside the window send one email, for the final move', async () => {
    const { ann, vic, by, postId, planned, building } = await seed()
    await changeStatus(postId, planned, by, { holdNotice: true })
    await changeStatus(postId, building, by, { holdNotice: true })

    // Each move told webhooks; no follower yet.
    expect(dispatched).toHaveLength(2)
    expect(await deliverDispatched()).toEqual([])
    expect(await pendingHolds(postId)).toHaveLength(1)

    await runOutHold(postId)
    expect(sent.status.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
    for (const s of sent.status) {
      expect(s).toMatchObject({ previousStatus: 'Open', newStatus: 'In Progress' })
    }
  })

  it('moving back inside the window sends nothing', async () => {
    const { by, postId, open, planned } = await seed()
    await changeStatus(postId, planned, by, { holdNotice: true })
    const back = await changeStatus(postId, open, by, { holdNotice: true })
    expect(back.heldNotice).toBeNull()
    expect(await pendingHolds(postId)).toEqual([])
    await deliverDispatched()
    await runOutHold(postId)
    expect(sent.status).toEqual([])
  })

  it('Add comment stops the clock: a slow comment still goes out as one combined email', async () => {
    const { ann, vic, by, postId, planned, commentBy } = await seed()
    const { heldNotice } = await changeStatus(postId, planned, by, { holdNotice: true })
    await deliverDispatched()

    // The dialog opens: the hold no longer runs out at 30 seconds.
    expect(await pauseHeldStatusNotice(postId, heldNotice!.token, true)).toBe(true)
    const [paused] = await pendingHolds(postId)
    expect(new Date(paused!.run_at).getTime()).toBeGreaterThan(Date.now() + 5 * 60_000)
    // A paused hold is still taken over by the comment.
    await changeStatus(postId, planned, by, {
      notifySubscribers: true,
      comment: commentBy('Took a while to write.'),
    })
    await deliverDispatched()
    await runOutHold(postId)

    expect(sent.comment).toEqual([])
    expect(sent.status.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
    for (const s of sent.status) {
      expect(s.comment).toEqual({ authorName: 'Tess', text: 'Took a while to write.' })
    }
  })

  it('closing Add comment without confirming tells followers once, now', async () => {
    const { ann, vic, by, postId, planned } = await seed()
    const { heldNotice } = await changeStatus(postId, planned, by, { holdNotice: true })
    await pauseHeldStatusNotice(postId, heldNotice!.token, true)

    expect(await pauseHeldStatusNotice(postId, heldNotice!.token, false)).toBe(true)
    const [resumed] = await pendingHolds(postId)
    expect(new Date(resumed!.run_at).getTime()).toBeLessThanOrEqual(Date.now() + 1000)
    expect(resumed!.dedupe_key).toContain(heldNotice!.token)

    await runOutHold(postId)
    expect(sent.status.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
    // A notice that has gone out cannot be paused.
    expect(await pauseHeldStatusNotice(postId, heldNotice!.token, true)).toBe(false)
  })

  it('undo of the second of two moves tells followers of the first, once', async () => {
    const { ann, vic, by, postId, planned, building } = await seed()
    await changeStatus(postId, planned, by, { holdNotice: true })
    await changeStatus(postId, building, by, { holdNotice: true })
    // Undo is a held move back to where the second move started.
    await changeStatus(postId, planned, by, { holdNotice: true })
    await deliverDispatched()

    await runOutHold(postId)
    expect(sent.status.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
    for (const s of sent.status) {
      expect(s).toMatchObject({ previousStatus: 'Open', newStatus: 'Planned' })
    }
  })

  it('an undo of a move still waiting goes back and sends nothing', async () => {
    const { by, postId, open, planned } = await seed()
    const { heldNotice } = await changeStatus(postId, planned, by, { holdNotice: true })

    await changeStatus(postId, open, by, {
      holdNotice: true,
      undo: { expectedStatusId: planned, token: heldNotice!.token },
    })

    expect(await pendingHolds(postId)).toEqual([])
    await deliverDispatched()
    await runOutHold(postId)
    expect(sent.status).toEqual([])
  })

  it('an undo is refused once the post has moved on, and changes nothing', async () => {
    const { by, postId, open, planned, building } = await seed()
    const { heldNotice } = await changeStatus(postId, planned, by, { holdNotice: true })
    await changeStatus(postId, building, by, { holdNotice: true })

    await expect(
      changeStatus(postId, open, by, {
        holdNotice: true,
        undo: { expectedStatusId: planned, token: heldNotice!.token },
      })
    ).rejects.toMatchObject({ code: 'STATUS_MOVED_ON' })

    const [post] = await testDb.select().from(posts).where(eq(posts.id, postId))
    expect(post!.statusId).toBe(building)
    // The later move's notice still waits.
    expect(await pendingHolds(postId)).toHaveLength(1)
  })

  it("an undo never drops someone else's hold, even when the status matches again", async () => {
    const { by, postId, open, planned, building } = await seed()
    const { heldNotice } = await changeStatus(postId, planned, by, { holdNotice: true })
    await changeStatus(postId, building, by, { holdNotice: true })
    await changeStatus(postId, planned, by, { holdNotice: true })
    const [later] = await pendingHolds(postId)

    await expect(
      changeStatus(postId, open, by, {
        holdNotice: true,
        undo: { expectedStatusId: planned, token: heldNotice!.token },
      })
    ).rejects.toMatchObject({ code: 'STATUS_MOVED_ON' })
    expect((await pendingHolds(postId)).map((h) => h.dedupe_key)).toEqual([later!.dedupe_key])
  })

  it('a comment that takes a hold over is still saved when sending the notice fails', async () => {
    const { by, postId, planned, commentBy } = await seed()
    await changeStatus(postId, planned, by, { holdNotice: true })
    announce.fail = true

    await expect(
      changeStatus(postId, planned, by, { notifySubscribers: true, comment: commentBy('Saved') })
    ).resolves.toMatchObject({ statusId: planned })
    const comments = await testDb.select().from(postComments).where(eq(postComments.postId, postId))
    expect(comments.map((c) => c.content)).toEqual(['Saved'])
  })

  it('undo inside the window restores the status quietly and sends nothing', async () => {
    const { by, postId, open, planned } = await seed()
    await changeStatus(postId, planned, by, { holdNotice: true })

    await changeStatus(postId, open, by, { notifySubscribers: false })

    expect(await pendingHolds(postId)).toEqual([])
    expect(await deliverDispatched()).toEqual([])
    expect(await runOutHold(postId)).toEqual([])
    expect(sent.status).toEqual([])
    const [post] = await testDb.select().from(posts).where(eq(posts.id, postId))
    expect(post!.statusId).toBe(open)
  })

  it('an immediate change inside the window tells followers once, from where they last heard', async () => {
    const { ann, vic, by, postId, planned, building } = await seed()
    await changeStatus(postId, planned, by, { holdNotice: true })

    await changeStatus(postId, building, by)

    // The hold is re-aimed at the final status and due now.
    const holds = await pendingHolds(postId)
    expect(holds).toHaveLength(1)
    expect(new Date(holds[0]!.run_at).getTime()).toBeLessThanOrEqual(Date.now() + 1000)
    await deliverDispatched()
    await runOutHold(postId)
    expect(sent.status.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
    for (const s of sent.status) {
      expect(s).toMatchObject({ previousStatus: 'Open', newStatus: 'In Progress' })
    }
  })

  it('a bulk change inside the window takes the hold over: followers are told once, from where they last heard', async () => {
    const { ann, vic, by, postId, planned, building, commentBy } = await seed()
    await changeStatus(postId, planned, by, { holdNotice: true })

    const result = await changeStatuses([postId], building, by, {
      policyActor: commentBy('').actor,
    })
    expect(result).toEqual({ succeeded: [postId], failed: [] })

    expect(await pendingHolds(postId)).toHaveLength(1)
    await deliverDispatched()
    await runOutHold(postId)
    expect(sent.status.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
    for (const s of sent.status) {
      expect(s).toMatchObject({ previousStatus: 'Open', newStatus: 'In Progress' })
    }
  })

  it('a bulk change with a comment inside the window sends one email carrying the comment', async () => {
    const { ann, vic, by, postId, planned, building, commentBy } = await seed()
    await changeStatus(postId, planned, by, { holdNotice: true })

    await changeStatuses([postId], building, by, {
      policyActor: commentBy('').actor,
      comment: commentBy('Building it now'),
    })

    await deliverDispatched()
    await runOutHold(postId)
    expect(sent.status.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
    expect(sent.status.every((s) => s.newStatus === 'In Progress')).toBe(true)
    expect(sent.status.every((s) => s.comment?.text === 'Building it now')).toBe(true)
    expect(sent.comment).toEqual([])
  })

  it('a hold that runs out after the post moved on sends nothing for the stale move', async () => {
    const { by, postId, planned, building } = await seed()
    await changeStatus(postId, planned, by, { holdNotice: true })
    const [stale] = await pendingHolds(postId)
    // The post moved by a path that leaves the hold row alone (a direct write).
    await testDb.update(posts).set({ statusId: building }).where(eq(posts.id, postId))
    await testDb.execute(sql`DELETE FROM job_queue WHERE id = ${stale!.id}`)
    await runHookJob(claimed(stale!))
    await runOutHold(postId)
    expect(sent.status).toEqual([])
  })

  it('a quiet tracker rule retires a pending notice without telling followers later', async () => {
    const { by, postId, planned, building } = await seed()
    await changeStatus(postId, planned, by, { holdNotice: true })
    await deliverDispatched()
    const rules = normaliseStatusRules({ statusMappings: { Building: building } })
    rules[0].notify = false
    await applySyncedPostStatus(testDb as never, postId, rules, by.principalId, {
      provider: 'linear',
      externalStatus: 'Building',
    })
    expect(await pendingHolds(postId)).toHaveLength(0)
    const [synced] = await testDb
      .select({ payload: events.payload })
      .from(events)
      .where(eq(events.entityId, postId))
    expect(synced.payload).toMatchObject({ newStatus: 'In Progress', notifySubscribers: false })
    await runOutHold(postId)
    expect(sent.status).toEqual([])
  })

  it('a tracker sync inside the window takes the hold over: one email, from where followers last heard', async () => {
    const { ann, vic, by, postId, planned, building } = await seed()
    await changeStatus(postId, planned, by, { holdNotice: true })
    await deliverDispatched()

    const legacy = normaliseStatusRules({ statusMappings: { Building: building } })
    await applySyncedPostStatus(testDb as never, postId, legacy, by.principalId, {
      provider: 'linear',
      externalStatus: 'Building',
    })

    // The tracker's own event reaches webhooks; it tells no follower.
    const [synced] = await testDb
      .select({ payload: events.payload })
      .from(events)
      .where(eq(events.entityId, postId))
    expect(synced?.payload).toMatchObject({
      newStatus: 'In Progress',
      followersToldSeparately: true,
    })

    await runOutHold(postId)
    expect(sent.status.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
    for (const s of sent.status) {
      expect(s).toMatchObject({ previousStatus: 'Open', newStatus: 'In Progress' })
    }
  })

  it('a REST change inside the window takes the hold over: one email for the final move', async () => {
    const { ann, vic, by, postId, planned, building } = await seed()
    await changeStatus(postId, planned, by, { holdNotice: true })

    await updatePost(postId, { statusId: building }, by)

    expect(await deliverDispatched()).toEqual([])
    await runOutHold(postId)
    expect(sent.status.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
    for (const s of sent.status) {
      expect(s).toMatchObject({ previousStatus: 'Open', newStatus: 'In Progress' })
    }
  })

  it('a REST change back to where followers last heard inside the window sends nothing', async () => {
    const { by, postId, open, planned } = await seed()
    await changeStatus(postId, planned, by, { holdNotice: true })

    await updatePost(postId, { statusId: open }, by)

    expect(await pendingHolds(postId)).toEqual([])
    expect(await deliverDispatched()).toEqual([])
    await runOutHold(postId)
    expect(sent.status).toEqual([])
  })

  it('a change without the hold still tells followers at once (default unchanged)', async () => {
    const { ann, vic, by, postId, planned } = await seed()
    const result = await changeStatus(postId, planned, by)
    expect(result.heldNotice ?? null).toBeNull()
    expect(await pendingHolds(postId)).toEqual([])
    await deliverDispatched()
    expect(sent.status.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
  })
})

describe.skipIf(!fixture.available)('the comment form status selector', () => {
  async function authFor(tess: { id: PrincipalId; userId: UserId; email: string; name: string }) {
    return {
      settings: { id: 'ws', slug: 'acme', name: 'Acme', logoKey: null },
      user: { id: tess.userId, name: tess.name, email: tess.email, image: null },
      principal: { id: tess.id, role: 'admin', type: 'user' },
      permissions: [
        PERMISSIONS.POST_SET_STATUS,
        PERMISSIONS.POST_VIEW_PRIVATE,
        PERMISSIONS.COMMENT_VIEW_PRIVATE,
      ],
      scope: 'portal',
    } as unknown as AuthContext
  }

  it('a teammate comment with a status change sends one email per follower, carrying the comment', async () => {
    const { ann, vic, tess, postId, planned } = await seed()
    const { runCreateComment } = await import('@/lib/server/functions/comments')

    await runCreateComment(await authFor(tess), {
      postId,
      content: 'Planned for April.',
      statusId: planned,
    })

    await deliverDispatched()
    expect(sent.comment).toEqual([])
    expect(sent.status.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
    for (const s of sent.status) {
      expect(s.comment).toEqual({ authorName: 'Tess', text: 'Planned for April.' })
    }
  })

  it('with notify unticked the status changes and the comment posts, and nobody is emailed', async () => {
    const { tess, postId, planned } = await seed()
    const { runCreateComment } = await import('@/lib/server/functions/comments')

    await runCreateComment(await authFor(tess), {
      postId,
      content: 'Quiet',
      statusId: planned,
      notifySubscribers: false,
    })

    expect(await deliverDispatched()).toEqual([])
    expect(sent.status).toEqual([])
    expect(sent.comment).toEqual([])
    const [post] = await testDb.select().from(posts).where(eq(posts.id, postId))
    expect(post!.statusId).toBe(planned)
  })

  it('a comment without a status change behaves as today: one comment email', async () => {
    const { ann, vic, tess, postId } = await seed()
    const { runCreateComment } = await import('@/lib/server/functions/comments')

    await runCreateComment(await authFor(tess), { postId, content: 'Looking into it' })

    await deliverDispatched()
    expect(sent.status).toEqual([])
    expect(sent.comment.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
  })

  it("a private comment's words never ride the status email to customers", async () => {
    const { ann, vic, tess, postId, planned } = await seed()
    const { runCreateComment } = await import('@/lib/server/functions/comments')

    await runCreateComment(await authFor(tess), {
      postId,
      content: 'Internal: blocked on legal',
      statusId: planned,
      isPrivate: true,
    })

    await deliverDispatched()
    expect(sent.status.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
    for (const s of sent.status) expect(s.comment).toBeUndefined()
    // Customers are not told of a private comment at all.
    expect(sent.comment).toEqual([])
  })

  it('any caller of createComment with a teammate status change sends one email, carrying the comment', async () => {
    const { ann, vic, postId, planned, commentBy } = await seed()
    const c = commentBy('Planned via the API.')

    await createComment({ postId, content: c.content, statusId: planned }, c.author, c.actor)

    await deliverDispatched()
    expect(sent.comment).toEqual([])
    expect(sent.status.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
    for (const s of sent.status) {
      expect(s.comment).toEqual({ authorName: 'Tess', text: 'Planned via the API.' })
    }
  })

  it('a private comment with a status change from any caller keeps its words out of follower emails', async () => {
    const { ann, vic, postId, planned, commentBy } = await seed()
    const c = commentBy('Internal only')

    await createComment(
      { postId, content: c.content, statusId: planned, isPrivate: true },
      c.author,
      c.actor
    )

    await deliverDispatched()
    expect(sent.comment).toEqual([])
    expect(sent.status.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
    for (const s of sent.status) expect(s.comment).toBeUndefined()
  })

  it("a customer's notify flag is ignored: their comment still notifies followers", async () => {
    const { ann, vic, postId, planned } = await seed()
    const cal = await seedPerson('user', 'Cal')
    const { runCreateComment } = await import('@/lib/server/functions/comments')

    await runCreateComment(
      {
        settings: { id: 'ws', slug: 'acme', name: 'Acme', logoKey: null },
        user: { id: cal.userId, name: cal.name, email: cal.email, image: null },
        principal: { id: cal.id, role: 'user', type: 'user' },
        permissions: [],
        scope: 'portal',
      } as unknown as AuthContext,
      { postId, content: 'Me too', statusId: planned, notifySubscribers: false }
    )

    await deliverDispatched()
    expect(sent.status).toEqual([])
    expect(sent.comment.map((s) => s.to).sort()).toEqual([ann.email, vic.email].sort())
  })
})
