import { saveLabelSettings } from '../../label-settings'
import { getIntegration } from '../../index'
import { queueHookSync } from '../hooks'
import { boundedServiceActor } from '@/lib/server/policy/service-actor'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  boards,
  eq,
  integrations,
  integrationSyncOperations as operations,
  postExternalLinks,
  posts,
  postVotes,
  postStatuses,
  principal,
  settings,
} from '@/lib/server/db'
import { encryptSecrets } from '../../encryption'
import { applyLabelPost, prepareLabelPost } from '../label-post'
import {
  claimSyncOperation,
  finishSyncOperation,
  readSyncPayload,
  recoverExpiredSyncs,
} from '../ledger'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

// Exercise real encrypted credentials, the ledger and createPost. Only the
// read of the remote issue is substituted, at the provider boundary.
const inspect = vi.hoisted(() => vi.fn())
vi.mock('@/integrations/linear/server/issues', async (original) => {
  const actual = await original<typeof import('@/integrations/linear/server/issues')>()
  return { ...actual, linearIssues: { ...actual.linearIssues, inspect } }
})
vi.mock('@/integrations/jira/server/issues', async (original) => {
  const actual = await original<typeof import('@/integrations/jira/server/issues')>()
  return { ...actual, jiraIssues: { ...actual.jiraIssues, inspect } }
})

const fixture = await createDbTestFixture()
beforeEach(async () => {
  await fixture.begin()
  vi.stubEnv('SECRET_KEY', 'issue-import-test-secret-only-32-characters')
  vi.stubEnv('BASE_URL', 'https://example.test')
  inspect.mockReset()
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await fixture.rollback()
})
afterAll(fixture.close)

async function seed(provider: 'linear' | 'jira' = 'linear') {
  const [service] = await testDb
    .insert(principal)
    .values({ type: 'service', role: 'member', createdAt: new Date() })
    .returning()
  const [board] = await testDb
    .insert(boards)
    .values({ name: 'Ideas', slug: randomUUID() })
    .returning()
  await testDb
    .insert(settings)
    .values({ name: 'Label import', slug: randomUUID(), createdAt: new Date() })
    .onConflictDoNothing()
  await testDb
    .update(postStatuses)
    .set({ isDefault: false })
    .where(eq(postStatuses.isDefault, true))
  const [status] = await testDb
    .insert(postStatuses)
    .values({ name: 'Open', slug: randomUUID(), isDefault: true })
    .returning()
  const channelId = provider === 'linear' ? randomUUID() : 'PROJECT'
  const externalId = provider === 'linear' ? randomUUID() : 'PROJECT-42'
  const rule = { enabled: true, label: 'Quackback', boardId: board.id }
  const [row] = await testDb
    .insert(integrations)
    .values({
      integrationType: provider,
      status: 'active',
      principalId: service.id,
      connectedAt: new Date(),
      secrets: encryptSecrets({ accessToken: 'test-credentials' }),
      config: { channelId, labelToPost: rule },
    })
    .returning()
  const body = JSON.stringify(
    provider === 'linear'
      ? {
          type: 'Issue',
          action: 'create',
          data: { id: externalId, teamId: channelId, title: 'Untrusted' },
        }
      : {
          webhookEvent: 'jira:issue_updated',
          issue: { key: externalId.toLowerCase(), fields: { summary: 'Untrusted' } },
        }
  )
  const issue = {
    externalId,
    externalDisplayId: 'PROJECT-42',
    externalUrl: 'https://example.test/project/42',
    title: 'Add dark mode',
    content: '## Please support\n**dark mode** on [mobile](https://example.test/).',
    state: 'Open',
    labels: ['Design', '  QUACKback '],
  }
  inspect.mockResolvedValue(issue)
  const prepare = () => prepareLabelPost(row, body)
  const queue = async () => {
    const enqueue = await prepare()
    expect(enqueue).toBeDefined()
    return (await testDb.transaction(enqueue!))!
  }
  const links = () =>
    testDb.select().from(postExternalLinks).where(eq(postExternalLinks.integrationId, row.id))
  const created = () => testDb.select().from(posts).where(eq(posts.principalId, service.id))
  const history = () => testDb.select().from(operations).where(eq(operations.integrationId, row.id))
  return {
    row,
    issue,
    board,
    status,
    service,
    channelId,
    body,
    rule,
    prepare,
    queue,
    links,
    created,
    history,
  }
}

