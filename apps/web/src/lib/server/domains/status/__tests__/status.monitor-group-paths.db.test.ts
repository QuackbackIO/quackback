/**
 * A group's shared incident on the other paths that open or post a monitor's
 * outage, against real Postgres inside the fixture's always-rolled-back
 * transaction: a workflow's Post step, a Down that maintenance held back, an
 * Inbound alert monitor, and the reply planned for linked support
 * conversations. On each the group draft holds the time to post, and the
 * whole group posts as one incident.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusComponentGroupId, StatusComponentId } from '@quackback/ids'
import { testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  eq,
  statusComponentGroups,
  statusGroupDrafts,
  statusIncidents,
  statusMaintenanceWindows,
  statusMonitorDowntimes,
  statusMonitorState,
} from '@/lib/server/db'
import { postDowntimeUnattended } from '../status.monitor-requested-post'
import { snoozeDowntime } from '../status.monitor-post'
import { recordSourceVerdict } from '../status.monitor'
import { createMaintenanceWindow } from '../status.maintenance-windows'
import { runMaintenanceWindowSweep } from '../status.maintenance-occurrences'
import { canonicalTarget, incidentReply } from '../status.conversation-links'
import { INBOUND_SOURCE_ID, PUSH_EPOCH } from '../status.monitor-sources'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/events/scheduler', () => ({
  scheduleDispatch: vi.fn().mockResolvedValue(undefined),
  cancelScheduledDispatch: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/server/domains/settings/settings.status', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.status')>()),
  getStatusSettings: async () => ({ emailsDisabled: false, autoPostEmailsPerDay: 10 }),
}))
vi.mock('../status.subscription', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../status.subscription')>()),
  countActiveSubscribersForComponents: async (ids: string[]) => ids.length,
}))

import {
  MIN,
  URL_B,
  addMonitor,
  beginPostTest,
  deps,
  doubles,
  downtime,
  fixture,
  goDown,
  incidents,
  openDowntime,
  person,
  sweepAt,
  verdict,
} from './status-monitor-post-harness'

async function draftOf(downtimeId: string) {
  const dt = await downtime(downtimeId)
  expect(dt.groupDraftId).not.toBeNull()
  const [row] = await testDb
    .select()
    .from(statusGroupDrafts)
    .where(eq(statusGroupDrafts.id, dt.groupDraftId!))
  return row
}

describe.skipIf(!fixture.available)(
  "a group's shared incident on every path (real Postgres)",
  () => {
    let group: StatusComponentGroupId
    let a: StatusComponentId
    let b: StatusComponentId

    beforeEach(async () => {
      await beginPostTest()
      const [row] = await testDb
        .insert(statusComponentGroups)
        .values({ name: 'Payments' })
        .returning({ id: statusComponentGroups.id })
      group = row.id
      a = await addMonitor({ groupId: group, name: 'Checkout health', publicName: 'Checkout' })
      b = await addMonitor({
        groupId: group,
        name: 'Cards health',
        publicName: 'Cards',
        checkConfig: { url: URL_B },
      })
    })
    afterEach(() => fixture.rollback())
    afterAll(() => fixture.close())

    it("a workflow's Post on one monitor posts the whole group now, through the guard", async () => {
      const first = await goDown(a)
      const second = await goDown(b)
      // Confirm first: the draft would post minutes from now.
      expect((await draftOf(first.id)).postAt!.getTime()).toBeGreaterThan(Date.now() + MIN)

      expect(await postDowntimeUnattended(second.id, deps)).toBe('posted')
      const [incident] = await incidents()
      expect(incident).toBeDefined()
      for (const id of [first.id, second.id]) {
        const row = await downtime(id)
        expect(row.state).toBe('posted')
        expect(row.incidentId).toBe(incident.id)
        expect(row.postedBy).toBeNull()
      }
    })

    it('a source lost while the fresh checks ran holds the group back', async () => {
      const first = await goDown(a)
      await goDown(b)
      const losing = {
        ...deps,
        freshCheck: async () => {
          doubles.liveSources = new Set()
          return 'down' as const
        },
      }
      expect(await postDowntimeUnattended(first.id, losing)).toBe('blocked')
      expect(await incidents()).toEqual([])
      expect((await draftOf(first.id)).postBlockedReason).toBe('source_unavailable')
    })

    it("a person's Snooze on the group still ahead is kept: a workflow's Post waits for it", async () => {
      const first = await goDown(a)
      await goDown(b)
      const until = new Date(Date.now() + 60 * MIN)
      expect(await snoozeDowntime(first.id, person, until)).toEqual({ ok: true })
      expect(await postDowntimeUnattended(first.id, deps)).toBe('rescheduled')
      expect(await incidents()).toEqual([])
      expect((await draftOf(first.id)).postAt!.getTime()).toBe(until.getTime())
    })

    it("a Down maintenance held back joins the group's draft when the window ends", async () => {
      const first = await goDown(a)
      const start = new Date(Math.floor((Date.now() - 5 * MIN) / MIN) * MIN)
      const window = await createMaintenanceWindow(
        {
          title: 'Card network patching',
          message: '',
          componentIds: [b],
          postOnStatusPage: false,
          startsOn: start.toISOString().slice(0, 10),
          startTime: start.toISOString().slice(11, 16),
          timezone: 'UTC',
          durationMinutes: 30,
          repeat: 'none',
          repeatDays: [],
        },
        { principalId: null }
      )
      expect(await recordSourceVerdict(verdict(b, 'down'))).toMatchObject({ transition: null })

      // The window ends: its occurrence moves into the past.
      const ended = new Date(Math.floor((Date.now() - 31 * MIN) / MIN) * MIN)
      await testDb
        .update(statusMaintenanceWindows)
        .set({
          startsOn: ended.toISOString().slice(0, 10),
          startTime: ended.toISOString().slice(11, 16),
          occurrenceStartAt: ended,
          occurrenceEndAt: new Date(ended.getTime() + 30 * MIN),
        })
        .where(eq(statusMaintenanceWindows.id, window.id))
      expect(await runMaintenanceWindowSweep(new Date())).toMatchObject({ opened: 1 })

      const released = await openDowntime(b)
      expect(released.groupDraftId).toBe((await downtime(first.id)).groupDraftId)
      expect(released.postAt).toBeNull()
      expect((await draftOf(first.id)).postAt).not.toBeNull()
    })

    it('an Inbound alert monitor in the group posts while it is still alerting', async () => {
      const c = await addMonitor({
        groupId: group,
        name: 'Alerts',
        checkType: 'inbound',
        checkConfig: null,
        checkSources: null,
      })
      const first = await goDown(a)
      await testDb
        .insert(statusMonitorState)
        .values({ componentId: c, lastAlertAt: new Date(), lastAlertVerdict: 'down' })
        .onConflictDoUpdate({
          target: statusMonitorState.componentId,
          set: { lastAlertAt: new Date(), lastAlertVerdict: 'down' },
        })
      const alerting = await goDown(c, {
        sourceId: INBOUND_SOURCE_ID,
        epoch: PUSH_EPOCH,
        rootCause: 'Disk full',
        availability: { [INBOUND_SOURCE_ID]: { kind: 'push', ingestAlive: true } },
      })
      expect(alerting.groupDraftId).toBe((await downtime(first.id)).groupDraftId)

      const counts = await sweepAt((await draftOf(first.id)).postAt)
      expect(counts.posted).toBe(1)
      const row = await downtime(alerting.id)
      expect(row.state).toBe('posted')
      expect(row.postBlockedReason).toBeNull()
    })

    it("a reply planned on any monitor's Not posted incident is the group incident's once it posts", async () => {
      const first = await goDown(a)
      const second = await goDown(b)
      await testDb
        .update(statusMonitorDowntimes)
        .set({ conversationReply: 'Cards work again. Thanks for waiting.' })
        .where(eq(statusMonitorDowntimes.id, second.id))

      await sweepAt((await draftOf(first.id)).postAt)
      const [incident] = await incidents()
      expect(await canonicalTarget({ downtimeId: second.id })).toEqual({ incidentId: incident.id })
      const [row] = await testDb
        .select()
        .from(statusIncidents)
        .where(eq(statusIncidents.id, incident.id))
      expect((await incidentReply(row)).body).toBe('Cards work again. Thanks for waiting.')
    })
  }
)
