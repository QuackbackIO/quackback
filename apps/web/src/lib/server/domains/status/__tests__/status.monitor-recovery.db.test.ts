/**
 * What happens to a posted monitor incident afterwards, against real
 * Postgres inside the fixture's rolled-back transaction: auto-resolve on
 * recovery (and a person's update or edit taking it over), the reopen of an
 * incident that resolved minutes ago, and flap damping.
 *
 * The global `db` is the guarded fixture handle, so using it inside a
 * transaction (instead of the transaction handle) fails the test.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusComponentId } from '@quackback/ids'
import { testDb } from '@/lib/server/__tests__/db-test-fixture'
import { createId } from '@quackback/ids'
import { eq, settings, statusIncidents, statusMonitorDowntimes } from '@/lib/server/db'
import { postDowntime } from '../status.monitor-post'
import { ENGLISH_MONITOR_WORDS } from '../status.monitor-words'
import { FLAP_AUTO_POSTS } from '../status.monitor-escalation'
import { postIncidentUpdate, updateIncident } from '../status.service'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/events/scheduler', () => ({
  scheduleDispatch: vi.fn().mockResolvedValue(undefined),
  cancelScheduledDispatch: vi.fn().mockResolvedValue(undefined),
}))

import {
  MIN,
  URL_A,
  addMonitor,
  beginPostTest,
  component,
  doubles,
  downtime,
  eventsOfType,
  fixture,
  goDown,
  goUp,
  incidents,
  person,
  sweepAt,
  updatesOf,
} from './status-monitor-post-harness'

describe.skipIf(!fixture.available)('after a monitor incident posts (real Postgres)', () => {
  let monitor: StatusComponentId

  beforeEach(async () => {
    await beginPostTest()
    monitor = await addMonitor()
  })
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  describe("the workspace's main language", () => {
    it('drafts, posts and resolves in the main language, not in English', async () => {
      await testDb.insert(settings).values({
        id: createId('workspace'),
        name: 'Acme',
        slug: 'acme-words',
        createdAt: new Date(),
        languageConfig: JSON.stringify({ mainLanguage: 'de' }),
      })
      const dt = await goDown(monitor)
      expect((await downtime(dt.id)).draftTitle).toBe('Acme API ist ausgefallen')
      await sweepAt(dt.postAt)
      const [incident] = await incidents()
      expect(incident.title).toBe('Acme API ist ausgefallen')
      expect((await updatesOf(incident.id))[0].body).toContain('Wir untersuchen ein Problem')
      await goUp(monitor)
      expect((await updatesOf(incident.id)).at(-1)!.body).toBe(
        'Acme API funktioniert wieder normal. Diese Störung ist behoben.'
      )
    })
  })

  describe('auto-resolve', () => {
    it('resolves an unattended post on recovery and puts the line back', async () => {
      const dt = await goDown(monitor)
      await sweepAt(dt.postAt)
      const [incident] = await incidents()
      await goUp(monitor)

      const [resolved] = await incidents()
      expect(resolved.status).toBe('resolved')
      expect(resolved.resolvedAt).toBeInstanceOf(Date)
      const updates = await updatesOf(incident.id)
      expect(updates.at(-1)).toMatchObject({ status: 'resolved', createdBy: null })
      expect(updates.at(-1)!.body).toContain('Acme API is working normally again')
      // Open less than five minutes and posted by no person: no Resolved email.
      expect(updates.at(-1)!.notifiedAt).toBeNull()
      const comp = await component(monitor)
      expect(comp.publishedCheckState).toBe('up')
      expect(comp.status).toBe('operational')
      const up = await eventsOfType('status.monitor_up')
      expect(up.at(-1)!.payload).toMatchObject({ incidentId: incident.id, incidentResolved: true })
    })

    it('emails the Resolved update for an emailed unattended post open five minutes or more', async () => {
      const dt = await goDown(monitor)
      await sweepAt(dt.postAt)
      const [incident] = await incidents()
      await testDb
        .update(statusIncidents)
        .set({ startedAt: new Date(Date.now() - 20 * MIN) })
        .where(eq(statusIncidents.id, incident.id))
      await goUp(monitor)
      const updates = await updatesOf(incident.id)
      expect(updates.at(-1)!.notifiedAt).toBeInstanceOf(Date)
    })

    it("a person's update makes it theirs: recovery only tells the team", async () => {
      const dt = await goDown(monitor)
      await sweepAt(dt.postAt)
      const [incident] = await incidents()
      await postIncidentUpdate(
        incident.id,
        { status: 'identified', body: 'We found the cause.' },
        { principalId: person }
      )
      expect((await incidents())[0].autoResolve).toBe(false)

      await goUp(monitor)
      const [after] = await incidents()
      expect(after.status).toBe('identified')
      const up = await eventsOfType('status.monitor_up')
      expect(up.at(-1)!.payload).toMatchObject({ incidentId: incident.id, incidentResolved: false })
      // The check is Up, but the open incident still holds the line.
      const comp = await component(monitor)
      expect(comp.publishedCheckState).toBe('up')
      expect(comp.status).toBe('major_outage')
    })

    it("a person's edit makes it theirs; an autosave that changes nothing does not", async () => {
      const dt = await goDown(monitor)
      await sweepAt(dt.postAt)
      const [incident] = await incidents()
      await updateIncident(incident.id, { title: incident.title })
      expect((await incidents())[0].autoResolve).toBe(true)
      await updateIncident(incident.id, { title: 'Acme API errors' })
      expect((await incidents())[0].autoResolve).toBe(false)
      await goUp(monitor)
      expect((await incidents())[0].status).toBe('investigating')
    })

    it("a person's Post is never resolved automatically", async () => {
      const dt = await goDown(monitor)
      await postDowntime(dt.id, person)
      await goUp(monitor)
      expect((await incidents())[0].status).toBe('investigating')
    })
  })

  describe('resume', () => {
    it('a Down again minutes after an unposted recovery is confirmed afresh: its time and sources are the new ones', async () => {
      const first = await goDown(monitor)
      const old = new Date(Date.now() - 20 * MIN)
      await testDb
        .update(statusMonitorDowntimes)
        .set({ confirmedAt: old, confirmingSources: ['loc_gone'] })
        .where(eq(statusMonitorDowntimes.id, first.id))
      await goUp(monitor)
      const resumed = await goDown(monitor)
      expect(resumed.id).toBe(first.id)
      expect(resumed.confirmingSources).toEqual(['loc_a'])
      expect(resumed.confirmedAt!.getTime()).toBeGreaterThan(Date.now() - MIN)
      // The guard trusts the sources that confirmed it now.
      expect(await sweepAt(resumed.postAt)).toMatchObject({ posted: 1 })
    })
  })

  describe('reopen', () => {
    it('a person who edits the resolved incident before the new Down posts makes it a new incident', async () => {
      const first = await goDown(monitor)
      await sweepAt(first.postAt)
      const [incident] = await incidents()
      await goUp(monitor)
      await testDb
        .update(statusMonitorDowntimes)
        .set({ endedAt: new Date(Date.now() - 15 * MIN) })
        .where(eq(statusMonitorDowntimes.id, first.id))
      const second = await goDown(monitor)
      expect(second.reopenIncidentId).toBe(incident.id)
      // A person takes the resolved incident over: it is theirs now.
      await updateIncident(incident.id, { title: 'Acme API errors' })

      expect(await sweepAt(second.postAt)).toMatchObject({ posted: 1 })
      const rows = await incidents()
      expect(rows).toHaveLength(2)
      // The two rows can share a created_at, so find each by id.
      const reopened = rows.find((row) => row.id === incident.id)
      const fresh = rows.find((row) => row.id !== incident.id)
      expect(reopened).toMatchObject({ status: 'resolved' })
      expect((await downtime(second.id)).incidentId).toBe(fresh?.id)
    })

    it('a Down within 30 minutes of an automatic resolve reopens the same incident', async () => {
      const first = await goDown(monitor)
      await sweepAt(first.postAt)
      const [incident] = await incidents()
      await goUp(monitor)
      // Past the window that resumes a Not posted downtime: this is a new one.
      await testDb
        .update(statusMonitorDowntimes)
        .set({ endedAt: new Date(Date.now() - 15 * MIN) })
        .where(eq(statusMonitorDowntimes.id, first.id))

      const second = await goDown(monitor)
      expect(second.id).not.toBe(first.id)
      expect(second.reopenIncidentId).toBe(incident.id)
      expect(second.incidentId).toBeNull()

      expect(await sweepAt(second.postAt)).toMatchObject({ posted: 1 })
      const rows = await incidents()
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ id: incident.id, status: 'investigating', resolvedAt: null })
      const updates = await updatesOf(incident.id)
      expect(updates.at(-1)).toMatchObject({
        status: 'investigating',
        body: ENGLISH_MONITOR_WORDS.returned(),
      })
      expect(updates.at(-1)!.notifiedAt).toBeInstanceOf(Date)
      expect(await downtime(second.id)).toMatchObject({
        state: 'posted',
        incidentId: incident.id,
        autoEmailed: true,
      })
      expect((await component(monitor)).status).toBe('major_outage')
      const auto = await eventsOfType('status.monitor_auto_posted')
      expect(auto.at(-1)!.payload).toMatchObject({ reopened: true })
    })

    it('a reopen of an incident posted without the email does not email its return', async () => {
      doubles.emailCap = 0
      const first = await goDown(monitor)
      await sweepAt(first.postAt)
      const [incident] = await incidents()
      expect(incident.notifySubscribers).toBe(false)
      await goUp(monitor)
      await testDb
        .update(statusMonitorDowntimes)
        .set({ endedAt: new Date(Date.now() - 15 * MIN) })
        .where(eq(statusMonitorDowntimes.id, first.id))
      doubles.emailCap = 10
      const second = await goDown(monitor)
      expect(await sweepAt(second.postAt)).toMatchObject({ posted: 1 })
      const updates = await updatesOf(incident.id)
      expect(updates.at(-1)).toMatchObject({
        body: ENGLISH_MONITOR_WORDS.returned(),
        notifiedAt: null,
      })
      expect((await downtime(second.id)).autoEmailed).toBe(false)
      const auto = await eventsOfType('status.monitor_auto_posted')
      expect(auto.at(-1)!.payload).toMatchObject({ reopened: true, emailed: false })
    })

    it('a Down long after the resolve opens a new incident', async () => {
      const first = await goDown(monitor)
      await sweepAt(first.postAt)
      const [incident] = await incidents()
      await goUp(monitor)
      await testDb
        .update(statusIncidents)
        .set({ resolvedAt: new Date(Date.now() - 31 * MIN) })
        .where(eq(statusIncidents.id, incident.id))
      await testDb
        .update(statusMonitorDowntimes)
        .set({ endedAt: new Date(Date.now() - 31 * MIN) })
        .where(eq(statusMonitorDowntimes.id, first.id))
      const second = await goDown(monitor)
      expect(second.reopenIncidentId).toBeNull()
    })

    it('a reopen goes through the guard', async () => {
      const first = await goDown(monitor)
      await sweepAt(first.postAt)
      await goUp(monitor)
      await testDb
        .update(statusMonitorDowntimes)
        .set({ endedAt: new Date(Date.now() - 15 * MIN) })
        .where(eq(statusMonitorDowntimes.id, first.id))
      const second = await goDown(monitor)
      doubles.freshByUrl[URL_A] = 'up'
      expect(await sweepAt(second.postAt)).toMatchObject({ posted: 0, blocked: 1 })
      expect((await incidents())[0].status).toBe('resolved')
    })
  })

  describe('flap damping', () => {
    it(`switches Post automatically to Confirm first after ${FLAP_AUTO_POSTS} unattended posts in an hour`, async () => {
      monitor = await addMonitor({ publishMode: 'post_automatically' })
      for (let i = 0; i < FLAP_AUTO_POSTS; i++) {
        const dt = await goDown(monitor)
        expect(await sweepAt(dt.postAt)).toMatchObject({ posted: 1 })
        await goUp(monitor)
        // Past the resume window, so the next Down is a new downtime (a reopen).
        await testDb
          .update(statusMonitorDowntimes)
          .set({ endedAt: new Date(Date.now() - 11 * MIN) })
          .where(eq(statusMonitorDowntimes.id, dt.id))
        expect((await component(monitor)).publishMode).toBe(
          i < FLAP_AUTO_POSTS - 1 ? 'post_automatically' : 'confirm_first'
        )
      }
      const damped = await eventsOfType('status.monitor_flap_damped')
      expect(damped).toHaveLength(1)
      expect(damped[0].payload).toMatchObject({ autoPosts: FLAP_AUTO_POSTS, windowMinutes: 60 })
      // One incident, reopened each time.
      expect(await incidents()).toHaveLength(1)

      // The next Down waits for the escalation window.
      const next = await goDown(monitor)
      expect(next.postAt!.getTime()).toBeGreaterThan(next.confirmedAt!.getTime())
    })
  })
})
