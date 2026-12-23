/**
 * Monitor alerts against real Postgres: what an alert says (one name per
 * stage, the deadline only while it will post), who gets it (the monitor's
 * Down alerts and Up alerts settings), the bell and Down alert email the
 * notification resolver queues, the chat channels it reaches, and that no
 * public sink hears a monitor event.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type PrincipalId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/events/hook-context', () => ({
  buildHookContext: async () => ({
    workspaceName: 'Acme',
    portalBaseUrl: 'https://acme.example.com',
    logoUrl: null,
  }),
}))
vi.mock('@/lib/server/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/cache')>()),
  cacheGet: async () => null,
  cacheSet: async () => undefined,
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  eq,
  events,
  inAppNotifications,
  integrationEventMappings,
  integrations,
  integrationSyncOperations,
  principal,
  sql,
  statusComponents,
  statusIncidents,
  statusMonitorDowntimes,
  user,
  webhooks,
} from '@/lib/server/db'
import { notificationResolver } from '@/lib/server/events/resolvers/notification.resolver'
import { integrationResolver } from '@/lib/server/events/resolvers/integration.resolver'
import { hydrateEvent } from '@/lib/server/events/outbox'
import { webhookResolver } from '@/lib/server/events/resolvers/webhook.resolver'
import { appWebhookResolver } from '@/lib/server/events/resolvers/app-webhook.resolver'
import type { DomainEvent } from '@/lib/server/events/envelope'
import { MONITOR_ALERT_EVENT_TYPES } from '@/lib/shared/status-monitor-alert'
import { isAlerting, loadMonitorAlert, monitorAlertRecipients } from '../status.monitor-alert'
import { findDownAlertMessage } from '@/lib/server/integrations/monitor-alert-messages'
import { alertsSentFor } from '../status.incident-admin'

const fixture = await createDbTestFixture()
beforeEach(fixture.begin)
afterEach(fixture.rollback)
afterAll(fixture.close)

/** A teammate (or portal user) with an account. */
async function person(role: 'admin' | 'member' | 'user', name: string): Promise<PrincipalId> {
  const [u] = await testDb
    .insert(user)
    .values({ name, email: `${createId('user')}@example.com` })
    .returning()
  const [p] = await testDb
    .insert(principal)
    .values({ userId: u.id, type: 'user', role, displayName: name, createdAt: new Date() })
    .returning()
  return p.id
}

const STARTED = new Date('2026-12-01T09:41:00Z')
const CONFIRMED = new Date('2026-12-01T09:42:00Z')
const POST_AT = new Date('2026-12-01T09:51:00Z')

async function monitor(overrides: Partial<typeof statusComponents.$inferInsert> = {}) {
  const [row] = await testDb
    .insert(statusComponents)
    .values({
      name: 'Checkout API health',
      publicName: 'Checkout API',
      checkType: 'http',
      checkConfig: { url: 'https://checkout.example.com/health' },
      intervalSeconds: 60,
      firstUpAt: new Date('2026-11-01T00:00:00Z'),
      ...overrides,
    })
    .returning()
  const [downtime] = await testDb
    .insert(statusMonitorDowntimes)
    .values({
      componentId: row.id,
      startedAt: STARTED,
      confirmedAt: CONFIRMED,
      postAt: POST_AT,
      state: 'not_posted',
      rootCause: 'HTTP 503 Service Unavailable',
      draftTitle: 'Checkout API is unavailable',
      draftBody: 'We are investigating.',
    })
    .returning()
  return { monitor: row, downtime }
}

function domainEvent(type: string, payload: Record<string, unknown>): DomainEvent {
  return {
    eventId: createId('event'),
    seq: 1n,
    type,
    entityType: 'status_component',
    entityId: String(payload.componentId),
    actorType: 'system',
    payload,
    context: { source: 'monitor' },
    schemaVersion: 1,
    occurredAt: new Date(),
  } as unknown as DomainEvent
}

