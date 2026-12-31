/**
 * A workflow's queued Down alert is skipped once the monitor has recovered.
 * A channel mapping that names the same channel shares that delivery, and it
 * still sends its Down notice: the recovery skip belongs to the workflow only.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  eq,
  integrations,
  integrationEventMappings,
  integrationSyncOperations,
  statusComponents,
  statusMonitorDowntimes,
} from '@/lib/server/db'
import { encryptSecrets } from '../../encryption'
import { queueHookSync } from '../hooks'
import { runIntegrationSync } from '../worker'
import { syncTestJob } from './job'
import type { EventData } from '@/lib/server/events/types'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/secret-key', () => ({
  activeSecretKey: () => 'integration-sync-test-key-32-characters-only',
}))
const deliver = vi.hoisted(() => vi.fn().mockResolvedValue({ state: 'succeeded' }))
vi.mock('@/integrations/slack/server/hook', () => ({ slackHook: { run: deliver } }))
const getWorkflow = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/domains/workflows/workflow.service', () => ({ getWorkflow }))

const fixture = await createDbTestFixture()
beforeEach(fixture.begin)
afterEach(async () => {
  vi.clearAllMocks()
  await fixture.rollback()
})
afterAll(fixture.close)

const CHANNEL = 'C1'

async function recoveredDownAlert(withMapping: boolean) {
  const [integration] = await testDb
    .insert(integrations)
    .values({
      integrationType: 'slack',
      status: 'active',
      secrets: encryptSecrets({ accessToken: 'current-token' }),
      config: { channelId: CHANNEL },
    })
    .returning()
  if (withMapping) {
    await testDb.insert(integrationEventMappings).values({
      integrationId: integration.id,
      eventType: 'status.monitor_down',
      actionType: 'send_message',
      enabled: true,
      actionConfig: { channelId: CHANNEL },
    })
  }
  getWorkflow.mockResolvedValue({
    id: 'workflow_1',
    status: 'live',
    graph: {
      nodes: [
        { id: 't', type: 'trigger' },
        {
          id: 'chat',
          type: 'action',
          action: { type: 'post_to_chat', integrationId: integration.id, channelId: CHANNEL },
        },
      ],
      edges: [],
    },
  })
  const [component] = await testDb
    .insert(statusComponents)
    .values({ name: 'Checkout API health' })
    .returning()
  const confirmedAt = new Date(Date.now() - 60_000)
  const [downtime] = await testDb
    .insert(statusMonitorDowntimes)
    .values({
      componentId: component.id,
      startedAt: new Date(Date.now() - 120_000),
      confirmedAt,
      // The monitor recovered while the alert waited in the queue.
      endedAt: new Date(),
    })
    .returning()
  const event = {
    id: createId('event'),
    type: 'status.monitor_down',
    timestamp: new Date().toISOString(),
    actor: { type: 'system' },
    data: {
      componentId: component.id,
      componentName: component.name,
      downtimeId: downtime.id,
      confirmedAt: confirmedAt.toISOString(),
    },
  } as unknown as EventData
  // The workflow's chat step queued first; a mapping to the same channel shares this delivery.
  const op = await queueHookSync({
    hookType: 'slack',
    event,
    target: { channelId: CHANNEL },
    config: { integrationId: integration.id },
    authority: { workflowId: 'workflow_1', nodeId: 'chat' },
  })
  expect(op?.state).toBe('queued')
  await runIntegrationSync(syncTestJob(op!.id))
  const row = await testDb.query.integrationSyncOperations.findFirst({
    where: eq(integrationSyncOperations.id, op!.id),
  })
  return row?.state
}

describe('recovered monitor Down alerts (PostgreSQL)', () => {
  it('still sends the Down notice a matching channel mapping is entitled to', async () => {
    expect(await recoveredDownAlert(true)).toBe('succeeded')
    expect(deliver).toHaveBeenCalledTimes(1)
  })

  it('skips a workflow-only Down alert after the monitor recovers', async () => {
    expect(await recoveredDownAlert(false)).toBe('superseded')
    expect(deliver).not.toHaveBeenCalled()
  })
})
