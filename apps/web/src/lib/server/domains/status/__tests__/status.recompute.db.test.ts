/**
 * The one recompute of a service's public status, against real Postgres.
 *
 * The matrix runs every pair of inputs through recompute: the open incidents
 * holding the service (none, one at each severity, two at once), a running
 * maintenance window (none, in progress, verifying), and the service's own
 * base (each status a person can set on a manual monitor, and each state a
 * checked monitor can have published). Every case also carries the rows that
 * must not count: a resolved incident, a deleted incident, a window still
 * scheduled, a completed window, and a Down that was never posted. The
 * expected status comes from the severity order written out below, not from
 * the code under test.
 *
 * The lifecycle cases then go through the public write paths: a status set by
 * hand survives an incident resolving, a checked monitor refuses one, and a
 * partial recovery keeps its services where they are.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type StatusComponentId, type StatusIncidentId } from '@quackback/ids'
import { testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  and,
  eq,
  events,
  statusComponentEvents,
  statusComponents,
  statusIncidentComponents,
  statusIncidents,
  statusMonitorDowntimes,
} from '@/lib/server/db'
import type { StatusComponentStatus, StatusMonitorState } from '@/lib/server/db'
import { ConflictError } from '@/lib/shared/errors'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/events/process', () => ({ processEvent: vi.fn() }))
vi.mock('@/lib/server/events/scheduler', () => ({
  scheduleDispatch: vi.fn().mockResolvedValue(undefined),
  cancelScheduledDispatch: vi.fn().mockResolvedValue(undefined),
}))

import { createStatusComponent } from '../status.components'
import { recompute, setManualStatus } from '../status.recompute'
import { postIncidentUpdate } from '../status.service'
import {
  author,
  beginTest,
  fixture,
  openIncident,
  service,
  statusOf,
} from './status-lifecycle-harness'

/** Least to most severe: the order the public page has always used. */
const SEVERITY: StatusComponentStatus[] = [
  'operational',
  'under_maintenance',
  'degraded_performance',
  'partial_outage',
  'major_outage',
]
const worstOf = (statuses: StatusComponentStatus[]) =>
  statuses.reduce(
    (worst, s) => (SEVERITY.indexOf(s) > SEVERITY.indexOf(worst) ? s : worst),
    'operational'
  )

type Base =
  | { checkType: 'manual'; manualStatus: StatusComponentStatus | null }
  | {
      checkType: 'http'
      publishedCheckState: StatusMonitorState | null
      downStatus: StatusComponentStatus
    }

/** Each base, with the status it shows on its own. */
const BASES: [string, Base, StatusComponentStatus][] = [
  ['manual, operational', { checkType: 'manual', manualStatus: 'operational' }, 'operational'],
  [
    'manual, degraded',
    { checkType: 'manual', manualStatus: 'degraded_performance' },
    'degraded_performance',
  ],
  ['manual, partial', { checkType: 'manual', manualStatus: 'partial_outage' }, 'partial_outage'],
  ['manual, major', { checkType: 'manual', manualStatus: 'major_outage' }, 'major_outage'],
  [
    'manual, set to maintenance by hand',
    { checkType: 'manual', manualStatus: 'under_maintenance' },
    'under_maintenance',
  ],
  ['manual, never set', { checkType: 'manual', manualStatus: null }, 'operational'],
  [
    'checked, up',
    { checkType: 'http', publishedCheckState: 'up', downStatus: 'major_outage' },
    'operational',
  ],
  [
    'checked, down as a major outage',
    { checkType: 'http', publishedCheckState: 'down', downStatus: 'major_outage' },
    'major_outage',
  ],
  [
    'checked, down as a partial outage',
    { checkType: 'http', publishedCheckState: 'down', downStatus: 'partial_outage' },
    'partial_outage',
  ],
  [
    'checked, unknown',
    { checkType: 'http', publishedCheckState: 'unknown', downStatus: 'major_outage' },
    'operational',
  ],
  [
    'checked, nothing published yet',
    { checkType: 'http', publishedCheckState: null, downStatus: 'major_outage' },
    'operational',
  ],
]

/** The open incidents holding the service, by the status each applies. */
const INCIDENTS: StatusComponentStatus[][] = [
  [],
  ['degraded_performance'],
  ['partial_outage'],
  ['major_outage'],
  ['degraded_performance', 'major_outage'],
]