describe('what a monitor alert says', () => {
  it('uses the Friendly name and the deadline while Not posted', async () => {
    const { monitor: m, downtime } = await monitor()
    const alert = await loadMonitorAlert({
      type: 'status.monitor_down',
      data: { componentId: m.id, downtimeId: downtime.id },
    })
    expect(alert).toMatchObject({
      kind: 'down',
      name: 'Checkout API health',
      posted: false,
      postAt: POST_AT.toISOString(),
      rootCause: 'HTTP 503 Service Unavailable',
      statusPageShows: 'operational',
      ifPosted: { status: 'major_outage', title: 'Checkout API is unavailable' },
      path: `/admin/status/incidents/${downtime.id}`,
    })
  })

  it('uses the public title once posted, and promises no deadline', async () => {
    const { monitor: m, downtime } = await monitor()
    const [incident] = await testDb
      .insert(statusIncidents)
      .values({
        kind: 'incident',
        title: 'Checkout is down for some customers',
        status: 'investigating',
      })
      .returning()
    await testDb
      .update(statusMonitorDowntimes)
      .set({ state: 'posted', incidentId: incident.id, postedAt: POST_AT })
    const alert = await loadMonitorAlert({
      type: 'status.monitor_down',
      data: { componentId: m.id, downtimeId: downtime.id },
    })
    expect(alert).toMatchObject({
      name: 'Checkout is down for some customers',
      friendlyName: 'Checkout API health',
      posted: true,
      postAt: null,
      ifPosted: null,
    })
  })

  it('names the monitor, not the outage, in an Up after a posted incident', async () => {
    const { monitor: m, downtime } = await monitor()
    const [incident] = await testDb
      .insert(statusIncidents)
      .values({
        kind: 'incident',
        title: 'Checkout API is unavailable',
        status: 'resolved',
      })
      .returning()
    await testDb
      .update(statusMonitorDowntimes)
      .set({ state: 'posted', incidentId: incident.id, postedAt: POST_AT, endedAt: POST_AT })
    const alert = await loadMonitorAlert({
      type: 'status.monitor_up',
      data: { componentId: m.id, downtimeId: downtime.id, endedAt: POST_AT.toISOString() },
    })
    expect(alert).toMatchObject({ kind: 'up', name: 'Checkout API health', posted: true })
  })

  it.each([
    [
      'a hidden monitor',
      { visibility: 'hidden' as const },
      { hidden: true, statusPageShows: null },
    ],
    ['a monitor never Up since it was set up', { firstUpAt: null }, { neverUp: true }],
  ])('gives no deadline for %s', async (_name, overrides, expected) => {
    const { monitor: m, downtime } = await monitor(overrides)
    const alert = await loadMonitorAlert({
      type: 'status.monitor_down',
      data: { componentId: m.id, downtimeId: downtime.id },
    })
    expect(alert).toMatchObject({ postAt: null, ...expected })
  })

  it('is not an alert for the first Up of a new monitor', async () => {
    const { monitor: m } = await monitor()
    const alert = await loadMonitorAlert({
      type: 'status.monitor_up',
      data: { componentId: m.id, downtimeId: null, endedAt: CONFIRMED.toISOString() },
    })
    expect(alert && isAlerting(alert)).toBe(false)
  })
})

describe('who gets a monitor alert', () => {
  it('defaults to every teammate who manages the status page', async () => {
    const admin = await person('admin', 'Avery')
    await person('member', 'Sam')
    await person('user', 'Jordan')
    const { monitor: m, downtime } = await monitor()
    const alert = (await loadMonitorAlert({
      type: 'status.monitor_down',
      data: { componentId: m.id, downtimeId: downtime.id },
    }))!
    expect((await monitorAlertRecipients(alert)).map((r) => r.principalId)).toEqual([admin])
  })

  it('keeps a chosen list to teammates who can still act on the status page', async () => {
    const admin = await person('admin', 'Avery')
    const portalUser = await person('user', 'Jordan')
    const { monitor: m, downtime } = await monitor({ downAlertRecipients: [admin, portalUser] })
    const alert = (await loadMonitorAlert({
      type: 'status.monitor_down',
      data: { componentId: m.id, downtimeId: downtime.id },
    }))!
    expect((await monitorAlertRecipients(alert)).map((r) => r.principalId)).toEqual([admin])
  })

  it('follows the Up alerts setting for a recovery, and an empty list turns it off', async () => {
    await person('admin', 'Avery')
    const { monitor: m, downtime } = await monitor({ upAlertRecipients: [] })
    const down = (await loadMonitorAlert({
      type: 'status.monitor_down',
      data: { componentId: m.id, downtimeId: downtime.id },
    }))!
    const up = (await loadMonitorAlert({
      type: 'status.monitor_up',
      data: { componentId: m.id, downtimeId: downtime.id, endedAt: POST_AT.toISOString() },
    }))!
    expect(await monitorAlertRecipients(down)).toHaveLength(1)
    expect(await monitorAlertRecipients(up)).toEqual([])
  })
})

