/**
 * The Overview's monitor read against real Postgres, inside the fixture's
 * always-rolled-back transaction: each monitor's state as a person sees it,
 * and one decision per ongoing Not posted incident with what Post publishes.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusComponentId, StatusIncidentId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  principal,
  statusComponents,
  statusGroupDrafts,
  statusIncidents,
  statusMonitorDowntimes,
  statusMonitorState,
  statusSubscriptions,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

import { getOverviewMonitors } from '../status.overview'
import { listUngroupedStatusComponents } from '../status.components'
import { ENGLISH_MONITOR_WORDS } from '../status.monitor-words'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: statusMonitorDowntimes.id }).from(statusMonitorDowntimes).limit(0)
  },
})
afterAll(() => fixture.close())

const MINUTE = 60_000
const ago = (min: number) => new Date(Date.now() - min * MINUTE)

async function component(values: Partial<typeof statusComponents.$inferInsert>) {
  const [row] = await testDb
    .insert(statusComponents)
    .values({ name: 'Monitor', checkType: 'http', intervalSeconds: 60, ...values })
    .returning({ id: statusComponents.id })
  return row.id as StatusComponentId
}

async function state(componentId: StatusComponentId, value: 'up' | 'down', since: Date) {
  await testDb
    .insert(statusMonitorState)
    .values({ componentId, state: value, stateChangedAt: since })
}

async function downtime(
  componentId: StatusComponentId,
  values: Partial<typeof statusMonitorDowntimes.$inferInsert> = {}
) {
  const [row] = await testDb
    .insert(statusMonitorDowntimes)
    .values({
      componentId,
      startedAt: ago(5),
      confirmedAt: ago(4),
      rootCause: 'HTTP 503',
      state: 'not_posted',
      postAt: new Date(Date.now() + 5 * MINUTE),
      ...values,
    })
    .returning({ id: statusMonitorDowntimes.id })
  return row.id
}

async function subscriber(scope: 'page' | 'components', componentIds: string[] = []) {
  const [p] = await testDb
    .insert(principal)
    .values({
      role: 'user',
      displayName: 'Sam',
      type: 'user',
      createdAt: new Date(),
    } as typeof principal.$inferInsert)
    .returning({ id: principal.id })
  await testDb
    .insert(statusSubscriptions)
    .values({ principalId: p.id, scope, componentIds, source: 'admin' })
}

describe.skipIf(!fixture.available)('overview monitors (real Postgres)', () => {
  beforeEach(() => fixture.begin())
  afterEach(() => fixture.rollback())

  it('reads each monitor as Up, Down, Paused, Pending or Manual, with the root cause', async () => {
    const up = await component({ name: 'Website' })
    const down = await component({ name: 'Checkout API health' })
    const paused = await component({ name: 'Staging', pausedAt: ago(60) })
    const fresh = await component({ name: 'Search' })
    const manual = await component({
      name: 'Support desk',
      checkType: 'manual',
      intervalSeconds: null,
      status: 'partial_outage',
    })
    await state(up, 'up', ago(600))
    await state(down, 'down', ago(5))
    await state(paused, 'up', ago(600))
    const startedAt = ago(9)
    await downtime(down, { state: 'posted', postAt: null, startedAt })

    const { monitors } = await getOverviewMonitors(await listUngroupedStatusComponents())
    const byId = new Map(monitors.map((x) => [x.id, x]))
    expect(byId.get(up)).toMatchObject({ state: 'up', rootCause: null })
    expect(byId.get(down)).toMatchObject({
      state: 'down',
      // From the downtime's start, the clock the decision card shows.
      since: startedAt.toISOString(),
      rootCause: 'HTTP 503',
    })
    expect(byId.get(paused)).toMatchObject({ state: 'paused' })
    expect(byId.get(fresh)).toMatchObject({ state: 'pending', since: null })
    expect(byId.get(manual)).toMatchObject({
      state: 'manual',
      status: 'partial_outage',
      since: null,
    })
  })

  it('makes each ongoing Not posted incident a decision, previewing what Post publishes', async () => {
    const checkout = await component({
      name: 'Checkout API health',
      publicName: 'Checkout API',
      downStatus: 'major_outage',
    })
    const website = await component({ name: 'Website' })
    await state(checkout, 'down', ago(5))
    await state(website, 'down', ago(3))
    const drafted = await downtime(checkout, {
      draftTitle: 'Checkout API is unavailable',
      draftBody: 'Payments may fail until this is fixed.',
    })
    await downtime(website, { startedAt: ago(3) })
    await subscriber('page')
    await subscriber('components', [checkout])
    await subscriber('components', [website])

    const { decisions } = await getOverviewMonitors(await listUngroupedStatusComponents())
    expect(decisions.map((d) => d.name)).toEqual(['Checkout API health', 'Website'])
    expect(decisions[0]).toMatchObject({
      downtimeId: drafted,
      componentId: checkout,
      rootCause: 'HTTP 503',
      recipients: 2,
      preview: {
        title: 'Checkout API is unavailable',
        body: 'Payments may fail until this is fixed.',
        impact: 'critical',
        serviceName: 'Checkout API',
        reopens: false,
      },
    })
    // Without a draft, the public title Post writes.
    expect(decisions[1].preview).toMatchObject({
      title: 'Website is down',
      body: 'We are investigating an issue with Website and will share an update soon.',
      serviceName: 'Website',
    })
    expect(decisions[1].recipients).toBe(2)
  })

  it('leaves out posted, recovered, dismissed and hidden monitors’ incidents', async () => {
    const posted = await component({ name: 'Posted' })
    const recovered = await component({ name: 'Recovered' })
    const dismissed = await component({ name: 'Dismissed' })
    const hidden = await component({ name: 'Nightly job', visibility: 'hidden' })
    await downtime(posted, { state: 'posted' })
    await downtime(recovered, { endedAt: ago(1), endReason: 'recovered' })
    await downtime(dismissed, { state: 'dismissed', dismissedAt: ago(1) })
    await downtime(hidden)

    const { decisions } = await getOverviewMonitors(await listUngroupedStatusComponents())
    expect(decisions).toEqual([])
  })

  it('carries why the post guard holds a decision back', async () => {
    const held = await component({ name: 'Held' })
    const waiting = await component({ name: 'Waiting', firstUpAt: ago(60) })
    await downtime(held, { postBlockedReason: 'never_up' })
    await downtime(waiting, { startedAt: ago(3) })

    const { decisions } = await getOverviewMonitors(await listUngroupedStatusComponents())
    expect(decisions.map((d) => [d.name, d.postBlockedReason])).toEqual([
      ['Held', 'never_up'],
      ['Waiting', null],
    ])
  })

  it('holds a decision for a person before its deadline when it cannot post by itself', async () => {
    const neverUp = await component({ name: 'Never Up' })
    await downtime(neverUp)
    const [draft] = await testDb
      .insert(statusGroupDrafts)
      .values({ postAt: new Date(Date.now() + 5 * MINUTE) })
      .returning({ id: statusGroupDrafts.id })
    for (const name of ['Web', 'Api']) {
      const id = await component({ name })
      await downtime(id, { groupDraftId: draft.id, postAt: null, startedAt: ago(2) })
    }

    const { decisions } = await getOverviewMonitors(await listUngroupedStatusComponents())
    expect(decisions.map((d) => [d.name, d.postBlockedReason])).toEqual([
      ['Never Up', 'never_up'],
      ['Web', 'never_up'],
    ])
  })

  it('carries a group draft’s hold for the one decision its monitors share', async () => {
    const [draft] = await testDb
      .insert(statusGroupDrafts)
      .values({ postBlockedReason: 'never_up', postAt: new Date(Date.now() + 5 * MINUTE) })
      .returning({ id: statusGroupDrafts.id })
    // A group member's own row carries neither: the draft holds both for the group.
    for (const name of ['Web', 'Api']) {
      const id = await component({ name })
      await downtime(id, { groupDraftId: draft.id, postAt: null })
    }

    const { decisions } = await getOverviewMonitors(await listUngroupedStatusComponents())
    expect(decisions).toHaveLength(1)
    expect(decisions[0]).toMatchObject({ postBlockedReason: 'never_up' })
  })

  it('previews a reopen when Post would reopen the resolved incident', async () => {
    const api = await component({ name: 'API health', publicName: 'API' })
    const [incident] = await testDb
      .insert(statusIncidents)
      .values({
        kind: 'incident',
        title: 'API is unavailable',
        status: 'resolved',
        impact: 'major',
        startedAt: ago(60),
        resolvedAt: ago(10),
      })
      .returning({ id: statusIncidents.id })
    await downtime(api, { reopenIncidentId: incident.id as StatusIncidentId })

    const { decisions } = await getOverviewMonitors(await listUngroupedStatusComponents())
    expect(decisions[0].preview).toMatchObject({
      title: 'API is unavailable',
      body: ENGLISH_MONITOR_WORDS.returned(),
      reopens: true,
    })
  })
})
