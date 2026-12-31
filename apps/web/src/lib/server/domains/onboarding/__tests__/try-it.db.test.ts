/**
 * "Try it" in the launch plan, against the database: a test idea is posted
 * as the owner's test customer and found again rather than posted twice; the
 * try-out stamps keep their first time and come only from test data; the
 * status test email goes to the owner alone, naming their own service.
 */
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createId, type BoardId, type PostId, type PrincipalId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  boards,
  conversations,
  eq,
  getSetupState,
  posts,
  postStatuses,
  principal,
  settings,
  statusComponents,
  user,
  type BoardAccess,
} from '@/lib/server/db'

const sent = vi.hoisted(() => ({ emails: [] as Array<Record<string, unknown>>, configured: true }))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeaders: () => new Headers() }))
vi.mock('@/lib/server/domains/posts/post.service', async (original) => {
  const actual = await original<typeof import('@/lib/server/domains/posts/post.service')>()
  return {
    ...actual,
    createPost: (...args: Parameters<typeof actual.createPost>) =>
      actual.createPost(args[0], args[1], { ...args[2], skipDispatch: true }),
  }
})
vi.mock('@/lib/server/domains/posts/post.autotag', () => ({ autoTagPost: async () => [] }))
vi.mock('@/lib/server/domains/settings/settings.helpers', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/settings/settings.helpers')>()),
  findSettingsCached: async () => testDb.query.settings.findFirst(),
  invalidateSettingsCache: async () => {},
}))
vi.mock('@quackback/email', async (original) => ({
  ...(await original<typeof import('@quackback/email')>()),
  isEmailConfigured: () => sent.configured,
  sendStatusIncidentPublishedEmail: async (params: Record<string, unknown>) => {
    sent.emails.push(params)
    return { sent: true }
  },
}))
vi.mock('@/lib/server/domains/channel-accounts/sender-resolver', () => ({
  resolveSender: async () => null,
}))

import {
  markTried,
  markTriedForTestConversation,
  markTriedForTestPost,
  sendTestStatusEmail,
  startTestPost,
} from '../try-it'
import { getOrCreateTestCustomer } from '@/lib/server/test-customer'

const fixture = await createDbTestFixture()
let owner: PrincipalId
let ownerUser: UserId
let publicBoard: BoardId

const access = (view: 'anonymous' | 'team'): BoardAccess => ({
  view,
  submit: view,
  vote: view,
  comment: view,
  segments: { view: [], submit: [], vote: [], comment: [] },
  moderation: { anonPosts: 'inherit', signedPosts: 'inherit', comments: 'inherit' },
})

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  sent.emails = []
  sent.configured = true
  owner = createId('principal')
  ownerUser = createId('user')
  await testDb
    .insert(user)
    .values({ id: ownerUser, name: 'Sam', email: `${ownerUser}@acme.example` })
  await testDb
    .insert(principal)
    .values({ id: owner, userId: ownerUser, role: 'admin', type: 'user', createdAt: new Date() })
  publicBoard = createId('board')
  await testDb.insert(boards).values([
    {
      id: createId('board'),
      name: 'Acme team',
      slug: `team-${publicBoard}`,
      access: access('team'),
    },
    {
      id: publicBoard,
      name: 'Acme ideas',
      slug: `ideas-${publicBoard}`,
      access: access('anonymous'),
    },
  ])
  await testDb
    .insert(postStatuses)
    .values({ name: 'Open', slug: 'open', isDefault: true })
    .onConflictDoNothing()
  await testDb.delete(settings)
  await testDb.insert(settings).values({
    name: 'Acme',
    slug: `acme-${owner}`,
    createdAt: new Date(),
    setupState: JSON.stringify({
      version: 2,
      steps: { core: true, workspace: true, startingPoint: null },
      goals: ['product_feedback'],
    }),
  })
})
afterEach(fixture.rollback)
afterAll(fixture.close)

const ownerInput = () => ({ principalId: owner, userId: ownerUser, locale: 'en' as const })

async function tried() {
  const row = await testDb.query.settings.findFirst()
  return getSetupState(row!.setupState)?.activationMilestones?.tried ?? {}
}

