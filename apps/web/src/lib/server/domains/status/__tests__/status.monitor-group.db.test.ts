/**
 * A group's shared incident against real Postgres, inside the fixture's
 * always-rolled-back transaction: which Downs attach to the group draft, its
 * posting time (earliest, under the strictest publish mode), Post, Snooze
 * and Not an outage for the whole group, the unattended post guard per
 * monitor, a monitor joining after the post, and recovery that resolves the
 * incident only once every monitor is Up.
 *
 * Two Downs racing to open the draft are in status.monitor-group-race.db.test.ts.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusComponentGroupId, StatusComponentId } from '@quackback/ids'
import { testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  asc,
  eq,
  inArray,
  statusComponentGroups,
  statusComponents,
  statusGroupDrafts,
  statusIncidentComponents,
  statusMonitorDowntimes,
} from '@/lib/server/db'
import {
  dismissDowntime,
  postDowntime,
  postDowntimeAsPastIncident,
  snoozeDowntime,
  undoDismissDowntime,
  updateDowntimeDraft,
} from '../status.monitor-post'
import { nextEscalationAt } from '../status.monitor-escalation'
import {
  countIncidentsNeedingAttention,
  getDowntimeIncident,
  listOpenNotPosted,
} from '../status.incident-admin'
import { getOverviewMonitors } from '../status.overview'
import { listStatusComponentGroupsWithComponents } from '../status.components'
import { loadMonitorAlert } from '../status.monitor-alert'
import { monitorAlertHeadline } from '@/lib/shared/status-monitor-alert'
import { MIN_HOLD_MS } from '../status.monitor-timing'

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
// One subscriber per monitor asked about, so a count over the group shows.
vi.mock('../status.subscription', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../status.subscription')>()),
  countActiveSubscribersForComponents: async (ids: string[]) => ids.length,
}))

import {
  MIN,
  URL_A,
  URL_B,
  addMonitor,
  beginPostTest,
  component,
  doubles,
  downtime,
  downtimesOf,
  eventsOfType,
  fixture,
  goDown,
  goUp,
  incidents,
  person,
  sweepAt,
  updatesOf,
} from './status-monitor-post-harness'

const URL_C = 'https://c.example.com/health'

async function addGroup(values: Partial<typeof statusComponentGroups.$inferInsert> = {}) {
  const [row] = await testDb
    .insert(statusComponentGroups)
    .values({ name: 'Payments', ...values })
    .returning({ id: statusComponentGroups.id })
  return row.id
}

async function drafts() {
  return testDb.select().from(statusGroupDrafts).orderBy(asc(statusGroupDrafts.createdAt))
}

async function draftOf(downtimeId: string) {
  const dt = await downtime(downtimeId)
  expect(dt.groupDraftId).not.toBeNull()
  const [row] = await testDb
    .select()
    .from(statusGroupDrafts)
    .where(eq(statusGroupDrafts.id, dt.groupDraftId!))
  return row
}

async function linksOf(incidentId: string) {
  return testDb
    .select()
    .from(statusIncidentComponents)
    .where(eq(statusIncidentComponents.incidentId, incidentId as never))
}

describe.skipIf(!fixture.available)("a group's shared incident (real Postgres)", () => {
  let group: StatusComponentGroupId
  let a: StatusComponentId
  let b: StatusComponentId

  beforeEach(async () => {
    await beginPostTest()
    group = await addGroup()
    a = await addMonitor({
      groupId: group,
      name: 'Checkout health',
      publicName: 'Checkout',
      checkConfig: { url: URL_A },
    })
    b = await addMonitor({
      groupId: group,
      name: 'Cards health',
      publicName: 'Cards',
      checkConfig: { url: URL_B },
    })
  })
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  describe('attaching', () => {
    it("the second Down in the group attaches to the first one's draft; neither downtime posts alone", async () => {
      const first = await goDown(a)
      const second = await goDown(b)
      expect(await drafts()).toHaveLength(1)
      expect(first.groupDraftId).toBe(second.groupDraftId)
      expect(first.postAt).toBeNull()
      expect(second.postAt).toBeNull()
      expect(first.draftTitle).toBeNull()
      const draft = await draftOf(first.id)
      expect(draft.postAt).not.toBeNull()
      expect(draft.closedAt).toBeNull()

      const [down2] = (await eventsOfType('status.monitor_down')).slice(-1)
      expect(down2.payload).toMatchObject({ groupDraftId: draft.id, joinedGroup: true })
      expect(await nextEscalationAt()).toEqual(draft.postAt)
    })

    it('monitors outside a group, in a group that shares nothing, or hidden keep incidents of their own', async () => {
      const quiet = await addGroup({ name: 'Internal', shareIncident: false })
      const solo = await addMonitor({ checkConfig: { url: URL_C } })
      const inQuiet = await addMonitor({ groupId: quiet, checkConfig: { url: URL_C } })
      const hidden = await addMonitor({
        groupId: group,
        visibility: 'hidden',
        checkConfig: { url: URL_C },
      })
      for (const id of [solo, inQuiet, hidden]) {
        const dt = await goDown(id)
        expect(dt.groupDraftId).toBeNull()
        expect(dt.postAt).not.toBeNull()
      }
      expect(await drafts()).toHaveLength(0)
    })

    it('the earliest posting time wins', async () => {
      await testDb
        .update(statusComponents)
        .set({ escalationMinutes: 30 })
        .where(eq(statusComponents.id, a))
      const first = await goDown(a)
      const late = (await draftOf(first.id)).postAt!
      await goDown(b)
      const draft = await draftOf(first.id)
      // b's 10 minute window is shorter than a's 30.
      expect(draft.postAt!.getTime()).toBeLessThan(late.getTime())
      expect(draft.postAt!.getTime() - Date.now()).toBeLessThan(10 * MIN)
    })

    it('the strictest publish mode wins: a Post automatically monitor never hurries a Confirm first group', async () => {
      await testDb
        .update(statusComponents)
        .set({ publishMode: 'post_automatically' })
        .where(eq(statusComponents.id, b))
      const first = await goDown(a)
      await goDown(b)
      const draft = await draftOf(first.id)
      // Confirm first: the escalation window, not b's confirmation.
      expect(draft.postAt!.getTime() - Date.now()).toBeGreaterThan(MIN_HOLD_MS - MIN)
    })

    it('a group of Post automatically monitors is due at once', async () => {
      await testDb
        .update(statusComponents)
        .set({ publishMode: 'post_automatically' })
        .where(eq(statusComponents.id, a))
      const first = await goDown(a)
      expect((await draftOf(first.id)).postAt!.getTime()).toBeLessThanOrEqual(Date.now())
    })

    it('a Snooze stays when another monitor joins', async () => {
      const first = await goDown(a)
      const until = new Date(Date.now() + 60 * MIN)
      expect(await snoozeDowntime(first.id, person, until)).toEqual({ ok: true })
      await goDown(b)
      const draft = await draftOf(first.id)
      expect(draft.postAt).toEqual(until)
      expect(draft.snoozedBy).toBe(person)
    })
  })

  describe('a monitor that changed group since its last downtime', () => {
    async function moveTo(id: StatusComponentId, groupId: StatusComponentGroupId | null) {
      await testDb.update(statusComponents).set({ groupId }).where(eq(statusComponents.id, id))
    }

    it('moved into a group, joins the incident of a monitor already down there', async () => {
      const solo = await addMonitor({ checkConfig: { url: URL_C } })
      const old = await goDown(solo, { rootCause: 'DB on fire' })
      expect(old.groupDraftId).toBeNull()
      await goUp(solo)
      await moveTo(solo, group)

      const first = await goDown(a)
      const joined = await goDown(solo, { rootCause: 'Load balancer down' })
      expect(joined.id).not.toBe(old.id)
      expect(joined.groupDraftId).toBe(first.groupDraftId)
      expect(joined.rootCause).toBe('Load balancer down')
      expect((await downtime(old.id)).endedAt).not.toBeNull()
      expect(await drafts()).toHaveLength(1)
      const [down] = (await eventsOfType('status.monitor_down')).slice(-1)
      expect(down.payload).toMatchObject({ resumed: false, joinedGroup: true })
    })

    it("moved into a group and down first, opens the group's incident for the next one", async () => {
      const solo = await addMonitor({ checkConfig: { url: URL_C } })
      const old = await goDown(solo)
      await goUp(solo)
      await moveTo(solo, group)

      const opened = await goDown(solo)
      expect(opened.id).not.toBe(old.id)
      expect(opened.groupDraftId).not.toBeNull()
      expect((await goDown(a)).groupDraftId).toBe(opened.groupDraftId)
    })

    it("moved to another group, joins the new group's incident, not the old one's", async () => {
      const other = await addGroup({ name: 'Search' })
      const c = await addMonitor({ groupId: other, checkConfig: { url: URL_C } })
      const d = await addMonitor({ groupId: other, checkConfig: { url: URL_C } })
      const oldFirst = await goDown(d)
      const old = await goDown(c)
      expect(old.groupDraftId).toBe(oldFirst.groupDraftId)
      await goUp(c)
      await moveTo(c, group)

      const first = await goDown(a)
      const joined = await goDown(c)
      expect(joined.id).not.toBe(old.id)
      expect(joined.groupDraftId).toBe(first.groupDraftId)
      expect(joined.groupDraftId).not.toBe(oldFirst.groupDraftId)
    })

    it('with a downtime from before groups were recorded on it, goes Down afresh once, then resumes as usual', async () => {
      const first = await goDown(a)
      const old = await goDown(b)
      await goUp(b)
      await testDb
        .update(statusMonitorDowntimes)
        .set({ groupId: null })
        .where(eq(statusMonitorDowntimes.id, old.id))

      const fresh = await goDown(b)
      expect(fresh.id).not.toBe(old.id)
      expect(fresh.groupId).toBe(group)
      expect(fresh.groupDraftId).toBe(first.groupDraftId)
      await goUp(b)
      expect((await goDown(b)).id).toBe(fresh.id)
      expect(await drafts()).toHaveLength(1)
    })

    it('moved out of its group, gets a time to post of its own', async () => {
      await goDown(a)
      const old = await goDown(b)
      await goUp(b)
      await moveTo(b, null)

      const own = await goDown(b)
      expect(own.id).not.toBe(old.id)
      expect(own.groupDraftId).toBeNull()
      expect(own.postAt).not.toBeNull()
    })
  })

  describe("a person's actions apply to the whole group", () => {
    it('one Post posts every monitor in one incident', async () => {
      const first = await goDown(a)
      const second = await goDown(b)
      const result = await postDowntime(second.id, person)
      expect(result).toMatchObject({ ok: true })
      const all = await incidents()
      expect(all).toHaveLength(1)
      expect(all[0].title).toBe('Payments is down')
      const links = await linksOf(all[0].id)
      expect(links.map((l) => l.componentId).sort()).toEqual([a, b].sort())
      expect(links.every((l) => l.componentStatus === 'major_outage')).toBe(true)
      const [update] = await updatesOf(all[0].id)
      expect(update.body).toContain('Checkout and Cards')
      for (const id of [first.id, second.id]) {
        expect(await downtime(id)).toMatchObject({
          state: 'posted',
          incidentId: all[0].id,
          postedBy: person,
        })
      }
      expect((await component(a)).status).toBe('major_outage')
      expect((await component(b)).status).toBe('major_outage')
      expect((await draftOf(first.id)).incidentId).toBe(all[0].id)
      // A second click posts nothing more.
      expect(await postDowntime(first.id, person)).toMatchObject({ code: 'ALREADY_POSTED' })
      expect(await eventsOfType('status.monitor_posted')).toHaveLength(1)
    })

    it('the edited draft words are posted', async () => {
      const first = await goDown(a)
      await goDown(b)
      await updateDowntimeDraft(first.id, { title: 'Payments trouble', body: 'Looking into it.' })
      await postDowntime(first.id, person)
      const [incident] = await incidents()
      expect(incident.title).toBe('Payments trouble')
      expect((await updatesOf(incident.id))[0].body).toBe('Looking into it.')
    })

    it('Not an outage dismisses every monitor; the next Down opens a new draft', async () => {
      const first = await goDown(a)
      const second = await goDown(b)
      expect(await dismissDowntime(first.id, person)).toEqual({ ok: true })
      expect((await downtime(first.id)).state).toBe('dismissed')
      expect((await downtime(second.id)).state).toBe('dismissed')
      expect((await draftOf(first.id)).closedAt).not.toBeNull()
      expect(await nextEscalationAt()).toBeNull()

      const c = await addMonitor({ groupId: group, checkConfig: { url: URL_C } })
      const third = await goDown(c)
      expect(third.groupDraftId).not.toBe(first.groupDraftId)
      expect(await drafts()).toHaveLength(2)

      // Undo puts both back, into the group's live draft, after the hold.
      expect(await undoDismissDowntime(second.id)).toEqual({ ok: true })
      expect((await downtime(first.id)).state).toBe('not_posted')
      expect((await downtime(first.id)).groupDraftId).toBe(third.groupDraftId)
      const live = await draftOf(third.id)
      expect(live.postAt!.getTime()).toBeGreaterThanOrEqual(Date.now() + MIN_HOLD_MS - MIN)
    })

    it('Post as past incident waits until every monitor recovered', async () => {
      const first = await goDown(a)
      await goDown(b)
      await goUp(a)
      expect(await postDowntimeAsPastIncident(first.id, person)).toMatchObject({
        code: 'NOT_RECOVERED',
      })
      await goUp(b)
      const result = await postDowntimeAsPastIncident(first.id, person)
      expect(result).toMatchObject({ ok: true })
      const [incident] = await incidents()
      expect(incident.status).toBe('resolved')
      expect((await linksOf(incident.id)).map((l) => l.componentId).sort()).toEqual([a, b].sort())
      expect((await component(a)).status).toBe('operational')
    })
  })

  describe('the unattended post guard checks each monitor', () => {
    it('posts once for the group when it is due', async () => {
      const first = await goDown(a)
      await goDown(b)
      const counts = await sweepAt((await draftOf(first.id)).postAt)
      expect(counts.posted).toBe(1)
      const [incident] = await incidents()
      expect(incident.autoResolve).toBe(true)
      expect(await linksOf(incident.id)).toHaveLength(2)
      const auto = await eventsOfType('status.monitor_auto_posted')
      expect(auto).toHaveLength(1)
      expect(auto[0].payload).toMatchObject({ componentIds: [a, b] })
      // Counted once against the email cap.
      const rows = [...(await downtimesOf(a)), ...(await downtimesOf(b))]
      expect(rows.filter((r) => r.autoEmailed)).toHaveLength(1)
    })

    it('posts the monitors still failing, and leaves the rest Not posted, the recovered ones for a person', async () => {
      const c = await addMonitor({
        groupId: group,
        name: 'Refunds health',
        publicName: 'Refunds',
        checkConfig: { url: URL_C },
      })
      const first = await goDown(a)
      await goDown(b)
      const third = await goDown(c)
      // Cards recovered before the post; Refunds' fresh check passes.
      const second = await downtime((await downtimesOf(b))[0].id)
      await goUp(b)
      doubles.freshByUrl[URL_C] = 'up'
      const counts = await sweepAt((await draftOf(first.id)).postAt)
      expect(counts.posted).toBe(1)
      const [incident] = await incidents()
      expect(incident.title).toBe('Checkout is down')
      // Dated from the monitor that posted, not the earlier one nobody verified.
      expect(incident.startedAt.getTime()).toBe(first.startedAt.getTime())
      expect((await linksOf(incident.id)).map((l) => l.componentId)).toEqual([a])
      const [update] = await updatesOf(incident.id)
      // Cards never passed the guard: not named, and left Not posted on its
      // own for a person to post as a past incident or dismiss.
      expect(update.body).not.toContain('Cards')
      expect(update.body).not.toContain('Refunds')
      expect(await downtime(second.id)).toMatchObject({ state: 'not_posted', groupDraftId: null })
      expect(await postDowntimeAsPastIncident(second.id, person)).toMatchObject({ ok: true })
      expect((await downtime(third.id)).state).toBe('not_posted')
      expect((await component(c)).status).toBe('operational')
      // Held for its own reason, and the team is told once.
      expect((await draftOf(first.id)).postBlockedReason).toBe('check_passed')

      // Next tick Refunds still fails: it joins the open incident.
      doubles.freshByUrl[URL_C] = 'down'
      const again = await sweepAt((await draftOf(first.id)).postAt, 61_000)
      expect(again.posted).toBe(1)
      expect((await linksOf(incident.id)).map((l) => l.componentId).sort()).toEqual([a, c].sort())
      const updates = await updatesOf(incident.id)
      expect(updates.at(-1)!.body).toBe('This also affects Refunds.')
      expect((await downtime(third.id)).state).toBe('posted')
      expect((await component(c)).status).toBe('major_outage')
      expect((await draftOf(first.id)).postAt).toBeNull()
    })

    it('a recovered monitor left out of the post that fails again gets a time to post of its own', async () => {
      const first = await goDown(a)
      const second = await goDown(b)
      await goUp(b)
      await sweepAt((await draftOf(first.id)).postAt)
      expect((await downtime(second.id)).groupDraftId).toBeNull()
      const resumed = await goDown(b)
      expect(resumed.id).toBe(second.id)
      expect(resumed.postAt).not.toBeNull()
    })

    it('holds the group back when no monitor passes', async () => {
      const first = await goDown(a)
      await goDown(b)
      doubles.freshByUrl = { [URL_A]: 'up', [URL_B]: 'not_checked' }
      const counts = await sweepAt((await draftOf(first.id)).postAt)
      expect(counts.blocked).toBe(1)
      expect(await incidents()).toHaveLength(0)
      expect(await eventsOfType('status.monitor_post_blocked')).toHaveLength(1)
      // Retried next minute, told once.
      await sweepAt((await draftOf(first.id)).postAt, 61_000)
      expect(await eventsOfType('status.monitor_post_blocked')).toHaveLength(1)
    })

    it('a monitor never Up does not hold the group for good while another may still pass', async () => {
      await testDb
        .update(statusComponents)
        .set({ firstUpAt: null })
        .where(eq(statusComponents.id, a))
      const first = await goDown(a)
      const second = await goDown(b)
      doubles.freshByUrl[URL_B] = 'not_checked'
      expect((await sweepAt((await draftOf(first.id)).postAt)).blocked).toBe(1)
      expect((await draftOf(first.id)).postBlockedReason).toBe('not_checked')
      expect(await nextEscalationAt()).not.toBeNull()

      doubles.freshByUrl[URL_B] = 'down'
      expect((await sweepAt((await draftOf(first.id)).postAt, 61_000)).posted).toBe(1)
      expect((await downtime(second.id)).state).toBe('posted')
      expect((await downtime(first.id)).state).toBe('not_posted')
    })

    it('a monitor never Up since it was set up does not post, while the others do', async () => {
      await testDb
        .update(statusComponents)
        .set({ firstUpAt: null })
        .where(eq(statusComponents.id, b))
      const first = await goDown(a)
      const second = await goDown(b)
      await sweepAt((await draftOf(first.id)).postAt)
      const [incident] = await incidents()
      expect((await linksOf(incident.id)).map((l) => l.componentId)).toEqual([a])
      expect((await downtime(second.id)).state).toBe('not_posted')
      // Held for good: the sweep stops retrying it.
      expect((await draftOf(first.id)).postBlockedReason).toBe('never_up')
      expect(await nextEscalationAt()).toBeNull()
      // A person can still add it.
      expect(await postDowntime(second.id, person)).toMatchObject({
        ok: true,
        incidentId: incident.id,
      })
      expect(await linksOf(incident.id)).toHaveLength(2)
    })

    it('a group incident whose monitors were never Up cannot be snoozed while its first hold runs', async () => {
      await testDb
        .update(statusComponents)
        .set({ firstUpAt: null })
        .where(inArray(statusComponents.id, [a, b]))
      const first = await goDown(a)
      await goDown(b)
      const before = await draftOf(first.id)
      expect(before.postBlockedReason).toBeNull()

      expect(await snoozeDowntime(first.id, person, new Date(Date.now() + 30 * MIN))).toMatchObject(
        { ok: false, code: 'HELD', reason: 'never_up' }
      )
      const after = await draftOf(first.id)
      expect(after.postAt).toEqual(before.postAt)
      expect(after.snoozedUntil).toBeNull()
    })

    it('a group incident with one monitor that can still post may be snoozed', async () => {
      await testDb
        .update(statusComponents)
        .set({ firstUpAt: null })
        .where(eq(statusComponents.id, b))
      const first = await goDown(a)
      await goDown(b)
      const until = new Date(Date.now() + 30 * MIN)
      expect(await snoozeDowntime(first.id, person, until)).toEqual({ ok: true })
      expect((await draftOf(first.id)).snoozedUntil).toEqual(until)
    })

    it('Snooze is refused from a monitor hidden since it joined, as Post is', async () => {
      const first = await goDown(a)
      await goDown(b)
      await testDb
        .update(statusComponents)
        .set({ visibility: 'hidden' })
        .where(eq(statusComponents.id, a))
      expect(await snoozeDowntime(first.id, person, new Date(Date.now() + 30 * MIN))).toMatchObject(
        { ok: false, code: 'HIDDEN' }
      )
      expect((await draftOf(first.id)).snoozedUntil).toBeNull()
    })

    it('undo of Not an outage keeps the hold of a group incident that only a person clears', async () => {
      await testDb
        .update(statusComponents)
        .set({ firstUpAt: null })
        .where(inArray(statusComponents.id, [a, b]))
      const first = await goDown(a)
      await goDown(b)
      await sweepAt((await draftOf(first.id)).postAt)
      expect((await draftOf(first.id)).postBlockedReason).toBe('never_up')
      expect(await dismissDowntime(first.id, person)).toEqual({ ok: true })

      expect(await undoDismissDowntime(first.id)).toEqual({ ok: true })
      expect((await draftOf(first.id)).postBlockedReason).toBe('never_up')
      expect(await nextEscalationAt()).toBeNull()
    })

    it('a group incident held until a person acts cannot be snoozed, and keeps its hold', async () => {
      await testDb
        .update(statusComponents)
        .set({ firstUpAt: null })
        .where(eq(statusComponents.id, b))
      const first = await goDown(a)
      const second = await goDown(b)
      await sweepAt((await draftOf(first.id)).postAt)
      const held = await draftOf(second.id)
      expect(held.postBlockedReason).toBe('never_up')

      expect(
        await snoozeDowntime(second.id, person, new Date(Date.now() + 30 * MIN))
      ).toMatchObject({ ok: false, code: 'HELD', reason: 'never_up' })
      const after = await draftOf(second.id)
      expect(after.postBlockedReason).toBe('never_up')
      expect(after.postAt).toEqual(held.postAt)
      expect(after.snoozedUntil).toBeNull()
      expect(await nextEscalationAt()).toBeNull()
    })
  })

  describe('after the post', () => {
    it('resolves once every posted monitor is Up, whatever the Not posted ones do', async () => {
      const first = await goDown(a)
      const second = await goDown(b)
      doubles.freshByUrl[URL_B] = 'up'
      await sweepAt((await draftOf(first.id)).postAt)
      const [incident] = await incidents()
      expect((await linksOf(incident.id)).map((l) => l.componentId)).toEqual([a])
      expect((await downtime(second.id)).state).toBe('not_posted')

      await goUp(a)
      expect((await incidents())[0].status).toBe('resolved')
    })

    async function postBoth() {
      const first = await goDown(a)
      await goDown(b)
      await sweepAt((await draftOf(first.id)).postAt)
      const [incident] = await incidents()
      return { first, incident }
    }

    it('resolves only once every monitor is Up; one back already shows Operational', async () => {
      const { incident } = await postBoth()
      await goUp(a)
      expect((await incidents())[0].status).toBe('investigating')
      const links = await linksOf(incident.id)
      expect(links.find((l) => l.componentId === a)!.componentStatus).toBe('operational')
      expect((await component(a)).status).toBe('operational')
      expect((await component(b)).status).toBe('major_outage')

      await goUp(b)
      const [resolved] = await incidents()
      expect(resolved.status).toBe('resolved')
      expect((await updatesOf(resolved.id)).at(-1)!.body).toContain('Checkout and Cards')
      expect((await component(b)).status).toBe('operational')
    })

    it('a monitor going Down later joins the open incident through the guard, once', async () => {
      const { first, incident } = await postBoth()
      const c = await addMonitor({
        groupId: group,
        name: 'Refunds health',
        publicName: 'Refunds',
        checkConfig: { url: URL_C },
      })
      doubles.freshByUrl[URL_C] = 'down'
      const joiner = await goDown(c)
      expect(joiner.groupDraftId).toBe(first.groupDraftId)
      expect(await incidents()).toHaveLength(1)
      await sweepAt(new Date())
      expect((await downtime(joiner.id)).state).toBe('posted')
      const also = (await updatesOf(incident.id)).filter((u) => u.body.includes('also affects'))
      expect(also).toHaveLength(1)

      // It recovers and fails again: shown Down again, not announced twice.
      await goUp(c)
      expect((await linksOf(incident.id)).find((l) => l.componentId === c)!.componentStatus).toBe(
        'operational'
      )
      await goDown(c)
      await sweepAt(new Date())
      expect(
        (await updatesOf(incident.id)).filter((u) => u.body.includes('also affects'))
      ).toHaveLength(1)
      expect((await linksOf(incident.id)).find((l) => l.componentId === c)!.componentStatus).toBe(
        'major_outage'
      )
      expect(await incidents()).toHaveLength(1)
    })

    it('after the incident resolved, a Down opens a new draft that reopens it', async () => {
      const { first, incident } = await postBoth()
      await goUp(a)
      await goUp(b)
      expect((await incidents())[0].status).toBe('resolved')
      const again = await goDown(a)
      expect(again.groupDraftId).not.toBe(first.groupDraftId)
      const draft = await draftOf(again.id)
      expect(draft.reopenIncidentId).toBe(incident.id)
      await sweepAt(draft.postAt)
      expect(await incidents()).toHaveLength(1)
      expect((await incidents())[0].status).toBe('investigating')
    })
  })

  describe('what the team sees', () => {
    it('Open, the menu badge, the incident page and the Overview show the group as one item', async () => {
      const first = await goDown(a)
      const second = await goDown(b)
      const draft = await draftOf(first.id)

      const { items } = await listOpenNotPosted()
      expect(items).toHaveLength(1)
      expect(items[0]).toMatchObject({
        id: first.id,
        postAt: draft.postAt!.toISOString(),
        // A Post emails subscribers of either monitor.
        subscriberCount: 2,
      })
      expect(items[0].group).toMatchObject({ draftId: draft.id, name: 'Payments' })
      expect(items[0].group!.monitors.map((m) => m.monitorName)).toEqual([
        'Checkout health',
        'Cards health',
      ])
      expect(await countIncidentsNeedingAttention()).toBe(1)

      const page = await getDowntimeIncident(second.id, { canManage: true })
      expect(page).toMatchObject({
        draftTitle: 'Payments is down',
        postAt: draft.postAt!.toISOString(),
      })
      expect(page!.draftBody).toContain('Checkout and Cards')

      const [payments] = await listStatusComponentGroupsWithComponents()
      const { decisions } = await getOverviewMonitors(payments.components)
      expect(decisions).toHaveLength(1)
      expect(decisions[0]).toMatchObject({
        downtimeId: first.id,
        monitors: ['Checkout health', 'Cards health'],
        postAt: draft.postAt!.toISOString(),
      })
      expect(decisions[0].preview).toMatchObject({ title: 'Payments is down', reopens: false })
    })

    it("the second monitor's Down alert is a follow-up with the group's post time", async () => {
      await goDown(a)
      const second = await goDown(b)
      const [, event] = await eventsOfType('status.monitor_down')
      const alert = await loadMonitorAlert({ type: 'status.monitor_down', data: event.payload })
      expect(alert).toMatchObject({
        alsoDown: true,
        group: 'Payments',
        downtimeId: second.id,
        postAt: (await draftOf(second.id)).postAt!.toISOString(),
        ifPosted: { title: 'Payments is down' },
      })
      expect(monitorAlertHeadline(alert!)).toBe('Also down: Cards health')
    })
  })
})
