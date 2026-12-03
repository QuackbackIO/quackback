/**
 * A monitor has two names: its Friendly name, for the team, and its Name on
 * status page, for visitors. Every public read shows the Name on status page,
 * falling back to the Friendly name only when it is blank, and never lets the
 * Friendly name through: the page snapshot (which the summary endpoint and
 * the assistant read), an incident, the active list (the messenger banner),
 * incident history, the RSS feed's items, chat notices and subscriber emails.
 *
 * Runs the real reads against the real database, inside the test-DB
 * fixture's always-rolled-back transaction. Peripheral services (status
 * settings, workspace switches, unsubscribe tokens) are mocked, as in
 * status-subscriber-targets.db. Skips when no database is reachable.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/settings/settings.status', () => ({
  getStatusSettings: vi.fn().mockImplementation(async () => ({
    enabled: true,
    portalTabEnabled: true,
    audience: 'public',
    allowedSegmentIds: [],
    emailsDisabled: false,
    pageDescription: null,
  })),
}))
vi.mock('@/lib/server/domains/settings/settings.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.service')>()),
  isFeatureEnabled: async () => true,
  getPortalConfig: async () => ({ access: { visibility: 'public' } }),
}))
vi.mock('@/lib/server/domains/subscriptions/subscription.service', () => ({
  getSubscribersForEvent: vi.fn().mockResolvedValue([]),
  batchGetNotificationPreferences: vi.fn().mockResolvedValue(new Map()),
  batchGenerateUnsubscribeTokens: vi.fn().mockResolvedValue(new Map()),
  batchGenerateStatusUnsubscribeTokens: vi
    .fn()
    .mockImplementation(async (ids: string[]) => new Map(ids.map((id) => [id, `tok-${id}`]))),
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.service', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/server/domains/plan-limits/plan-limits.service')
  >()),
  visibleStatusComponentIds: async () => null,
}))

import {
  principal,
  statusComponents,
  statusIncidents,
  statusIncidentComponents,
  statusIncidentUpdates,
  statusSubscriptions,
  user,
} from '@/lib/server/db'
import {
  createId,
  type PrincipalId,
  type StatusComponentId,
  type StatusIncidentId,
} from '@quackback/ids'
import { ANONYMOUS_ACTOR } from '@/lib/server/policy/types'
import {
  getPublicStatusIncident,
  getStatusPageSnapshot,
  listActiveStatusIncidents,
  listIncidentHistory,
  listStatusFeedItems,
} from '../status.public'
import { rankStatusBannerItems } from '../status.banner'
import { loadStatusNotice } from '@/lib/server/integrations/status-notice'
import { getStatusSubscriberTargets } from '@/lib/server/events/targets'
import type { EventData } from '@/lib/server/events/types'

const runSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const FRIENDLY = `friendly-checkout-health-${runSuffix}`
const PUBLIC = `Checkout ${runSuffix}`
const BLANK_FRIENDLY = `Search ${runSuffix}`
const DAY = 24 * 60 * 60 * 1000

const MONITOR = createId('status_component') as StatusComponentId
// A monitor with a blank Name on status page: visitors read its Friendly name.
const BLANK = createId('status_component') as StatusComponentId
const OPEN = createId('status_incident') as StatusIncidentId
const RECENT = createId('status_incident') as StatusIncidentId
const OLD = createId('status_incident') as StatusIncidentId
const SUBSCRIBER = createId('principal') as PrincipalId

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: statusComponents.publicName }).from(statusComponents).limit(0)
  },
})

/** Fails on any trace of the Friendly name; true when the public one is there. */
function showsOnlyPublicName(value: unknown): boolean {
  const json = JSON.stringify(value)
  expect(json).not.toContain(FRIENDLY)
  return json.includes(PUBLIC)
}

