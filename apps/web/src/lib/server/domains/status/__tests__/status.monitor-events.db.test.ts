/**
 * What a monitor tells the world, against real Postgres:
 *
 * - `status.component_changed` for a published change driven by a monitor
 *   (its Down posted, its recovery), with `source: 'monitor'`, and nothing
 *   while an outage is Not posted.
 * - `status.monitor_down` is versioned and never carries the draft.
 * - `status.monitor_cert_expiring` once per threshold for each certificate.
 * - Public readers never see an unposted incident: the page snapshot (and so
 *   the summary API), incident history, the RSS feed's items and the notify
 *   sweep. Posting it is what makes it appear.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusComponentId } from '@quackback/ids'
import { testDb } from '@/lib/server/__tests__/db-test-fixture'
import { eq, statusMonitorState } from '@/lib/server/db'
import { ANONYMOUS_ACTOR } from '@/lib/server/policy/types'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/events/scheduler', () => ({
  scheduleDispatch: vi.fn().mockResolvedValue(undefined),
  cancelScheduledDispatch: vi.fn().mockResolvedValue(undefined),
}))

import { postDowntime, postDowntimeAsPastIncident } from '../status.monitor-post'
import { recordCertificateWarnings, crossedThreshold } from '../status.monitor-certificate'
import { getStatusPageSnapshot, listIncidentHistory, listStatusFeedItems } from '../status.public'
import { reconcileStatusNotifications } from '../status.service'
import {
  addMonitor,
  beginPostTest,
  eventsOfType,
  fixture,
  goDown,
  goUp,
  incidents,
  person,
  sweepAt,
} from './status-monitor-post-harness'

/** Words only the team may see before Post: a drafted title and a root cause. */
const DRAFT = 'Zzq billing is unavailable'
const ROOT_CAUSE = 'Zzq HTTP 503 from billing'
const DAY = 86_400_000