describe('the bell and the Down alert email', () => {
  it('rings the bell and queues the email for a Down, with a link that opens the incident', async () => {
    const admin = await person('admin', 'Avery')
    const { monitor: m, downtime } = await monitor()
    const targets = await notificationResolver.resolve(
      domainEvent('status.monitor_down', { componentId: m.id, downtimeId: downtime.id })
    )
    const bell = targets.find((t) => t.type === 'notification')!
    expect(bell.target).toEqual({ principalIds: [admin] })
    const email = targets.find((t) => t.type === 'email')!
    expect(email.config).toMatchObject({
      incidentUrl: `https://acme.example.com/admin/status/incidents/${downtime.id}`,
      monitorAlert: { kind: 'down', name: 'Checkout API health' },
    })
  })

  it('rings only the bell for what follows a Down', async () => {
    await person('admin', 'Avery')
    const { monitor: m, downtime } = await monitor()
    const targets = await notificationResolver.resolve(
      domainEvent('status.monitor_post_blocked', {
        componentId: m.id,
        downtimeId: downtime.id,
        reason: 'source_unavailable',
      })
    )
    expect(targets.map((t) => t.type)).toEqual(['notification'])
  })

  it('rings the bell and emails a certificate expiry warning to the Down alert recipients', async () => {
    const admin = await person('admin', 'Avery')
    const { monitor: m } = await monitor()
    const cert = domainEvent('status.monitor_cert_expiring', {
      version: 1,
      componentId: m.id,
      componentName: m.name,
      expiresAt: '2026-12-15T12:00:00.000Z',
      daysLeft: 14,
      thresholdDays: 14,
    })
    const targets = await notificationResolver.resolve(cert)
    expect(targets.find((t) => t.type === 'notification')!.target).toEqual({
      principalIds: [admin],
    })
    expect(targets.find((t) => t.type === 'email')!.config).toMatchObject({
      incidentUrl: `https://acme.example.com/admin/status/monitors/${m.id}`,
      monitorAlert: {
        kind: 'cert_expiring',
        name: 'Checkout API health',
        certExpiresAt: '2026-12-15T12:00:00.000Z',
        certDaysLeft: 14,
      },
    })

    // Down alerts turned off: nobody hears the warning either.
    await testDb
      .update(statusComponents)
      .set({ downAlertRecipients: [] })
      .where(eq(statusComponents.id, m.id))
    expect(await notificationResolver.resolve(cert)).toEqual([])
  })
})