it('keeps the first time each thing was tried', async () => {
  expect(await markTried('statusEmailSent', new Date('2026-12-01T10:00:00.000Z'))).toBe(true)
  expect(await markTried('statusEmailSent', new Date('2026-12-02T10:00:00.000Z'))).toBe(false)
  expect(await tried()).toEqual({ statusEmailSent: '2026-12-01T10:00:00.000Z' })
})

it('posts one test idea as the test customer on a public board, and finds it again', async () => {
  const first = await startTestPost(ownerInput())
  expect(first.created).toBe(true)
  const post = await testDb.query.posts.findFirst({ where: eq(posts.id, first.postId) })
  const customer = await getOrCreateTestCustomer(owner, 'en')
  expect(post).toMatchObject({ principalId: customer.id, boardId: publicBoard })
  expect(post?.title).toBe('Test idea: let me export my data')
  expect(Object.keys(await tried())).toEqual(['feedbackPosted'])

  const again = await startTestPost(ownerInput())
  expect(again).toEqual({ postId: first.postId, created: false })
  // A deleted test idea is replaced, not reopened.
  await testDb.update(posts).set({ deletedAt: new Date() }).where(eq(posts.id, first.postId))
  const replaced = await startTestPost(ownerInput())
  expect(replaced.created).toBe(true)
  expect(replaced.postId).not.toBe(first.postId)
})

it('stamps a status given to a test idea, and nothing for a real one', async () => {
  const customerPost = createId('post') as PostId
  const author = createId('principal') as PrincipalId
  const authorUser = createId('user') as UserId
  await testDb
    .insert(user)
    .values({ id: authorUser, name: 'Kai', email: `${authorUser}@example.com` })
  await testDb
    .insert(principal)
    .values({ id: author, userId: authorUser, role: 'user', type: 'user', createdAt: new Date() })
  await testDb.insert(posts).values({
    id: customerPost,
    boardId: publicBoard,
    principalId: author,
    title: 'Real',
    content: 'x',
  })
  await markTriedForTestPost(customerPost)
  expect(await tried()).toEqual({})

  const { postId } = await startTestPost(ownerInput())
  await markTriedForTestPost(postId)
  expect(await tried()).toHaveProperty('feedbackStatused')
})

it('stamps replies and answers on a test conversation only', async () => {
  const customer = await getOrCreateTestCustomer(owner, 'en')
  const [testThread] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: customer.id, channel: 'messenger', status: 'open' })
    .returning()
  const [realThread] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: owner, channel: 'messenger', status: 'open' })
    .returning()
  await markTriedForTestConversation(
    realThread!.visitorPrincipalId as PrincipalId,
    'supportReplied'
  )
  await markTriedForTestConversation(null, 'supportReplied')
  expect(await tried()).toEqual({})
  await markTriedForTestConversation(
    testThread!.visitorPrincipalId as PrincipalId,
    'supportReplied'
  )
  await markTriedForTestConversation(testThread!.visitorPrincipalId as PrincipalId, 'agentAnswered')
  expect(Object.keys(await tried()).sort()).toEqual(['agentAnswered', 'supportReplied'])
})

it('emails the owner alone what subscribers get, naming the first service', async () => {
  await testDb.insert(statusComponents).values([
    { name: 'Website', position: 2 },
    { name: 'Internal DB', position: 0, visibility: 'hidden' },
    { name: 'Payments API', publicName: 'Payments', position: 1 },
  ])
  await sendTestStatusEmail({ ...ownerInput(), email: `${ownerUser}@acme.example` })
  expect(sent.emails).toHaveLength(1)
  expect(sent.emails[0]).toMatchObject({
    to: `${ownerUser}@acme.example`,
    workspaceName: 'Acme',
    incidentTitle: 'Test: slower responses on Payments',
    affectedComponents: [{ name: 'Payments', status: 'Degraded performance' }],
  })
  expect(String(sent.emails[0]!.body)).toContain('This is a test')
  expect(await tried()).toHaveProperty('statusEmailSent')
})

it('says so when email cannot be sent, and stamps nothing', async () => {
  sent.configured = false
  await expect(
    sendTestStatusEmail({ ...ownerInput(), email: `${ownerUser}@acme.example` })
  ).rejects.toThrow('EMAIL_NOT_CONFIGURED')
  expect(await tried()).toEqual({})
})