/** A maintenance window holding the service, by its lifecycle status. */
const WINDOWS: (null | 'in_progress' | 'verifying')[] = [null, 'in_progress', 'verifying']

async function link(
  componentId: StatusComponentId,
  row: Partial<typeof statusIncidents.$inferInsert> & {
    kind: 'incident' | 'maintenance'
    status: string
  },
  componentStatus: StatusComponentStatus
) {
  const id = createId('status_incident') as StatusIncidentId
  await testDb
    .insert(statusIncidents)
    .values({ title: 'Acme outage', ...row, id } as typeof statusIncidents.$inferInsert)
  await testDb
    .insert(statusIncidentComponents)
    .values({ incidentId: id, componentId, componentStatus })
}

/** The rows that must never count toward a service's status. */
async function addNoise(componentId: StatusComponentId) {
  await link(
    componentId,
    { kind: 'incident', status: 'resolved', resolvedAt: new Date() },
    'major_outage'
  )
  await link(
    componentId,
    { kind: 'incident', status: 'investigating', deletedAt: new Date() },
    'major_outage'
  )
  await link(componentId, { kind: 'maintenance', status: 'scheduled' }, 'major_outage')
  await link(
    componentId,
    { kind: 'maintenance', status: 'completed', resolvedAt: new Date() },
    'major_outage'
  )
  // A Down that was never posted has no incident row, only its downtime.
  await testDb.insert(statusMonitorDowntimes).values({
    componentId,
    startedAt: new Date(),
    confirmedAt: new Date(),
    state: 'not_posted',
    draftTitle: 'Acme API is down',
  })
}