describe('posts from labelled tracker issues', () => {
  it.each(['linear', 'jira'] as const)(
    'imports a verified %s issue once with the service principal and a scoped reference',
    async (provider) => {
      const { row, issue, service, board, status, prepare, queue, links, created, history } =
        await seed(provider)
      const job = await queue()
      expect(await queue()).toEqual(job)
      expect(inspect).toHaveBeenCalledWith(
        expect.objectContaining({
          reference: issue.externalId,
          includeLabels: true,
          auth: expect.objectContaining({
            channelId: row.config.channelId,
            accessToken: 'test-credentials',
          }),
        })
      )
      const claim = (await claimSyncOperation(job.id))!
      expect(claim.operation).toMatchObject({
        operationKey: `label-post:${row.id}:${issue.externalId}`,
        kind: 'label-post',
        direction: 'inbound',
      })
      expect(claim.operation.payload).not.toContain(issue.title)
      const payload = readSyncPayload(claim.operation)
      expect(payload.executor).toBe('label-post')
      const outcome = await applyLabelPost(claim, row, payload.data)
      expect(outcome.state).toBe('succeeded')
      expect(await finishSyncOperation(claim, outcome)).toBe(true)
      expect(await claimSyncOperation(job.id)).toBeNull()
      expect(await prepare()).toBeUndefined()
      expect(await history()).toHaveLength(1)
      const saved = await created()
      expect(saved).toHaveLength(1)
      expect(saved[0]).toMatchObject({
        title: issue.title,
        content: 'Please support dark mode on mobile.',
        statusId: status.id,
        principalId: service.id,
        boardId: board.id,
      })
      const echo = await queueHookSync({
        hookType: provider,
        config: { integrationId: row.id },
        target: { channelId: row.config.channelId },
        event: {
          id: randomUUID(),
          type: 'post.created',
          timestamp: new Date().toISOString(),
          actor: { type: 'service', principalId: service.id },
          data: {
            post: {
              id: saved[0].id,
              title: saved[0].title,
              content: saved[0].content ?? '',
              boardId: board.id,
              boardSlug: board.slug,
              voteCount: 1,
            },
          },
        },
      })
      expect(echo).toBeNull()
      expect(await links()).toEqual([
        expect.objectContaining({
          postId: saved[0].id,
          externalId: issue.externalId,
          externalUrl: issue.externalUrl,
          externalDisplayId: issue.externalDisplayId,
          origin: 'reference',
          integrationType: provider,
          remoteTitle: issue.title,
          syncScope: `${claim.operation.installation}:${claim.operation.destinationKey}`,
        }),
      ])
    }
  )
  it('waits for an inspected matching label, ignoring forged fields, moved issues and later label removal', async () => {
    const { row, issue, history, links, created } = await seed('jira')
    const body = JSON.stringify({
      webhookEvent: 'jira:issue_created',
      issue: {
        key: issue.externalId,
        fields: { labels: ['Quackback'], summary: 'Not authoritative' },
      },
    })
    inspect.mockResolvedValueOnce({ ...issue, labels: ['Quackback feature'] })
    expect(await prepareLabelPost(row, body)).toBeUndefined()
    inspect.mockResolvedValueOnce({ ...issue, externalId: 'OTHER-101' })
    expect(await prepareLabelPost(row, body)).toBeUndefined()
    expect(await history()).toHaveLength(0)
    const prepare = await prepareLabelPost(row, body)
    const job = (await testDb.transaction(prepare!))!
    const claim = (await claimSyncOperation(job.id))!
    const state = await applyLabelPost(claim, row, readSyncPayload(claim.operation).data)
    expect(await finishSyncOperation(claim, state)).toBe(true)
    inspect.mockResolvedValue({ ...issue, labels: [] })
    const update = JSON.stringify({
      webhookEvent: 'jira:issue_updated',
      issue: { key: issue.externalId, fields: { labels: [] } },
    })
    expect(await prepareLabelPost(row, update)).toBeUndefined()
    expect(inspect).toHaveBeenCalledTimes(3)
    expect(await history()).toHaveLength(1)
    expect(await links()).toHaveLength(1)
    expect(await created()).toHaveLength(1)
  })

  it('ignores unsupported events, other teams, missing service principals and opt-outs before inspection', async () => {
    const { row, issue, body, rule, history } = await seed()
    const foreignTeam = { id: issue.externalId, teamId: randomUUID() }
    for (const invalid of [
      'not JSON',
      JSON.stringify({ type: 'Issue', action: 'update', data: foreignTeam }),
      JSON.stringify({ type: 'Issue', action: 'remove', data: { id: issue.externalId } }),
      JSON.stringify({ type: 'Issue', action: 'create', data: { id: 'no issue id' } }),
      JSON.stringify({ type: 'Comment', action: 'update', data: { id: issue.externalId } }),
    ])
      expect(await prepareLabelPost(row, invalid)).toBeUndefined()
    expect(await prepareLabelPost({ ...row, integrationType: 'github' }, body)).toBeUndefined()
    expect(await prepareLabelPost({ ...row, principalId: null }, body)).toBeUndefined()
    for (const labelToPost of [
      undefined,
      { ...rule, enabled: false },
      { ...rule, label: '  ' },
      { ...rule, boardId: 'bad' },
    ]) {
      expect(
        await prepareLabelPost({ ...row, config: { ...row.config, labelToPost } }, body)
      ).toBeUndefined()
    }
    expect(inspect).not.toHaveBeenCalled()
    expect(await history()).toHaveLength(0)
  })

  it('ignores a webhook prepared from a different installation or channel', async () => {
    const { row, prepare, history } = await seed()
    await testDb
      .update(integrations)
      .set({ config: { ...row.config, channelId: randomUUID() } })
      .where(eq(integrations.id, row.id))
    expect(await prepare()).toBeUndefined()
    await testDb
      .update(integrations)
      .set({ config: row.config, connectedAt: new Date(1) })
      .where(eq(integrations.id, row.id))
    expect(await prepare()).toBeUndefined()
    expect(inspect).not.toHaveBeenCalled()
    expect(await history()).toHaveLength(0)
  })

  it('rolls the post and vote back when the rule is switched off after the worker read it', async () => {
    const { row, rule, queue, links, created, service } = await seed()
    const claim = (await claimSyncOperation((await queue()).id))!
    await testDb
      .update(integrations)
      .set({ config: { ...row.config, labelToPost: { ...rule, enabled: false } } })
      .where(eq(integrations.id, row.id))
    // Pass the stale connection. Only the locked afterInsert recheck sees the opt-out.
    const outcome = await applyLabelPost(claim, row, readSyncPayload(claim.operation).data)
    expect(outcome.state).toBe('cancelled')
    expect(
      await testDb.select().from(postVotes).where(eq(postVotes.principalId, service.id))
    ).toHaveLength(0)
    expect(await created()).toHaveLength(0)
    expect(await links()).toHaveLength(0)
  })

  it('records a missing board in Sync history without creating a post or a link', async () => {
    const { row, board, queue, history, links, created } = await seed()
    const claim = (await claimSyncOperation((await queue()).id))!
    await testDb.update(boards).set({ deletedAt: new Date() }).where(eq(boards.id, board.id))
    const outcome = await applyLabelPost(claim, row, readSyncPayload(claim.operation).data)
    expect(await finishSyncOperation(claim, outcome)).toBe(true)
    expect(await history()).toEqual([
      expect.objectContaining({ state: 'failed', errorCode: 'source_unavailable' }),
    ])
    expect(await created()).toHaveLength(0)
    expect(await links()).toHaveLength(0)
  })

  it('retries inspection without consuming the issue, and replays a lost completion without duplicating the post', async () => {
    const { row, channelId, issue, history, links, created } = await seed()
    const update = JSON.stringify({
      type: 'Issue',
      action: 'update',
      data: { id: issue.externalId, teamId: channelId },
    })
    inspect.mockRejectedValueOnce(new Error('Read timed out'))
    await expect(prepareLabelPost(row, update)).rejects.toThrow('Read timed out')
    expect(await history()).toHaveLength(0)
    const prepare = await prepareLabelPost(row, update)
    const job = (await testDb.transaction(prepare!))!
    const first = (await claimSyncOperation(job.id))!
    expect((await applyLabelPost(first, row, readSyncPayload(first.operation).data)).state).toBe(
      'succeeded'
    )
    // Simulate a worker crash after createPost committed but before ledger acknowledgement.
    await testDb
      .update(operations)
      .set({ leaseExpiresAt: new Date(1) })
      .where(eq(operations.id, job.id))
    await recoverExpiredSyncs()
    const retry = (await claimSyncOperation(job.id))!
    expect(retry.operation.attempts).toBe(2)
    const outcome = await applyLabelPost(retry, row, readSyncPayload(retry.operation).data)
    expect(await finishSyncOperation(retry, outcome)).toBe(true)
    expect((await history())[0].state).toBe('succeeded')
    expect(await created()).toHaveLength(1)
    expect(await links()).toHaveLength(1)
  })
})