describe.skipIf(!fixture.available)(
  'public reads name a monitor by its Name on status page',
  () => {
    beforeEach(async () => {
      await fixture.begin()
      await testDb.insert(statusComponents).values([
        {
          id: MONITOR,
          name: FRIENDLY,
          publicName: PUBLIC,
          checkType: 'http',
          status: 'major_outage',
        },
        { id: BLANK, name: BLANK_FRIENDLY, publicName: '  ' },
      ])
      const now = Date.now()
      await testDb.insert(statusIncidents).values([
        {
          id: OPEN,
          kind: 'incident',
          title: `Open ${runSuffix}`,
          status: 'investigating',
          impact: 'critical',
          startedAt: new Date(now - 60_000),
        },
        {
          id: RECENT,
          kind: 'incident',
          title: `Recent ${runSuffix}`,
          status: 'resolved',
          impact: 'major',
          startedAt: new Date(now - 2 * DAY),
          resolvedAt: new Date(now - 2 * DAY + 60_000),
        },
        {
          id: OLD,
          kind: 'incident',
          title: `Old ${runSuffix}`,
          status: 'resolved',
          impact: 'major',
          startedAt: new Date(now - 30 * DAY),
          resolvedAt: new Date(now - 30 * DAY + 60_000),
        },
      ])
      await testDb.insert(statusIncidentComponents).values(
        [OPEN, RECENT, OLD].flatMap((incidentId) => [
          { incidentId, componentId: MONITOR, componentStatus: 'major_outage' as const },
          { incidentId, componentId: BLANK, componentStatus: 'degraded_performance' as const },
        ])
      )
      await testDb.insert(statusIncidentUpdates).values(
        [OPEN, RECENT, OLD].map((incidentId) => ({
          incidentId,
          status: 'investigating' as const,
          body: 'We are looking into it.',
        }))
      )
      const userId = createId('user')
      await testDb
        .insert(user)
        .values({ id: userId, name: 'Visitor', email: `visitor-${runSuffix}@example.com` })
      await testDb
        .insert(principal)
        .values({ id: SUBSCRIBER, userId, role: 'user', createdAt: new Date() })
      await testDb
        .insert(statusSubscriptions)
        .values({ principalId: SUBSCRIBER, scope: 'page', source: 'admin' })
    })
    afterEach(() => fixture.rollback())
    afterAll(fixture.close)

    it('the page snapshot, its services and its incidents', async () => {
      const snapshot = await getStatusPageSnapshot(ANONYMOUS_ACTOR, { pageDescription: null })
      expect(showsOnlyPublicName(snapshot)).toBe(true)
      const names = snapshot.ungroupedComponents.map((c) => c.name)
      expect(names).toContain(PUBLIC)
      expect(names).toContain(BLANK_FRIENDLY)
    })

    it('an incident page, the active list and the messenger banner', async () => {
      const incident = await getPublicStatusIncident(ANONYMOUS_ACTOR, OPEN)
      expect(incident?.affectedComponents.map((c) => c.name)).toEqual([PUBLIC, BLANK_FRIENDLY])
      expect(showsOnlyPublicName(incident)).toBe(true)
      const active = await listActiveStatusIncidents(ANONYMOUS_ACTOR)
      expect(showsOnlyPublicName(active)).toBe(true)
      // The banner carries no service names, and so none of the Friendly name.
      showsOnlyPublicName(rankStatusBannerItems(active, 'all'))
    })

    it('incident history and the RSS feed', async () => {
      const history = await listIncidentHistory(ANONYMOUS_ACTOR, { limit: 100 })
      expect(history.items.map((i) => i.id)).toContain(OLD)
      expect(showsOnlyPublicName(history)).toBe(true)
      const feed = await listStatusFeedItems(ANONYMOUS_ACTOR, 100)
      expect(feed.map((i) => i.id)).toContain(OPEN)
      expect(showsOnlyPublicName(feed)).toBe(true)
    })

    it('chat notices, for an incident and for a service status change', async () => {
      const created = await loadStatusNotice({
        type: 'status.incident_created',
        actor: { type: 'service', displayName: 'Monitor' },
        data: { incident: { id: OPEN, kind: 'incident' } },
      } as unknown as EventData)
      expect(created?.services).toEqual([PUBLIC, BLANK_FRIENDLY])
      expect(showsOnlyPublicName(created)).toBe(true)

      // The event carries the Friendly name, as webhooks get it; chat must not.
      const changed = await loadStatusNotice({
        type: 'status.component_changed',
        actor: { type: 'service', displayName: 'Monitor' },
        data: {
          componentId: MONITOR,
          componentName: FRIENDLY,
          previousStatus: 'operational',
          status: 'major_outage',
          source: 'monitor',
        },
      } as unknown as EventData)
      expect(changed?.title).toBe(PUBLIC)
      expect(showsOnlyPublicName(changed)).toBe(true)
    })

    it('subscriber emails', async () => {
      const targets = await getStatusSubscriberTargets(
        {
          type: 'status.incident_created',
          actor: { type: 'service', displayName: 'Monitor' },
          data: {
            incident: {
              id: OPEN,
              kind: 'incident',
              title: `Open ${runSuffix}`,
              status: 'investigating',
              impact: 'critical',
              scheduledStartAt: null,
              scheduledEndAt: null,
              startedAt: new Date().toISOString(),
              componentIds: [MONITOR, BLANK],
            },
          },
        } as EventData,
        { workspaceName: 'Acme', portalBaseUrl: 'https://portal.example.com', logoUrl: null }
      )
      const emails = targets.filter((t) => t.type === 'email')
      expect(emails.length).toBeGreaterThan(0)
      for (const email of emails) {
        const affected = (email.config as { affectedComponents: Array<{ name: string }> })
          .affectedComponents
        expect(affected.map((c) => c.name)).toEqual([PUBLIC, BLANK_FRIENDLY])
      }
      expect(showsOnlyPublicName(targets)).toBe(true)
    })
  }
)
