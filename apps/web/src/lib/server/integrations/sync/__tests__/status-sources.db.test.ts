/**
 * Status events reach a chat channel: each one names its own source (the
 * incident, the service or the monitor's downtime), so the ledger queues it
 * with its payload rather than parking it as an event with no source.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { integrations, integrationEventMappings } from '@/lib/server/db'
import { encryptSecrets } from '../../encryption'
import { hookSource, queueHookSync } from '../hooks'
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

const fixture = await createDbTestFixture()
beforeEach(fixture.begin)
afterEach(async () => {
  vi.clearAllMocks()
  await fixture.rollback()
})
afterAll(fixture.close)

function statusEvent(type: string, data: Record<string, unknown>): EventData {
  return {
    id: createId('event'),
    type,
    timestamp: new Date().toISOString(),
    actor: { type: 'system' },
    data,
  } as unknown as EventData
}

const componentId = createId('status_component')
// The ledger keeps a source id as plain text.
const downtimeId = 'status_downtime_01h455vb4pex5vsknk084sn02q'
const incidentId = createId('status_incident')

const EVENTS: [string, Record<string, unknown>, { sourceType: string; sourceId: string }][] = [
  [
    'status.incident_created',
    { incident: { id: incidentId, componentIds: [] } },
    { sourceType: 'status_incident', sourceId: incidentId },
  ],
  [
    'status.incident_updated',
    { incidentId, kind: 'incident', status: 'identified', body: 'Found it' },
    { sourceType: 'status_incident', sourceId: incidentId },
  ],
  [
    'status.component_changed',
    {
      componentId,
      componentName: 'Checkout',
      previousStatus: 'operational',
      status: 'major_outage',
      source: 'manual',
    },
    { sourceType: 'status_component', sourceId: componentId },
  ],
  [
    'status.monitor_down',
    { componentId, componentName: 'Checkout API health', downtimeId },
    { sourceType: 'status_downtime', sourceId: downtimeId },
  ],
  [
    'status.monitor_up',
    { componentId, componentName: 'Checkout API health', downtimeId: null },
    { sourceType: 'status_component', sourceId: componentId },
  ],
]

describe('status event sync sources (PostgreSQL)', () => {
  it.each(EVENTS)('%s names its own source', (type, data, source) => {
    expect(
      hookSource({
        hookType: 'slack',
        event: statusEvent(type, data),
        target: { channelId: 'C1' },
        config: {},
      })
    ).toEqual(source)
  })

  it.each(EVENTS)('%s is queued and delivered with its payload', async (type, data) => {
    const [integration] = await testDb
      .insert(integrations)
      .values({
        integrationType: 'slack',
        status: 'active',
        secrets: encryptSecrets({ accessToken: 'current-token' }),
        config: { channelId: 'C1' },
      })
      .returning()
    await testDb.insert(integrationEventMappings).values({
      integrationId: integration.id,
      eventType: type,
      actionType: 'send_message',
      enabled: true,
      actionConfig: { channelId: 'C1' },
    })
    const op = await queueHookSync({
      hookType: 'slack',
      event: statusEvent(type, data),
      target: { channelId: 'C1' },
      config: { integrationId: integration.id },
    })
    expect(op?.state).toBe('queued')
    await runIntegrationSync(syncTestJob(op!.id))
    expect(deliver).toHaveBeenCalledTimes(1)
    expect(deliver.mock.calls[0][0].data).toEqual(data)
  })
})
