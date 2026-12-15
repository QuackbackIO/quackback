import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  boards,
  eq,
  events,
  integrations,
  integrationSyncOperations as operations,
  postActivity,
  postExternalLinks,
  posts,
  postStatuses,
  principal,
} from '@/lib/server/db'
import { remoteStatusPushResolver } from '@/lib/server/events/resolvers/remote-status-push.resolver'
import { getSubscriberTargets } from '@/lib/server/events/targets'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { Actor } from '@/lib/server/policy/types'
import { saveStatusRules } from '../../status-rules.service'
import type { StatusRule } from '../../status-mapping'
import { encryptSecrets } from '../../encryption'
import { queueInboundStatus } from '../inbound'
import { queueHookSync } from '../hooks'
import { runIntegrationSync } from '../worker'
import { syncTestJob } from './job'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/secret-key', () => ({
  activeSecretKey: () => 'integration-sync-test-key-32-characters-only',
}))

const fixture = await createDbTestFixture()
beforeEach(fixture.begin)
afterEach(fixture.rollback)
afterAll(fixture.close)

async function seed() {
  const [service] = await testDb
    .insert(principal)
    .values({ type: 'service', role: 'user', createdAt: new Date() })
    .returning()
  const [board, other] = await testDb
    .insert(boards)
    .values(['A', 'B'].map((name) => ({ name, slug: randomUUID() })))
    .returning()
  const [open, done] = await testDb
    .insert(postStatuses)
    .values(['Open', 'Done'].map((name) => ({ name, slug: randomUUID() })))
    .returning()
  const [post] = await testDb
    .insert(posts)
    .values({
      boardId: board.id,
      principalId: service.id,
      statusId: open.id,
      title: 'Sample',
      content: 'Example',
    })
    .returning()
  const [integration] = await testDb
    .insert(integrations)
    .values({
      integrationType: 'github',
      status: 'active',
      principalId: service.id,
      secrets: encryptSecrets({ accessToken: 'local' }),
      config: {
        statusSyncEnabled: true,
        channelId: 'acme/demo',
        ticketStatusMappings: { Closed: 'ticket' },
        ticketPushStatusMappings: { ticket: 'Closed' },
      },
    })
    .returning()
  const actor: Actor = {
    principalId: createId('principal'),
    principalType: 'user',
    role: 'admin',
    permissions: new Set(Object.values(PERMISSIONS)),
    segmentIds: new Set(),
  }
  const rule = (patch: Partial<StatusRule> = {}): StatusRule => ({
    id: randomUUID(),
    boardId: null,
    externalStatus: 'Closed',
    postStatusId: done.id,
    notify: false,
    direction: 'both',
    ...patch,
  })
  const save = (rules: StatusRule[]) => saveStatusRules(integration.id, rules, actor)
  const receive = async () => {
    const op = (await queueInboundStatus(
      integration,
      {
        externalId: '43',
        externalStatus: 'Closed',
        eventType: 'issue.updated',
        destinationId: 'acme/demo',
        occurredAt: new Date().toISOString(),
      },
      randomUUID()
    ))!
    const receipt = (await testDb.query.integrationSyncOperations.findFirst({
      where: eq(operations.id, op.id),
    }))!
    await testDb.insert(postExternalLinks).values({
      postId: post.id,
      integrationId: integration.id,
      integrationType: 'github',
      externalId: '43',
      externalUrl: 'https://github.com/acme/demo/issues/43',
      syncScope: receipt.installation + ':' + receipt.destinationKey,
    })
    await runIntegrationSync(syncTestJob(op.id))
    const job = (await testDb.query.integrationSyncOperations.findFirst({
      where: eq(operations.sourceId, post.id),
    }))!
    await runIntegrationSync(syncTestJob(job.id))
    expect(
      await testDb.query.integrationSyncOperations.findFirst({ where: eq(operations.id, job.id) })
    ).toMatchObject({ state: 'succeeded', errorCode: null })
    return (await testDb.query.posts.findFirst({ where: eq(posts.id, post.id) }))!
  }
  return { post, board, other, open, done, service, rule, save, receive, integration }
}