describe('status recompute (Postgres)', () => {
  beforeEach(async () => {
    expect(fixture.available).toBe(true)
    await beginTest()
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  describe.each(BASES)('a service that is %s', (_label, base, baseShows) => {
    const cases = INCIDENTS.flatMap((incidents) => WINDOWS.map((window) => ({ incidents, window })))
    it.each(cases)(
      'with incidents $incidents and window $window',
      async ({ incidents, window }) => {
        const [component] = await testDb
          .insert(statusComponents)
          .values({ name: 'Acme API', ...base })
          .returning()
        for (const applied of incidents) {
          await link(component.id, { kind: 'incident', status: 'identified' }, applied)
        }
        if (window) {
          await link(
            component.id,
            { kind: 'maintenance', status: window, scheduledStartAt: new Date() },
            'under_maintenance'
          )
        }
        await addNoise(component.id)

        await testDb.transaction((tx) => recompute(component.id, tx, { source: 'incident' }))

        const expected = worstOf([
          baseShows,
          ...incidents,
          ...(window ? (['under_maintenance'] as const) : []),
        ])
        expect(await statusOf(component.id)).toBe(expected)
      }
    )
  })

  describe('pairs that decide the page', () => {
    // Spelled out, so the matrix's oracle can't share a mistake with the code.
    it.each<[string, StatusComponentStatus[], Base, StatusComponentStatus]>([
      [
        'an outage during maintenance shows the outage',
        ['major_outage', 'under_maintenance'],
        { checkType: 'manual', manualStatus: 'operational' },
        'major_outage',
      ],
      [
        'maintenance over a healthy service shows maintenance',
        ['under_maintenance'],
        { checkType: 'manual', manualStatus: 'operational' },
        'under_maintenance',
      ],
      [
        'a degraded status set by hand shows through maintenance',
        ['under_maintenance'],
        { checkType: 'manual', manualStatus: 'degraded_performance' },
        'degraded_performance',
      ],
      [
        'a published Down shows through a milder incident',
        ['degraded_performance'],
        { checkType: 'http', publishedCheckState: 'down', downStatus: 'major_outage' },
        'major_outage',
      ],
      [
        'a checked monitor ignores the status stored for manual use',
        [],
        { checkType: 'http', publishedCheckState: 'up', downStatus: 'major_outage' },
        'operational',
      ],
    ])('%s', async (_label, holds, base, expected) => {
      const [component] = await testDb
        .insert(statusComponents)
        .values({ name: 'Acme API', manualStatus: 'major_outage', ...base })
        .returning()
      for (const applied of holds) {
        const kind = applied === 'under_maintenance' ? 'maintenance' : 'incident'
        await link(
          component.id,
          { kind, status: kind === 'maintenance' ? 'in_progress' : 'investigating' },
          applied
        )
      }
      await testDb.transaction((tx) => recompute(component.id, tx, { source: 'incident' }))
      expect(await statusOf(component.id)).toBe(expected)
    })
  })

  describe('rolling upgrade from v0.16.1', () => {
    it.each(['manual', 'api', 'incident', 'maintenance'] as const)(
      'recomputes after a legacy %s write',
      async (source) => {
        // The row as it stands after v0.16.1 changes status, just before
        // it inserts the history row that identifies the cause.
        const [component] = await testDb
          .insert(statusComponents)
          .values({ name: 'Legacy API', status: 'partial_outage', manualStatus: 'operational' })
          .returning()
        await testDb.insert(statusComponentEvents).values({
          componentId: component.id,
          status: 'partial_outage',
          source,
        })
        await testDb.transaction((tx) => recompute(component.id, tx, { source: 'incident' }))
        const manual = source === 'manual' || source === 'api'
        expect(await statusOf(component.id)).toBe(manual ? 'partial_outage' : 'operational')
      }
    )

    it('does not save an incident as the manual choice when a new replica recomputes', async () => {
      const [component] = await testDb
        .insert(statusComponents)
        .values({ name: 'New API', manualStatus: 'operational' })
        .returning()
      await link(component.id, { kind: 'incident', status: 'investigating' }, 'major_outage')
      await setManualStatus(component.id, 'partial_outage', 'api')
      expect(await statusOf(component.id)).toBe('major_outage')
      const row = await testDb.query.statusComponents.findFirst({
        where: (table, { eq }) => eq(table.id, component.id),
      })
      expect(row?.manualStatus).toBe('partial_outage')
    })
  })

  describe('what a change records', () => {
    it('writes one history row tagged with its cause, and nothing when the status holds', async () => {
      const [component] = await testDb
        .insert(statusComponents)
        .values({ name: 'Acme API', manualStatus: 'operational' })
        .returning()
      const incidentId = createId('status_incident') as StatusIncidentId
      await link(component.id, { kind: 'incident', status: 'investigating' }, 'partial_outage')
      await testDb.transaction((tx) =>
        recompute(component.id, tx, { source: 'incident', incidentId })
      )
      await testDb.transaction((tx) =>
        recompute(component.id, tx, { source: 'incident', incidentId })
      )
      const history = await testDb
        .select({
          status: statusComponentEvents.status,
          source: statusComponentEvents.source,
          incidentId: statusComponentEvents.incidentId,
        })
        .from(statusComponentEvents)
        .where(eq(statusComponentEvents.componentId, component.id))
      expect(history).toEqual([{ status: 'partial_outage', source: 'incident', incidentId }])
      // Incident-driven changes are announced by the incident's own events.
      const announced = await testDb
        .select({ id: events.id })
        .from(events)
        .where(and(eq(events.type, 'status.component_changed'), eq(events.entityId, component.id)))
      expect(announced).toEqual([])
    })

    it('announces a hand-set change, but not one on a hidden monitor', async () => {
      const shown = await service('API')
      const [hidden] = await testDb
        .insert(statusComponents)
        .values({ name: 'Acme internal', visibility: 'hidden', manualStatus: 'operational' })
        .returning()
      await setManualStatus(shown, 'partial_outage', 'api')
      await setManualStatus(hidden.id, 'partial_outage', 'api')
      const announced = await testDb
        .select({ payload: events.payload })
        .from(events)
        .where(eq(events.type, 'status.component_changed'))
      expect(announced.map((r) => r.payload)).toMatchObject([
        {
          componentId: shown,
          previousStatus: 'operational',
          status: 'partial_outage',
          source: 'api',
        },
      ])
      expect(await statusOf(hidden.id)).toBe('partial_outage')
    })

    it('skips a deleted service', async () => {
      const [component] = await testDb
        .insert(statusComponents)
        .values({ name: 'Acme API', manualStatus: 'major_outage', deletedAt: new Date() })
        .returning()
      await testDb.transaction((tx) => recompute(component.id, tx, { source: 'manual' }))
      expect(await statusOf(component.id)).toBe('operational')
    })
  })

  describe('a status set by hand', () => {
    it('survives an incident resolving', async () => {
      const api = await service('API')
      await setManualStatus(api, 'degraded_performance', 'manual')
      const incident = await openIncident([{ componentId: api, componentStatus: 'major_outage' }])
      expect(await statusOf(api)).toBe('major_outage')

      await postIncidentUpdate(
        incident.id,
        { status: 'resolved', body: 'Fixed.' },
        { principalId: author }
      )
      expect(await statusOf(api)).toBe('degraded_performance')
    })

    it('set during an incident, shows once the incident resolves', async () => {
      const api = await service('API')
      const incident = await openIncident([{ componentId: api, componentStatus: 'major_outage' }])
      await setManualStatus(api, 'partial_outage', 'manual')
      // The incident is worse, so the page still shows it.
      expect(await statusOf(api)).toBe('major_outage')

      await postIncidentUpdate(
        incident.id,
        { status: 'resolved', body: 'Fixed.' },
        { principalId: author }
      )
      expect(await statusOf(api)).toBe('partial_outage')
    })

    it('is where a new service starts', async () => {
      const api = (await createStatusComponent({ name: 'API', status: 'partial_outage' })).id
      const row = await testDb.query.statusComponents.findFirst({
        where: eq(statusComponents.id, api),
      })
      expect(row).toMatchObject({ status: 'partial_outage', manualStatus: 'partial_outage' })

      const incident = await openIncident([{ componentId: api, componentStatus: 'major_outage' }])
      await postIncidentUpdate(
        incident.id,
        { status: 'resolved', body: 'Fixed.' },
        { principalId: author }
      )
      expect(await statusOf(api)).toBe('partial_outage')
    })

    it('is refused on a checked monitor, which changes nothing', async () => {
      const api = await service('API')
      await testDb
        .update(statusComponents)
        .set({ checkType: 'http' })
        .where(eq(statusComponents.id, api))

      const attempt = setManualStatus(api, 'major_outage', 'api')
      await expect(attempt).rejects.toBeInstanceOf(ConflictError)
      await expect(attempt).rejects.toMatchObject({ code: 'MONITOR_CONTROLLED' })
      const row = await testDb.query.statusComponents.findFirst({
        where: eq(statusComponents.id, api),
      })
      expect(row).toMatchObject({ status: 'operational', manualStatus: 'operational' })
    })
  })

  describe('a partial recovery', () => {
    it('keeps its services where they are, through later incidents', async () => {
      const api = await service('API')
      const first = await openIncident([{ componentId: api, componentStatus: 'major_outage' }])
      await postIncidentUpdate(
        first.id,
        { status: 'resolved', body: 'Mostly fixed.', skipRestore: true },
        { principalId: author }
      )
      expect(await statusOf(api)).toBe('major_outage')

      // Another incident opening and resolving doesn't quietly restore it.
      const second = await openIncident([
        { componentId: api, componentStatus: 'degraded_performance' },
      ])
      await postIncidentUpdate(
        second.id,
        { status: 'resolved', body: 'Fixed.' },
        { principalId: author }
      )
      expect(await statusOf(api)).toBe('major_outage')
    })

    it('keeps what that incident applied, not what another open incident does', async () => {
      const api = await service('API')
      const partial = await openIncident([
        { componentId: api, componentStatus: 'degraded_performance' },
      ])
      const other = await openIncident([{ componentId: api, componentStatus: 'major_outage' }])
      await postIncidentUpdate(
        partial.id,
        { status: 'resolved', body: 'Mostly fixed.', skipRestore: true },
        { principalId: author }
      )
      expect(await statusOf(api)).toBe('major_outage')

      await postIncidentUpdate(
        other.id,
        { status: 'resolved', body: 'Fixed.' },
        { principalId: author }
      )
      expect(await statusOf(api)).toBe('degraded_performance')
    })

    it('never lowers a status a person set', async () => {
      const api = await service('API')
      await setManualStatus(api, 'partial_outage', 'manual')
      const incident = await openIncident([
        { componentId: api, componentStatus: 'degraded_performance' },
      ])
      await postIncidentUpdate(
        incident.id,
        { status: 'resolved', body: 'Mostly fixed.', skipRestore: true },
        { principalId: author }
      )
      expect(await statusOf(api)).toBe('partial_outage')
    })
  })
})