describe.skipIf(!fixture.available)('what a monitor tells the world (real Postgres)', () => {
  let monitor: StatusComponentId

  beforeEach(async () => {
    await beginPostTest()
    monitor = await addMonitor({ name: 'Billing health', publicName: 'Billing' })
  })
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  describe('status.component_changed', () => {
    it('is not written while the outage is Not posted', async () => {
      await goDown(monitor)
      expect(await eventsOfType('status.component_changed')).toEqual([])
    })

    it('is written with source monitor when a person posts the Down', async () => {
      const dt = await goDown(monitor)
      expect(await postDowntime(dt.id, person)).toMatchObject({ ok: true })
      const [changed] = await eventsOfType('status.component_changed')
      expect(changed.payload).toMatchObject({
        componentId: monitor,
        previousStatus: 'operational',
        status: 'major_outage',
        source: 'monitor',
      })
    })

    it('is written with source monitor when the monitor recovers and its incident resolves', async () => {
      const dt = await goDown(monitor)
      await sweepAt(dt.postAt)
      await goUp(monitor)
      const changes = (await eventsOfType('status.component_changed')).map((e) => e.payload)
      expect(changes).toEqual([
        expect.objectContaining({ status: 'major_outage', source: 'monitor' }),
        expect.objectContaining({
          previousStatus: 'major_outage',
          status: 'operational',
          source: 'monitor',
        }),
      ])
    })
  })

  describe('status.monitor_down', () => {
    it('is versioned and carries no draft', async () => {
      const dt = await goDown(monitor)
      const [down] = await eventsOfType('status.monitor_down')
      expect(down.payload).toMatchObject({ version: 1, downtimeId: dt.id })
      expect(JSON.stringify(down.payload)).not.toContain(dt.draftTitle!)
      expect(down.payload).not.toHaveProperty('draftTitle')
      expect(down.payload).not.toHaveProperty('draftBody')
    })
  })

  describe('status.monitor_cert_expiring', () => {
    const certFor = (warnDays: number[]) =>
      testDbUpdateConfig(monitor, {
        url: 'https://a.example.com/health',
        certExpiryWarnDays: warnDays,
      })

    async function seeCert(expiresAt: Date, checkedAt = new Date()) {
      return recordCertificateWarnings([
        { componentId: monitor, checkedAt, certExpiresAt: expiresAt },
      ])
    }

    beforeEach(async () => {
      await testDb.insert(statusMonitorState).values({ componentId: monitor }).onConflictDoNothing()
    })

    it('picks the most urgent threshold crossed', () => {
      expect(crossedThreshold([14, 3], 20)).toBeNull()
      expect(crossedThreshold([14, 3], 10)).toBe(14)
      expect(crossedThreshold([14, 3], 2)).toBe(3)
    })

    it('warns once when first seen past several thresholds', async () => {
      await certFor([14, 3])
      const now = new Date()
      const expires = new Date(now.getTime() + 2 * DAY + 60_000)
      expect(await seeCert(expires, now)).toBe(1)
      // Another location sees the same certificate: told already.
      expect(await seeCert(expires, now)).toBe(0)
      const warnings = await eventsOfType('status.monitor_cert_expiring')
      expect(warnings.map((w) => w.payload)).toEqual([
        expect.objectContaining({ version: 1, thresholdDays: 3, daysLeft: 2 }),
      ])
    })

    it('warns at each threshold as it nears, then afresh for a renewed certificate', async () => {
      await certFor([14, 3])
      const expires = new Date(Date.now() + 20 * DAY)
      expect(await seeCert(expires, new Date(expires.getTime() - 20 * DAY))).toBe(0)
      expect(await seeCert(expires, new Date(expires.getTime() - 13 * DAY))).toBe(1)
      expect(await seeCert(expires, new Date(expires.getTime() - 12 * DAY))).toBe(0)
      expect(await seeCert(expires, new Date(expires.getTime() - 2 * DAY))).toBe(1)
      const renewed = new Date(expires.getTime() + 60 * DAY)
      expect(await seeCert(renewed, new Date(renewed.getTime() - 10 * DAY))).toBe(1)
      const thresholds = (await eventsOfType('status.monitor_cert_expiring')).map(
        (w) => (w.payload as { thresholdDays: number }).thresholdDays
      )
      expect(thresholds).toEqual([14, 3, 14])
    })

    it('does not warn again when locations see two certificates in turn', async () => {
      await certFor([14, 3])
      const now = new Date()
      const older = new Date(now.getTime() + 10 * DAY)
      const newer = new Date(now.getTime() + 12 * DAY)
      expect(await seeCert(newer, now)).toBe(1)
      expect(await seeCert(older, now)).toBe(0)
      expect(await seeCert(newer, now)).toBe(0)
      expect(await seeCert(older, now)).toBe(0)
    })

    it('never warns a monitor with no expiry warning', async () => {
      await certFor([])
      expect(await seeCert(new Date(Date.now() + DAY))).toBe(0)
    })
  })

  describe('public readers never see an unposted incident', () => {
    async function publicText() {
      const [snapshot, history, feed] = await Promise.all([
        getStatusPageSnapshot(ANONYMOUS_ACTOR, { pageDescription: null } as never),
        listIncidentHistory(ANONYMOUS_ACTOR, { limit: 50 }),
        listStatusFeedItems(ANONYMOUS_ACTOR, 50),
      ])
      return JSON.stringify({ snapshot, history, feed })
    }

    it('not while ongoing, not after it recovered, not by the notify sweep', async () => {
      await goDown(monitor, { rootCause: ROOT_CAUSE })
      await testDbSetDraft(monitor, DRAFT)
      expect(await publicText()).not.toMatch(/Zzq/)
      // Nor does the line move: the page shows it operational until Post.
      const snapshot = await getStatusPageSnapshot(ANONYMOUS_ACTOR, {
        pageDescription: null,
      } as never)
      expect(snapshot.topLevel.status).toBe('operational')
      expect(snapshot.ungroupedComponents.map((c) => c.status)).toEqual(['operational'])
      expect(await reconcileStatusNotifications()).toBe(0)
      await goUp(monitor)
      expect(await publicText()).not.toMatch(/Zzq/)
      expect(await incidents()).toEqual([])
      expect(await eventsOfType('status.incident_created')).toEqual([])
    })

    it('until it is posted (as a past incident)', async () => {
      const dt = await goDown(monitor, { rootCause: ROOT_CAUSE })
      await testDbSetDraft(monitor, DRAFT)
      await goUp(monitor)
      expect(await postDowntimeAsPastIncident(dt.id, person)).toMatchObject({ ok: true })
      const text = await publicText()
      expect(text).toContain(DRAFT)
      expect(text).not.toContain(ROOT_CAUSE)
    })
  })
})

async function testDbUpdateConfig(id: StatusComponentId, checkConfig: Record<string, unknown>) {
  const { statusComponents } = await import('@/lib/server/db')
  await testDb.update(statusComponents).set({ checkConfig }).where(eq(statusComponents.id, id))
}

async function testDbSetDraft(id: StatusComponentId, title: string) {
  const { statusMonitorDowntimes } = await import('@/lib/server/db')
  await testDb
    .update(statusMonitorDowntimes)
    .set({ draftTitle: title })
    .where(eq(statusMonitorDowntimes.componentId, id))
}