describe('post rules across the real integration ledger', () => {
  it('applies the first eligible rule under the post lock and emits a quiet event', async () => {
    const { post, board, open, done, rule, save, receive } = await seed()
    expect(
      await save([rule({ boardId: board.id }), rule({ postStatusId: open.id, notify: true })])
    ).toEqual({ ok: true })
    expect((await receive()).statusId).toBe(done.id)
    const [event] = await testDb.select().from(events).where(eq(events.entityId, post.id))
    expect(event.payload).toMatchObject({ notifySubscribers: false, newStatus: 'Done' })
    expect(
      await getSubscriberTargets(
        { type: 'post.status_changed', data: event.payload } as never,
        {} as never
      )
    ).toEqual([])
    const activity = await testDb
      .select()
      .from(postActivity)
      .where(eq(postActivity.postId, post.id))
    expect(activity.map((a) => a.type)).toContain('status.changed')
  })
  it('skips rules for other boards and outbound-only rules without an error', async () => {
    const { other, open, rule, save, receive, post } = await seed()
    expect(await save([rule({ boardId: other.id }), rule({ direction: 'to_remote' })])).toEqual({
      ok: true,
    })
    expect((await receive()).statusId).toBe(open.id)
    expect(await testDb.select().from(events).where(eq(events.entityId, post.id))).toEqual([])
  })
  it('checks real tracker states, database ids and duplicate mappings, keeping ticket maps intact', async () => {
    const { integration, rule, save } = await seed()
    const row = rule({ notify: true })
    expect(await save([row, rule()])).toMatchObject({
      ok: false,
      code: 'duplicate',
      externalStatus: 'Closed',
    })
    for (const invalid of [
      rule({ boardId: 'invalid' }),
      rule({ postStatusId: 'invalid' }),
      rule({ boardId: createId('board') }),
      rule({ postStatusId: createId('post_status') }),
      rule({ externalStatus: 'Missing' }),
    ]) {
      expect(await save([invalid])).toMatchObject({
        ok: false,
        code: 'unavailable',
        ruleId: invalid.id,
      })
    }
    const read = async () =>
      (await testDb.query.integrations.findFirst({ where: eq(integrations.id, integration.id) }))!
        .config
    expect(await read()).toEqual(integration.config)
    expect(await save([row])).toEqual({ ok: true })
    expect(await read()).toEqual({
      ...integration.config,
      statusRules: [row],
      statusMappings: { Closed: row.postStatusId },
      pushStatusMappings: { [row.postStatusId]: 'Closed' },
    })
    expect(await save([])).toEqual({ ok: true })
    expect(await read()).toEqual({
      ...integration.config,
      statusRules: [],
      statusMappings: {},
      pushStatusMappings: {},
    })
  })
  it('rejects deleted boards and statuses even for an integration manager', async () => {
    const { board, done, rule, save } = await seed()
    const scoped = rule({ boardId: board.id })
    await testDb.update(boards).set({ deletedAt: new Date() }).where(eq(boards.id, board.id))
    expect(await save([scoped])).toMatchObject({
      ok: false,
      code: 'unavailable',
      ruleId: scoped.id,
    })
    await testDb
      .update(postStatuses)
      .set({ deletedAt: new Date() })
      .where(eq(postStatuses.id, done.id))
    expect(await save([rule()])).toMatchObject({ ok: false, code: 'unavailable' })
  })
  it('queues only the first matching outbound status for manual review and skips the originating service', async () => {
    const { post, service, board, other, rule, save, receive, open } = await seed()
    const out = (patch: Partial<StatusRule>) =>
      rule({ postStatusId: open.id, direction: 'to_remote', ...patch })
    expect(
      await save([
        out({ boardId: other.id }),
        out({ boardId: board.id, externalStatus: 'Open' }),
        out({}),
      ])
    ).toEqual({ ok: true })
    await receive()
    const event = {
      type: 'post.status_changed',
      entityId: post.id,
      actorType: 'user',
      actorId: createId('principal'),
    }
    const resolve = async () => remoteStatusPushResolver.resolve(event as never)
    const [target] = await resolve()
    expect(target.config).toMatchObject({ remoteStatus: 'Open' })
    const op = await queueHookSync({
      hookType: target.type,
      target: target.target,
      config: target.config,
      event: { id: createId('event'), type: 'post.status_changed', data: { post } },
    } as never)
    expect(op?.state).toBe('conflict')
    const saved = await testDb.query.integrationSyncOperations.findFirst({
      where: eq(operations.id, op!.id),
    })
    expect(saved?.errorCode).toBe('manual_update')
    expect(
      await remoteStatusPushResolver.resolve({
        ...event,
        actorType: 'service',
        actorId: service.id,
      } as never)
    ).toEqual([])
    await save([out({ boardId: other.id })])
    expect(await resolve()).toEqual([])
  })
})
