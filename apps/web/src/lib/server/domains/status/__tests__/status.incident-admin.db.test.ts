/**
 * The Incidents screens' reads against real Postgres, inside the fixture's
 * always-rolled-back transaction: the Not posted incidents waiting for a
 * decision (hidden monitors left out, N from the subscriber pool and the
 * email switch), History's union of posted incidents and Not posted
 * downtimes with its filters, search and cursor, the check sample by
 * permission, and the draft edit that leaves the clock alone.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusComponentId, StatusMonitorDowntimeId } from '@quackback/ids'
import { testDb } from '@/lib/server/__tests__/db-test-fixture'
import { eq, principal, statusMonitorDowntimes } from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/events/scheduler', () => ({
  scheduleDispatch: vi.fn().mockResolvedValue(undefined),
  cancelScheduledDispatch: vi.fn().mockResolvedValue(undefined),
}))
const settings = vi.hoisted(() => ({ emailsDisabled: false }))
vi.mock('@/lib/server/domains/settings/settings.status', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/server/domains/settings/settings.status')>()
  return {
    ...actual,
    // Only the email switch is read here.
    getStatusSettings: async () => ({ emailsDisabled: settings.emailsDisabled }),
  }
})
const subscribers = vi.hoisted(() => ({ count: 3 }))
vi.mock('../status.subscription', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../status.subscription')>()),
  countActiveSubscribersForComponents: async () => subscribers.count,
}))

import {
  countIncidentsNeedingAttention,
  getDowntimeIncident,
  listOpenNotPosted,
} from '../status.incident-admin'
import {
  compareHistory,
  decodeHistoryCursor,
  listIncidentHistory,
} from '../status.incident-history'
import { postDowntime, updateDowntimeDraft } from '../status.monitor-post'
import {
  MIN,
  addMonitor,
  beginPostTest,
  downtime,
  fixture,
  goDown,
  person,
} from './status-monitor-post-harness'

const ago = (ms: number) => new Date(Date.now() - ms)

async function settledDowntime(
  componentId: StatusComponentId,
  values: Partial<typeof statusMonitorDowntimes.$inferInsert>
) {
  const [row] = await testDb
    .insert(statusMonitorDowntimes)
    .values({
      componentId,
      startedAt: ago(60 * MIN),
      confirmedAt: ago(59 * MIN),
      endedAt: ago(40 * MIN),
      endReason: 'recovered',
      rootCause: 'HTTP 503',
      ...values,
    })
    .returning({ id: statusMonitorDowntimes.id })
  return row.id
}

describe.skipIf(!fixture.available)('incident admin reads (real Postgres)', () => {
  beforeEach(async () => {
    await beginPostTest()
    settings.emailsDisabled = false
    subscribers.count = 3
  })
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  it('lists ongoing Not posted incidents with N, leaving out hidden monitors and posted ones', async () => {
    const api = await addMonitor({ name: 'Checkout API health', publicName: 'Checkout API' })
    const hidden = await addMonitor({ name: 'Internal', visibility: 'hidden' })
    const posted = await addMonitor({ name: 'Posted one' })
    const open = await goDown(api)
    await goDown(hidden)
    const toPost = await goDown(posted)
    expect(await postDowntime(toPost.id, person)).toMatchObject({ ok: true })
    await settledDowntime(api, { startedAt: ago(2 * 86_400_000), endedAt: ago(86_400_000) })
    await settledDowntime(api, { startedAt: ago(9 * 86_400_000), endedAt: ago(8 * 86_400_000) })

    const { items, notPostedLast7d } = await listOpenNotPosted()
    const mine = items.filter((i) => [api, hidden, posted].includes(i.componentId))
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatchObject({
      id: open.id,
      monitorName: 'Checkout API health',
      publicName: 'Checkout API',
      state: 'not_posted',
      rootCause: 'HTTP 503',
      publishMode: 'confirm_first',
      downStatus: 'major_outage',
      subscriberCount: 3,
    })
    expect(mine[0].postAt).not.toBeNull()
    expect(notPostedLast7d).toBeGreaterThanOrEqual(1)

    // Emails switched off: nobody would be emailed.
    settings.emailsDisabled = true
    const off = await listOpenNotPosted()
    expect(off.items.find((i) => i.id === open.id)?.subscriberCount).toBe(0)

    // The badge counts the Not posted one and the posted one still open.
    const before = await countIncidentsNeedingAttention()
    expect(before).toBeGreaterThanOrEqual(2)
  })

  it('shows a monitor never Up as held for a person before its deadline, on the list and its page', async () => {
    const never = await addMonitor({ name: 'Never Up health', firstUpAt: null })
    const open = await goDown(never)
    expect((await downtime(open.id)).postBlockedReason).toBeNull()

    const { items } = await listOpenNotPosted()
    expect(items.find((i) => i.id === open.id)?.postBlockedReason).toBe('never_up')
    const page = await getDowntimeIncident(open.id, { canManage: true })
    expect(page?.postBlockedReason).toBe('never_up')
  })

  it('History merges posted incidents and Not posted downtimes newest first, with filters and search', async () => {
    const marker = `hist-${Date.now()}`
    const api = await addMonitor({ name: `${marker} Checkout API health` })
    const web = await addMonitor({ name: `${marker} Web app` })
    const recovered = await settledDowntime(api, {
      startedAt: ago(30 * MIN),
      endedAt: ago(20 * MIN),
      snoozedBy: person,
      snoozedUntil: ago(25 * MIN),
    })
    const dismissed = await settledDowntime(web, {
      startedAt: ago(90 * MIN),
      endedAt: ago(80 * MIN),
      state: 'dismissed',
      dismissedBy: person,
      dismissedAt: ago(85 * MIN),
    })
    // Posted: shows as its incident, never as a downtime row too.
    const live = await goDown(web)
    const post = await postDowntime(live.id, person)
    if (!post.ok) throw new Error(post.code)
    await testDb.update(principal).set({ displayName: 'Marco' }).where(eq(principal.id, person))

    const all = await listIncidentHistory({ search: marker })
    expect(all.items.map((i) => (i.type === 'incident' ? i.incident.id : i.downtime.id))).toEqual([
      recovered,
      dismissed,
    ])
    const first = all.items[0]
    expect(first.type === 'downtime' && first.downtime).toMatchObject({
      monitorName: `${marker} Checkout API health`,
      endReason: 'recovered',
      snoozedByName: 'Marco',
    })
    const second = all.items[1]
    expect(second.type === 'downtime' && second.downtime).toMatchObject({
      state: 'dismissed',
      dismissedByName: 'Marco',
    })

    // The posted incident is found by its title, under Posted, not Not posted.
    const title = (await listIncidentHistory({ filter: 'posted' })).items.find(
      (i) => i.type === 'incident' && i.incident.id === post.incidentId
    )
    expect(title).toBeDefined()
    expect(
      (await listIncidentHistory({ filter: 'not_posted' })).items.some(
        (i) => i.type === 'downtime' && i.downtime.id === live.id
      )
    ).toBe(false)

    // Date range.
    const recent = await listIncidentHistory({ search: marker, from: ago(60 * MIN) })
    expect(recent.items).toHaveLength(1)

    // One per page, by cursor, without repeats.
    const page1 = await listIncidentHistory({ search: marker, limit: 1 })
    expect(page1.hasMore).toBe(true)
    const page2 = await listIncidentHistory({ search: marker, limit: 1, cursor: page1.nextCursor! })
    expect(page2.items).toHaveLength(1)
    expect(page2.items[0]).not.toEqual(page1.items[0])
    expect(page2.hasMore).toBe(false)
  })

  it('orders ties incident first and reads back its own cursor', () => {
    const at = Date.now()
    expect(
      [
        { at, type: 'downtime' as const, id: 'b' },
        { at, type: 'incident' as const, id: 'a' },
        { at: at + 1, type: 'downtime' as const, id: 'c' },
      ].sort(compareHistory)
    ).toEqual([
      { at: at + 1, type: 'downtime', id: 'c' },
      { at, type: 'incident', id: 'a' },
      { at, type: 'downtime', id: 'b' },
    ])
    expect(decodeHistoryCursor('nope')).toBeNull()
  })

  it('shows the full check sample only to people who manage the status page', async () => {
    const api = await addMonitor()
    const id = await settledDowntime(api, {
      sample: {
        method: 'GET',
        url: 'https://api.example.com/v1/health',
        statusLine: 'HTTP/2 503',
        bodyExcerpt: '{"error":"upstream unavailable"}',
      },
    })
    const manager = await getDowntimeIncident(id as StatusMonitorDowntimeId, { canManage: true })
    expect(manager?.sample).toMatchObject({ url: 'https://api.example.com/v1/health' })
    const publisher = await getDowntimeIncident(id as StatusMonitorDowntimeId, {
      canManage: false,
    })
    expect(publisher?.sample).toEqual({ method: 'GET', url: '', statusLine: 'HTTP/2 503' })
  })

  it('a hidden monitor incident does not open', async () => {
    const hidden = await addMonitor({ visibility: 'hidden' })
    const id = await settledDowntime(hidden, {})
    expect(await getDowntimeIncident(id as StatusMonitorDowntimeId, { canManage: true })).toBeNull()
  })

  it('editing the draft keeps the posting time; Post uses the edit; editing after Post is refused', async () => {
    const api = await addMonitor()
    const dt = await goDown(api)
    expect(
      await updateDowntimeDraft(dt.id, { title: ' Checkout is down ', body: 'Looking' })
    ).toEqual({ ok: true })
    const after = await downtime(dt.id)
    expect(after.postAt?.getTime()).toBe(dt.postAt?.getTime())
    expect(after).toMatchObject({ draftTitle: 'Checkout is down', draftBody: 'Looking' })

    const detail = await getDowntimeIncident(dt.id, { canManage: false })
    expect(detail).toMatchObject({ draftTitle: 'Checkout is down', draftBody: 'Looking' })

    expect(await postDowntime(dt.id, person)).toMatchObject({ ok: true })
    expect(await updateDowntimeDraft(dt.id, { title: 'x', body: 'y' })).toMatchObject({
      ok: false,
      code: 'ALREADY_POSTED',
    })
  })
})
