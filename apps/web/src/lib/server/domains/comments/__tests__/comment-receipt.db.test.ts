/**
 * The duplicate-comment receipt, against a real server, through the public
 * entry point. A portal or widget comment sent again after a lost response
 * carries the same attempt ID; the second send must return the first comment
 * rather than write another. Rows are committed so overlapping sends race on
 * real connections, and this file removes everything it wrote.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createId, type BoardId, type PostId, type PrincipalId, type UserId } from '@quackback/ids'
import {
  cleanupWorkspaces,
  closeHarness,
  ensureKvSchema,
  withRealWorkspace,
  workspacePair,
} from '@/lib/server/kv/__tests__/harness'
import { boards, db, eq, postComments, posts, principal, user } from '@/lib/server/db'
import { resolveActorPermissions } from '@/lib/server/policy/permissions'
import type { Actor } from '@/lib/server/policy/types'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import { DEFAULT_PORTAL_CONFIG } from '@/lib/server/domains/settings/settings.types'

vi.mock('@tanstack/react-start', () => {
  const chain = { validator: () => chain, handler: () => chain }
  return { createServerOnlyFn: <T>(fn: T) => fn, createServerFn: () => chain }
})
vi.mock('@tanstack/react-start/server', () => ({
  getRequestHeaders: () => new Headers(),
}))
vi.mock('@/lib/server/functions/auth-helpers', () => ({
  requireAuth: vi.fn(),
  getOptionalAuth: vi.fn(),
  hasAuthCredentials: vi.fn(() => false),
  policyActorFromAuth: async (auth: { principal: { id: PrincipalId } }): Promise<Actor> => ({
    principalId: auth.principal.id,
    role: 'user',
    principalType: 'user',
    segmentIds: new Set(),
    permissions: new Set(resolveActorPermissions('user')),
  }),
}))
vi.mock('@/lib/server/domains/principals/blocking', () => ({
  assertNotBlocked: async () => {},
}))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getPortalConfig: async () => DEFAULT_PORTAL_CONFIG,
}))
// Side effects after the save are out of scope: they write to other tables.
vi.mock('@/lib/server/domains/subscriptions/subscription.service', () => ({
  subscribeToPost: async () => {},
}))
vi.mock('../comment.announce', async (original) => ({
  ...(await original<typeof import('../comment.announce')>()),
  dispatchCommentCreatedEvent: async () => {},
}))

import { runCreateComment } from '@/lib/server/functions/comments'

const [T] = workspacePair()
const users: UserId[] = []
const principals: PrincipalId[] = []
const boardIds: BoardId[] = []
const postIds: PostId[] = []
let postId: PostId

beforeAll(ensureKvSchema)

/** Test reads and writes go through the same real pool as the code under test. */
const inT = <R>(fn: () => Promise<R>) => withRealWorkspace(T, fn)

async function person() {
  const userId = createId('user')
  const principalId = createId('principal')
  users.push(userId)
  principals.push(principalId)
  await inT(async () => {
    await db
      .insert(user)
      .values({ id: userId, name: 'Visitor', email: `${principalId}@receipt.test` })
    await db
      .insert(principal)
      .values({ id: principalId, userId, type: 'user', role: 'user', createdAt: new Date() })
  })
  return {
    principal: { id: principalId, type: 'user' as const, role: 'user' as const },
    user: { id: userId, name: 'Visitor', email: `${principalId}@receipt.test` },
  }
}

type Auth = Awaited<ReturnType<typeof person>>

beforeEach(async () => {
  const boardId = createId('board')
  boardIds.push(boardId)
  await inT(() =>
    db.insert(boards).values({
      id: boardId,
      name: 'Feedback',
      slug: String(boardId),
      access: DEFAULT_BOARD_ACCESS,
    })
  )
  postId = createId('post')
  postIds.push(postId)
  // The post's author is a real principal, so the comment counter moves.
  const owner = await person()
  await inT(() =>
    db.insert(posts).values({
      id: postId,
      boardId,
      title: 'Dark mode',
      content: '',
      principalId: owner.principal.id,
    })
  )
})

afterAll(async () => {
  await inT(async () => {
    for (const id of postIds) await db.delete(postComments).where(eq(postComments.postId, id))
    for (const id of postIds) await db.delete(posts).where(eq(posts.id, id))
    for (const id of boardIds) await db.delete(boards).where(eq(boards.id, id))
    for (const id of principals) await db.delete(principal).where(eq(principal.id, id))
    for (const id of users) await db.delete(user).where(eq(user.id, id))
  })
  await cleanupWorkspaces(T)
  await closeHarness()
})

const send = (auth: Auth, data: { attemptId?: string; content: string }) =>
  inT(async () => {
    const result = await runCreateComment(auth as never, { postId, ...data })
    if (!('comment' in result)) throw new Error('comment was refused')
    return result.comment.id
  })

const draft = () => ({ attemptId: randomUUID(), content: 'Please add this' })

async function commentsOnPost() {
  return inT(() =>
    db.select({ id: postComments.id }).from(postComments).where(eq(postComments.postId, postId))
  )
}

async function commentCount() {
  const [row] = await inT(() =>
    db.select({ count: posts.commentCount }).from(posts).where(eq(posts.id, postId))
  )
  return row.count
}

it('returns the original comment when a saved draft is sent again', async () => {
  const [who, input] = [await person(), draft()]
  const first = await send(who, input)
  expect(await send(who, { ...input })).toBe(first)
  expect(await commentsOnPost()).toEqual([{ id: first }])
  expect(await commentCount()).toBe(1)
})

it('writes one comment from identical sends that overlap', async () => {
  const [who, input] = [await person(), draft()]
  const ids = await Promise.all([send(who, input), send(who, input), send(who, input)])
  const rows = await commentsOnPost()
  expect(rows).toHaveLength(1)
  expect(ids).toEqual([rows[0].id, rows[0].id, rows[0].id])
  expect(await commentCount()).toBe(1)
})

it('writes a new comment when the draft is edited or the attempt is new', async () => {
  const [who, input] = [await person(), draft()]
  const ids = [
    await send(who, input),
    await send(who, { ...input, content: 'Please add this soon' }),
    await send(who, { ...input, attemptId: randomUUID() }),
  ]
  expect(new Set(ids).size).toBe(3)
  expect(await commentsOnPost()).toHaveLength(3)
})

it('does not hand back a saved comment that has since been deleted', async () => {
  const [who, input] = [await person(), draft()]
  const first = await send(who, input)
  await inT(() =>
    db.update(postComments).set({ deletedAt: new Date() }).where(eq(postComments.id, first))
  )
  await expect(send(who, input)).rejects.toMatchObject({ code: 'COMMENT_NOT_FOUND' })
  expect(await commentsOnPost()).toEqual([{ id: first }])
})

it('writes a new comment for another person sending the same attempt', async () => {
  const input = draft()
  const mine = await send(await person(), input)
  const theirs = await send(await person(), input)
  expect(theirs).not.toBe(mine)
  expect(await commentsOnPost()).toHaveLength(2)
})