describe('label import settings', () => {
  it.each(['linear', 'jira'] as const)(
    'enables %s without status sync, edits without another webhook and unregisters on disable',
    async (integrationType) => {
      const { row, board } = await seed(integrationType)
      const actor = boundedServiceActor(new Set([PERMISSIONS.POST_CREATE]))
      const provider = getIntegration(integrationType)?.webhookRegistration
      if (!provider || provider === 'manual') throw new Error('No registration')
      const register = vi
        .spyOn(provider, 'register')
        .mockResolvedValue({ externalWebhookId: '591' })
      const remove = vi.spyOn(provider, 'unregister').mockResolvedValue(undefined)
      const load = async () =>
        (await testDb.query.integrations.findFirst({ where: eq(integrations.id, row.id) }))!.config
      const config = { channelId: row.config.channelId, statusSyncEnabled: false, other: true }
      await testDb.update(integrations).set({ config }).where(eq(integrations.id, row.id))
      const input = {
        integrationId: row.id,
        integrationType,
        enabled: true as const,
        label: 'Feedback',
        boardId: board.id,
      }
      await saveLabelSettings(input, actor)
      expect(await load()).toMatchObject({
        ...config,
        externalWebhookId: '591',
        labelToPost: { enabled: true, label: 'Feedback', boardId: board.id },
      })
      await saveLabelSettings({ ...input, label: 'Requests' }, actor)
      expect(register).toHaveBeenCalledTimes(1)
      expect((await load()).labelToPost).toMatchObject({ label: 'Requests' })
      await saveLabelSettings({ ...input, enabled: false }, actor)
      expect(remove).toHaveBeenCalledOnce()
      expect(await load()).toEqual({ ...config, labelToPost: { enabled: false } })
    }
  )
  it('retains status sync when removing label imports and refuses a deleted board before registration', async () => {
    const { row, board } = await seed('linear')
    const actor = boundedServiceActor(new Set([PERMISSIONS.POST_CREATE]))
    const provider = getIntegration('linear')?.webhookRegistration
    if (!provider || provider === 'manual') throw new Error('No registration')
    const register = vi
      .spyOn(provider, 'register')
      .mockRejectedValue(new Error('Unexpected registration'))
    const remove = vi.spyOn(provider, 'unregister').mockResolvedValue(undefined)
    const config = {
      ...row.config,
      statusSyncEnabled: true,
      externalWebhookId: '12',
      webhookSecret: 'kept',
    }
    await testDb.update(integrations).set({ config }).where(eq(integrations.id, row.id))
    const input = { integrationId: row.id, integrationType: 'linear' as const }
    await saveLabelSettings({ ...input, enabled: false }, actor)
    const current = await testDb.query.integrations.findFirst({
      where: eq(integrations.id, row.id),
    })
    expect(current?.config).toEqual({ ...config, labelToPost: { enabled: false } })
    await testDb.update(boards).set({ deletedAt: new Date() }).where(eq(boards.id, board.id))
    await expect(
      saveLabelSettings({ ...input, enabled: true, label: 'Requests', boardId: board.id }, actor)
    ).rejects.toThrow('Select an available board')
    expect(register).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })
})