describe('chat channels', () => {
  async function chatChannel(
    integrationType: 'slack' | 'discord',
    channelId: string,
    eventTypes: string[]
  ) {
    const [integration] = await testDb
      .insert(integrations)
      .values({ integrationType, status: 'active', config: { channelId } })
      .returning()
    await testDb.insert(integrationEventMappings).values(
      eventTypes.map((eventType) => ({
        integrationId: integration.id,
        eventType,
        actionType: 'send_message',
        enabled: true,
        actionConfig: { channelId },
      }))
    )
    return integration
  }

  it('reach only a channel chosen for Down alerts, which also hears the post', async () => {
    await chatChannel('discord', 'C_PUBLIC', [
      'status.incident_created',
      'status.component_changed',
    ])
    await chatChannel('slack', 'C_ONCALL', ['status.monitor_down'])
    const { monitor: m, downtime } = await monitor()
    for (const type of [
      'status.monitor_down',
      'status.monitor_posted',
      'status.monitor_auto_posted',
      'status.monitor_post_blocked',
      'status.monitor_flap_damped',
      'status.monitor_cert_expiring',
    ]) {
      const targets = await integrationResolver.resolve(
        domainEvent(type, { componentId: m.id, downtimeId: downtime.id })
      )
      expect(targets.map((t) => (t.target as { channelId: string }).channelId)).toEqual([
        'C_ONCALL',
      ])
    }
    const up = await integrationResolver.resolve(
      domainEvent('status.monitor_up', { componentId: m.id, downtimeId: downtime.id })
    )
    expect(up).toEqual([])
  })

  it('reach a webhook only when the team subscribed it, and never the follow-ups', async () => {
    const admin = await person('admin', 'Avery')
    const [subscribed] = await testDb
      .insert(webhooks)
      .values({
        createdById: admin,
        url: 'https://hooks.example.com/oncall',
        secret: 'sealed',
        events: ['status.monitor_down', 'status.monitor_up', 'status.monitor_cert_expiring'],
      })
      .returning()
    await testDb.insert(webhooks).values({
      createdById: admin,
      url: 'https://hooks.example.com/public',
      secret: 'sealed',
      events: ['status.incident_created', 'status.component_changed'],
    })
    const { monitor: m, downtime } = await monitor()
    const reached = async (type: string) => {
      // The dispatcher loads the event that was saved before delivery stopped.
      // Its sequence must refer to that row to test the subscription cutoff.
      const [row] = await testDb
        .insert(events)
        .values({
          eventId: createId('event'),
          type,
          entityType: 'status_component',
          entityId: m.id,
          actorType: 'system',
          context: { source: 'monitor' },
          payload: { componentId: m.id, downtimeId: downtime.id },
          occurredAt: sql`clock_timestamp()`,
        })
        .returning()
      if (type === 'status.monitor_down') {
        await testDb.insert(webhooks).values({
          createdById: admin,
          url: 'https://hooks.example.com/late',
          secret: 'sealed',
          events: [type],
          createdAt: sql`(select occurred_at + interval '1 microsecond' from events where id = ${row.id})`,
        })
      }
      const event = hydrateEvent(row)
      const targets = webhookResolver.interestedIn(type) ? await webhookResolver.resolve(event) : []
      return targets.map((t) => (t.config as { webhookId: string }).webhookId)
    }
    for (const type of [
      'status.monitor_down',
      'status.monitor_up',
      'status.monitor_cert_expiring',
    ]) {
      expect(await reached(type), type).toEqual([subscribed.id])
    }
    for (const type of MONITOR_ALERT_EVENT_TYPES.filter(
      (t) =>
        t !== 'status.monitor_down' &&
        t !== 'status.monitor_up' &&
        t !== 'status.monitor_cert_expiring'
    )) {
      expect(await reached(type), type).toEqual([])
      const event = domainEvent(type, { componentId: m.id, downtimeId: downtime.id })
      expect(
        appWebhookResolver.interestedIn(type) ? await appWebhookResolver.resolve(event) : []
      ).toEqual([])
    }
  })

  it('find the Down alert message a channel was sent, for the edit on post', async () => {
    const integration = await chatChannel('slack', 'C_ONCALL', ['status.monitor_down'])
    const { downtime } = await monitor()
    const base = {
      integrationId: integration.id,
      installation: 'install',
      provider: 'slack',
      direction: 'outbound',
      kind: 'notify',
      sourceType: 'status_downtime',
      sourceId: downtime.id,
      destination: {},
      destinationKey: 'dest',
      state: 'succeeded',
    }
    await testDb.insert(integrationSyncOperations).values([
      {
        ...base,
        operationKey: createId('event'),
        remoteId: '1.0',
        result: { externalId: '1.0', alert: 'down', channelId: 'C_ONCALL' },
      },
      {
        ...base,
        operationKey: createId('event'),
        remoteId: '9.0',
        result: { externalId: '9.0', alert: 'down', channelId: 'C_OTHER' },
      },
      {
        ...base,
        operationKey: createId('event'),
        remoteId: '2.0',
        result: { externalId: '2.0', alert: 'auto_posted', channelId: 'C_ONCALL' },
      },
    ])
    expect(
      await findDownAlertMessage({
        provider: 'slack',
        integrationId: integration.id,
        channelId: 'C_ONCALL',
        downtimeId: downtime.id,
      })
    ).toBe('1.0')
    expect(
      await findDownAlertMessage({
        provider: 'discord',
        integrationId: integration.id,
        channelId: 'C_ONCALL',
        downtimeId: downtime.id,
      })
    ).toBeNull()
  })

  it('list the alerts sent about a downtime for its Activity: the bell and each chat provider', async () => {
    const admin = await person('admin', 'Avery')
    const other = await person('admin', 'Blake')
    const integration = await chatChannel('slack', 'C_ONCALL', ['status.monitor_down'])
    const { downtime } = await monitor()
    const bell = (who: PrincipalId, kind: string) => ({
      principalId: who,
      type: 'status_monitor_alert',
      title: 'Down: Checkout API health',
      metadata: { monitorAlert: { kind, downtimeId: downtime.id } },
    })
    await testDb
      .insert(inAppNotifications)
      .values([bell(admin, 'down'), bell(other, 'down'), bell(admin, 'up')])
    await testDb.insert(integrationSyncOperations).values({
      integrationId: integration.id,
      installation: 'install',
      provider: 'slack',
      direction: 'outbound',
      kind: 'notify',
      sourceType: 'status_downtime',
      sourceId: downtime.id,
      destination: {},
      destinationKey: 'dest',
      state: 'succeeded',
      operationKey: createId('event'),
      remoteId: '1.0',
      result: { externalId: '1.0', alert: 'down', channelId: 'C_ONCALL' },
    })
    const sent = (await alertsSentFor([downtime.id])).get(downtime.id)!
    expect(sent.map(({ alert, via, count }) => ({ alert, via, count }))).toEqual(
      expect.arrayContaining([
        { alert: 'down', via: 'team', count: 2 },
        { alert: 'up', via: 'team', count: 1 },
        { alert: 'down', via: 'slack', count: 1 },
      ])
    )
    expect(sent).toHaveLength(3)
    expect((await alertsSentFor([])).size).toBe(0)
  })
})
