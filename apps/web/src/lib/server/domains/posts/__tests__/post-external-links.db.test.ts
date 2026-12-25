import { beforeEach, afterEach, afterAll, describe, it, expect, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createId } from '@quackback/ids'
import { getPostExternalLinks } from '../post.cascade-delete'
import { queueHookSync } from '@/lib/server/integrations/sync/hooks'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  user,
  principal,
  boards,
  posts,
  integrations,
  postExternalLinks,
  eq,
} from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import { permissionsForLegacyRole } from '@/lib/server/policy/permissions'
import { encryptSecrets } from '@/lib/server/integrations/encryption'
import { runIntegrationSync } from '@/lib/server/integrations/sync/worker'
import { syncTestJob } from '@/lib/server/integrations/sync/__tests__/job'
import {
  linkPostToIssue,
  createIssueForPost,
  unlinkPostIssue,
} from '../post-external-links.service'
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/secret-key', () => ({
  activeSecretKey: () => 'integration-sync-review-key-32-characters-only',
}))
const fixture = await createDbTestFixture()
async function seed() {
  const [u] = await testDb
    .insert(user)
    .values({ name: 'Admin', email: randomUUID() + '@example.test' })
    .returning()
  const [p] = await testDb
    .insert(principal)
    .values({ userId: u.id, type: 'user', role: 'admin', createdAt: new Date() })
    .returning()
  const [board] = await testDb
    .insert(boards)
    .values({ name: 'Test', slug: randomUUID() })
    .returning()
  const [post] = await testDb
    .insert(posts)
    .values({ boardId: board.id, principalId: p.id, title: 'Feature', content: 'Feedback' })
    .returning()
  const [integration] = await testDb
    .insert(integrations)
    .values({
      integrationType: 'github',
      status: 'active',
      config: { channelId: 'qb/web' },
      secrets: encryptSecrets({ accessToken: 'test' }),
    })
    .returning()
  const actor: Actor = {
    principalId: p.id,
    role: 'admin',
    principalType: 'user',
    permissions: permissionsForLegacyRole('admin'),
    segmentIds: new Set(),
  }
  return { post, actor, board, integration }
}
const read = {
  number: 7,
  html_url: 'https://github.com/qb/web/issues/7',
  title: 'Fix',
  assignee: { login: 'Lee', avatar_url: 'https://example.com/image' },
  state: 'open',
}
describe.skipIf(!fixture.available)('post tracker links', () => {
  beforeEach(async () => {
    await fixture.begin()
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await fixture.rollback()
  })
  afterAll(fixture.close)
  it('shares links and permitted tracker destinations in one panel, retaining disconnected links', async () => {
    const { post, actor, integration } = await seed()
    const permissions = [...permissionsForLegacyRole('admin')]
    const viewer = [PERMISSIONS.POST_VIEW_PRIVATE]
    expect(await getPostExternalLinks(post.id, viewer)).toEqual({ links: [], trackers: [] })
    expect(await getPostExternalLinks(post.id, permissions)).toMatchObject({
      links: [],
      trackers: [{ integrationType: 'github', destination: 'qb/web' }],
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(read))
    const issue = await linkPostToIssue(post.id, 'github', '7', actor)
    expect(await getPostExternalLinks(post.id, viewer)).toMatchObject({
      links: [{ id: issue.id, integrationActive: true }],
      trackers: [],
    })
    await testDb
      .update(integrations)
      .set({ status: 'disconnected' })
      .where(eq(integrations.id, integration.id))
    expect(await getPostExternalLinks(post.id, permissions)).toMatchObject({
      links: [{ id: issue.id, integrationActive: false }],
      trackers: [],
    })
  })
  it('checks the reader and the reference before storing any link', async () => {
    const { post, actor } = await seed()
    const api = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({}, { status: 404 }))
    await expect(
      linkPostToIssue(post.id, 'github', '7', { ...actor, permissions: new Set() })
    ).rejects.toThrow()
    for (const missing of [
      PERMISSIONS.POST_VIEW_PRIVATE,
      PERMISSIONS.POST_SET_STATUS,
      PERMISSIONS.INTEGRATION_VIEW,
    ]) {
      const permissions = new Set(actor.permissions)
      permissions.delete(missing)
      await expect(
        createIssueForPost(post.id, 'github', 'Example', { ...actor, permissions })
      ).rejects.toThrow()
    }
    await expect(
      linkPostToIssue(post.id, 'github', '7', actor, 'changed-connection')
    ).rejects.toThrow()
    expect(api).not.toHaveBeenCalled()
    await expect(linkPostToIssue(post.id, 'github', '7', actor)).rejects.toThrow()
    expect(api).toHaveBeenCalledOnce()
    expect(await testDb.select().from(postExternalLinks)).toEqual([])
  })
  it('stores presentation fields, deduplicates links and limits unlink to the owner post', async () => {
    const { post, actor } = await seed()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(read))
    const first = await linkPostToIssue(post.id, 'github', '7', actor)
    const second = await linkPostToIssue(post.id, 'github', read.html_url, actor)
    expect(first.id).toBe(second.id)
    expect(await testDb.select().from(postExternalLinks)).toMatchObject([
      { remoteTitle: 'Fix', remoteState: 'Open', remoteAssigneeName: 'Lee', origin: 'reference' },
    ])
    await expect(
      unlinkPostIssue(post.id, first.id, { ...actor, permissions: new Set() })
    ).rejects.toThrow()
    const [other] = await testDb
      .insert(posts)
      .values({
        boardId: post.boardId,
        principalId: post.principalId,
        title: 'Other',
        content: 'Other',
      })
      .returning()
    await unlinkPostIssue(other.id, first.id, actor)
    expect(await testDb.select().from(postExternalLinks)).toHaveLength(1)
    await unlinkPostIssue(post.id, first.id, actor)
    expect(await testDb.select().from(postExternalLinks)).toEqual([])
  })
  it('rejects a permission revocation while inspecting a link', async () => {
    const { post, actor } = await seed()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      await testDb
        .update(principal)
        .set({ role: 'user' })
        .where(eq(principal.id, actor.principalId!))
      return Response.json(read)
    })
    await expect(linkPostToIssue(post.id, 'github', '7', actor)).rejects.toThrow()
    expect(await testDb.select().from(postExternalLinks)).toEqual([])
  })
  it('concurrent create requests share the operation and make one remote issue', async () => {
    const { post, actor, board, integration } = await seed()
    const api = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => Response.json(read, { status: 201 }))
    const create = () => createIssueForPost(post.id, 'github', 'Changed title', actor)
    const [a, b] = await Promise.all([create(), create()])
    expect(a.operationId).toBe(b.operationId)
    const automatic = await queueHookSync({
      hookType: 'github',
      config: { integrationId: integration.id },
      target: { channelId: 'qb/web' },
      event: {
        id: createId('event'),
        type: 'post.created',
        timestamp: new Date().toISOString(),
        actor: { type: 'service' },
        data: {
          post: {
            id: post.id,
            title: post.title,
            content: 'Feedback',
            boardId: board.id,
            boardSlug: board.slug,
            voteCount: 0,
          },
        },
      },
    })
    expect(automatic?.id).toBe(a.operationId)
    await runIntegrationSync(syncTestJob(a.operationId))
    await runIntegrationSync(syncTestJob(b.operationId))
    expect(api).toHaveBeenCalledOnce()
    expect(JSON.parse(String(api.mock.calls[0][1]?.body)).title).toBe('Changed title')
    expect(await testDb.select().from(postExternalLinks)).toMatchObject([
      { origin: 'push', externalId: '7', remoteTitle: 'Changed title' },
    ])
  })
  it('keeps unknown provider outcomes for review rather than issuing a second request', async () => {
    const { post, actor } = await seed()
    const api = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Timeout'))
    const first = await createIssueForPost(post.id, 'github', 'One', actor)
    await runIntegrationSync(syncTestJob(first.operationId))
    const second = await createIssueForPost(post.id, 'github', 'Two', actor)
    expect(second).toMatchObject({ operationId: first.operationId, state: 'uncertain' })
    expect(api).toHaveBeenCalledOnce()
  })
})
