/**
 * Maintenance windows against real Postgres, inside the fixture's
 * always-rolled-back transaction:
 *
 * - a Down confirmed while a window runs opens nothing and alerts nobody, and
 *   opens as a Not posted incident, starting then, once the window ends;
 * - a silent window never reaches a public reader;
 * - a posted window is one maintenance incident per occurrence, emailed to
 *   subscribers once, when it is saved, never for a repeat;
 * - the repeat moves on to the next occurrence at the window's local time.
 *
 * The global `db` is the guarded fixture handle, so a use of it inside a
 * transaction fails the test. Event processing and the delayed-job scheduler
 * are stubbed; status settings and unsubscribe tokens are mocked as in
 * status.public-name.db.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type PrincipalId, type StatusComponentId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/events/process', () => ({ processEvent: vi.fn() }))
vi.mock('@/lib/server/events/scheduler', () => ({
  scheduleDispatch: vi.fn().mockResolvedValue(undefined),
  cancelScheduledDispatch: vi.fn().mockResolvedValue(undefined),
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
  and,
  asc,
  eq,
  events,
  inArray,
  isNull,
  principal,
  statusComponents,
  statusIncidentComponents,
  statusIncidents,
  statusMaintenanceWindows,
  statusMonitorDowntimes,
  statusMonitorProberClaims,
  statusMonitorRollups,
  statusMonitorSources,
  statusMonitorState,
  statusSubscriptions,
  user,
} from '@/lib/server/db'
import { ANONYMOUS_ACTOR } from '@/lib/server/policy/types'
import { getStatusSubscriberTargets } from '@/lib/server/events/targets'
import type { EventData } from '@/lib/server/events/types'
import { recordSourceVerdict, type RecordSourceVerdictInput } from '../status.monitor'
import type { SourceAvailability } from '../status.monitor-sources'
import {
  createMaintenanceWindow,
  deleteMaintenanceWindow,
  listMaintenanceWindows,
  setMaintenanceWindowPaused,
  updateMaintenanceWindow,
  type MaintenanceWindowInput,
} from '../status.maintenance-windows'
import { runMaintenanceWindowSweep } from '../status.maintenance-occurrences'
import {
  getUptimeSeries,
  getStatusPageSnapshot,
  listActiveStatusIncidents,
  listIncidentHistory,
  listStatusFeedItems,
} from '../status.public'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: statusMaintenanceWindows.id }).from(statusMaintenanceWindows).limit(0)
  },
})

const MIN = 60_000
const EPOCH = 3
const LIVE: SourceAvailability = { kind: 'probe', leaseLive: true, breakerClosed: true }
const SUBSCRIBER = createId('principal') as PrincipalId

let monitor: StatusComponentId

function ymd(d: Date): string {
  return d.toISOString().slice(0, 10)
}
function hm(d: Date): string {
  return d.toISOString().slice(11, 16)
}

/** A window in UTC starting `startInMin` minutes from now (to the minute). */
function windowInput(
  startInMin: number,
  overrides: Partial<MaintenanceWindowInput> = {}
): MaintenanceWindowInput {
  const start = new Date(Math.floor((Date.now() + startInMin * MIN) / MIN) * MIN)
  return {
    title: 'Database patching',
    message: 'Checkout may be slow for a few minutes.',
    componentIds: [monitor],
    postOnStatusPage: false,
    startsOn: ymd(start),
    startTime: hm(start),
    timezone: 'UTC',
    durationMinutes: 30,
    repeat: 'none',
    repeatDays: [],
    ...overrides,
  }
}

function down(overrides: Partial<RecordSourceVerdictInput> = {}): RecordSourceVerdictInput {
  const observedAt = new Date()
  return {
    workspace: null,
    componentId: monitor,
    sourceId: 'loc_a',
    verdict: 'down',
    epoch: EPOCH,
    configRevision: 0,
    observedAt,
    firstFailedAt: new Date(observedAt.getTime() - 5 * MIN),
    rootCause: 'HTTP 503',
    sample: null,
    availability: { loc_a: LIVE },
    ...overrides,
  }
}

async function downtimes() {
  return testDb
    .select()
    .from(statusMonitorDowntimes)
    .where(eq(statusMonitorDowntimes.componentId, monitor))
    .orderBy(asc(statusMonitorDowntimes.startedAt))
}

async function monitorEventTypes() {
  const rows = await testDb.select().from(events).where(eq(events.entityId, monitor))
  return rows.map((r) => r.type)
}

async function monitorState() {
  const [row] = await testDb
    .select()
    .from(statusMonitorState)
    .where(eq(statusMonitorState.componentId, monitor))
  return row
}

async function windowRow(id: string) {
  const [row] = await testDb
    .select()
    .from(statusMaintenanceWindows)
    .where(eq(statusMaintenanceWindows.id, id as never))
  return row
}

/** Move a window's schedule and current occurrence so it ended a moment ago. */
async function endOccurrence(id: string) {
  const start = new Date(Math.floor((Date.now() - 31 * MIN) / MIN) * MIN)
  await testDb
    .update(statusMaintenanceWindows)
    .set({
      startsOn: ymd(start),
      startTime: hm(start),
      occurrenceStartAt: start,
      occurrenceEndAt: new Date(start.getTime() + 30 * MIN),
    })
    .where(eq(statusMaintenanceWindows.id, id as never))
}

async function maintenanceIncidents() {
  return testDb
    .select()
    .from(statusIncidents)
    .innerJoin(
      statusIncidentComponents,
      eq(statusIncidentComponents.incidentId, statusIncidents.id)
    )
    .where(
      and(
        eq(statusIncidentComponents.componentId, monitor),
        eq(statusIncidents.kind, 'maintenance'),
        isNull(statusIncidents.deletedAt)
      )
    )
    .orderBy(asc(statusIncidents.scheduledStartAt))
}

/** Who the subscriber fan-out emails for an incident's publish event. */
async function publishEmailCount(incidentId: string): Promise<number> {
  const [row] = await testDb
    .select()
    .from(events)
    .where(
      and(eq(events.entityId, incidentId), inArray(events.type, ['status.maintenance_scheduled']))
    )
  expect(row).toBeDefined()
  const targets = await getStatusSubscriberTargets(
    {
      type: row.type,
      actor: { type: 'service', displayName: 'test' },
      data: row.payload,
    } as unknown as EventData,
    { workspaceName: 'Acme', portalBaseUrl: 'https://portal.example.com', logoUrl: null }
  )
  return targets.filter((t) => t.type === 'email').length
}

describe.skipIf(!fixture.available)('maintenance windows (real Postgres)', () => {
  beforeEach(async () => {
    await fixture.begin()
    await testDb
      .insert(statusMonitorSources)
      .values({ id: 'loc_a', kind: 'probe' })
      .onConflictDoNothing()
    await testDb
      .insert(statusMonitorProberClaims)
      .values({ sourceId: 'loc_a', proberEpoch: EPOCH })
      .onConflictDoUpdate({
        target: statusMonitorProberClaims.sourceId,
        set: { proberEpoch: EPOCH },
      })
    const [row] = await testDb
      .insert(statusComponents)
      .values({
        name: 'Checkout API health',
        publicName: 'Checkout API',
        checkType: 'http',
        checkConfig: { url: 'https://example.com/health' },
        intervalSeconds: 60,
        checkSources: ['loc_a'],
        firstUpAt: new Date(Date.now() - 60 * MIN),
      })
      .returning({ id: statusComponents.id })
    monitor = row.id
    await testDb.insert(statusMonitorState).values({ componentId: monitor, state: 'up' })

    const userId = createId('user')
    await testDb
      .insert(user)
      .values({ id: userId, name: 'Visitor', email: `visitor-${monitor}@example.com` })
    await testDb
      .insert(principal)
      .values({ id: SUBSCRIBER, userId, role: 'user', createdAt: new Date() })
    await testDb
      .insert(statusSubscriptions)
      .values({ principalId: SUBSCRIBER, scope: 'page', source: 'admin' })
  })
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  it('releases the maintenance hold when a running window moves to tomorrow', async () => {
    const w = await createMaintenanceWindow(windowInput(-5, { postOnStatusPage: true }), {
      principalId: null,
    })
    expect(w.state).toBe('in_progress')
    const updated = await updateMaintenanceWindow(
      w.id,
      windowInput(1440, { postOnStatusPage: true })
    )
    const [linked] = await maintenanceIncidents()
    const verdict = await recordSourceVerdict(down())
    const state = await monitorState()

    expect(updated.state).toBe('upcoming')
    expect(linked?.status_incidents.status).toBe('scheduled')
    expect(state.maintenanceHeldAt).toBeNull()
    expect(verdict).toMatchObject({ written: true, downtimeId: expect.any(String) })
  })

  it('defers the first announcement when a PATCH pauses a window and enables posting', async () => {
    const w = await createMaintenanceWindow(windowInput(120), { principalId: null })
    expect(w.announcedAt).toBeNull()
    vi.doMock('@/lib/server/domains/api/auth', () => ({
      withApiKeyAuth: async () => ({ principalId: null }),
    }))
    vi.doMock(
      '@/lib/server/domains/status',
      () => import('@/lib/server/domains/status/status.maintenance-windows')
    )
    try {
      const { updateMaintenanceWindowHandler } =
        await import('@/routes/api/v1/status/-maintenance-window-handlers')
      const request = new Request(`https://example.com/api/v1/status/maintenance-windows/${w.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paused: true, postOnStatusPage: true }),
      })
      const response = await updateMaintenanceWindowHandler(request, w.id)
      const paused = await windowRow(w.id)
      const announcements = await testDb
        .select()
        .from(statusIncidents)
        .where(eq(statusIncidents.title, w.title))
      const targets = await Promise.all(announcements.map((i) => publishEmailCount(i.id)))
      const resumed = await setMaintenanceWindowPaused(w.id, false)
      const uponResume = await publishEmailCount(resumed.incidentId!)

      expect(response.status).toBe(200)
      expect(paused.pausedAt).not.toBeNull()
      expect(paused.incidentId).toBeNull()
      expect({
        announcedAt: paused.announcedAt,
        whilePaused: targets.reduce((n, count) => n + count, 0),
        uponResume,
      }).toEqual({ announcedAt: null, whilePaused: 0, uponResume: 1 })
    } finally {
      vi.doUnmock('@/lib/server/domains/api/auth')
      vi.doUnmock('@/lib/server/domains/status')
    }
  })

  describe('a Down while a window runs', () => {
    it('opens nothing and alerts nobody, then opens Not posted when the window ends', async () => {
      const w = await createMaintenanceWindow(windowInput(-5), { principalId: null })
      expect(w.state).toBe('in_progress')

      const held = await recordSourceVerdict(down())
      expect(held).toEqual({ written: true, transition: null, downtimeId: null })
      expect(await downtimes()).toEqual([])
      expect(await monitorEventTypes()).toEqual([])
      const state = await monitorState()
      expect(state.state).toBe('up')
      expect(state.maintenanceHeldAt).toBeInstanceOf(Date)

      // Still running: the sweep leaves it held.
      expect(await runMaintenanceWindowSweep(new Date())).toEqual({ moved: 0, opened: 0 })
      expect(await downtimes()).toEqual([])

      await endOccurrence(w.id)
      const before = Date.now()
      expect(await runMaintenanceWindowSweep(new Date())).toEqual({ moved: 1, opened: 1 })
      const [opened] = await downtimes()
      expect(opened.state).toBe('not_posted')
      expect(opened.endedAt).toBeNull()
      expect(opened.rootCause).toBe('HTTP 503')
      // It starts when the hold lifted, not at the first failure inside the window.
      expect(opened.startedAt.getTime()).toBeGreaterThanOrEqual(before - 1_000)
      expect(opened.postAt).not.toBeNull()
      expect(await monitorEventTypes()).toEqual(['status.monitor_down'])
      expect((await monitorState()).maintenanceHeldAt).toBeNull()
      // The one-off window is now past.
      expect((await windowRow(w.id)).occurrenceEndAt).toBeNull()
    })

    it("an Inbound alert monitor's held Down opens from its stored alert when the window ends", async () => {
      await testDb
        .update(statusComponents)
        .set({ checkType: 'inbound', checkConfig: null, checkSources: null })
        .where(eq(statusComponents.id, monitor))
      const w = await createMaintenanceWindow(windowInput(-5), { principalId: null })
      const alert = down({
        sourceId: 'inbound',
        epoch: 0,
        rootCause: 'Disk full',
        availability: { inbound: { kind: 'push', ingestAlive: true } },
      })
      expect(await recordSourceVerdict(alert)).toEqual({
        written: true,
        transition: null,
        downtimeId: null,
      })
      expect((await monitorState()).maintenanceHeldAt).toBeInstanceOf(Date)

      await endOccurrence(w.id)
      expect(await runMaintenanceWindowSweep(new Date())).toEqual({ moved: 1, opened: 1 })
      const [opened] = await downtimes()
      expect(opened.state).toBe('not_posted')
      expect(opened.rootCause).toBe('Disk full')
      expect(opened.confirmingSources).toEqual(['inbound'])
    })

    it('a monitor that recovers during the window opens nothing when it ends', async () => {
      const w = await createMaintenanceWindow(windowInput(-5), { principalId: null })
      await recordSourceVerdict(down())
      await recordSourceVerdict(down({ verdict: 'up', firstFailedAt: null, rootCause: null }))
      expect((await monitorState()).maintenanceHeldAt).toBeNull()
      await endOccurrence(w.id)
      expect(await runMaintenanceWindowSweep(new Date())).toEqual({ moved: 1, opened: 0 })
      expect(await downtimes()).toEqual([])
    })

    it('a paused window holds nothing', async () => {
      const w = await createMaintenanceWindow(windowInput(-5), { principalId: null })
      await setMaintenanceWindowPaused(w.id, true)
      const result = await recordSourceVerdict(down())
      expect(result).toMatchObject({ transition: 'down' })
      // Before any window began, the first failure dates the Down.
      const [open] = await downtimes()
      expect(open.startedAt.getTime()).toBeLessThan(Date.now() - 4 * MIN)
    })

    it('a maintenance incident in progress holds its monitors too', async () => {
      await testDb.insert(statusIncidents).values({
        id: createId('status_incident'),
        kind: 'maintenance',
        title: 'Scheduled through the API',
        status: 'in_progress',
        impact: 'maintenance',
      })
      const [incident] = await testDb
        .select({ id: statusIncidents.id })
        .from(statusIncidents)
        .where(eq(statusIncidents.title, 'Scheduled through the API'))
      await testDb.insert(statusIncidentComponents).values({
        incidentId: incident.id,
        componentId: monitor,
        componentStatus: 'under_maintenance',
      })
      expect(await recordSourceVerdict(down())).toMatchObject({ transition: null })
      expect(await downtimes()).toEqual([])

      await testDb
        .update(statusIncidents)
        .set({ status: 'completed' })
        .where(eq(statusIncidents.id, incident.id))
      expect((await runMaintenanceWindowSweep(new Date())).opened).toBe(1)
      expect(await downtimes()).toHaveLength(1)
    })
  })

  it('a posted occurrence completed early stops holding at once', async () => {
    const w = await createMaintenanceWindow(windowInput(-5, { postOnStatusPage: true }), {
      principalId: null,
    })
    expect(w.incidentId).not.toBeNull()
    expect(await recordSourceVerdict(down())).toMatchObject({ transition: null })
    await testDb
      .update(statusIncidents)
      .set({ status: 'completed', resolvedAt: new Date() })
      .where(eq(statusIncidents.id, w.incidentId as never))
    expect((await runMaintenanceWindowSweep(new Date())).opened).toBe(1)
    expect(await downtimes()).toHaveLength(1)
  })

  it('time held by a silent window counts as up in uptime', async () => {
    const hour = 60 * MIN
    const now = Date.now()
    const thisHour = Math.floor(now / hour) * hour
    await testDb.insert(statusMonitorRollups).values(
      [3, 2, 1, 0].map((h) => ({
        componentId: monitor,
        sourceId: 'loc_a',
        granularity: 'hour' as const,
        bucketStart: new Date(thisHour - h * hour),
        checks: 60,
        failures: 30,
      }))
    )
    const w = await createMaintenanceWindow(windowInput(-5), { principalId: null })
    // Failing since 5 minutes ago, held; the window ends, the Down opens, then recovers.
    await recordSourceVerdict(down())
    await endOccurrence(w.id)
    await runMaintenanceWindowSweep(new Date())
    await recordSourceVerdict(down({ verdict: 'up', firstFailedAt: null, rootCause: null }))
    const [ended] = await downtimes()
    expect(ended.endedAt).not.toBeNull()
    const [series] = await getUptimeSeries(ANONYMOUS_ACTOR, [monitor], 3)
    // Only the moments after the hold lifted count as down, not the 5 failing minutes.
    expect(series.uptime.h24).toBeGreaterThanOrEqual(99.9)
  })

  describe('a silent window', () => {
    it('never reaches a public reader', async () => {
      const before = await testDb.select({ id: statusIncidents.id }).from(statusIncidents)
      const upcoming = await createMaintenanceWindow(
        windowInput(60, { title: 'Silent upcoming' }),
        {
          principalId: null,
        }
      )
      const running = await createMaintenanceWindow(windowInput(-5, { title: 'Silent running' }), {
        principalId: null,
      })
      expect(upcoming.incidentId).toBeNull()
      expect(running.incidentId).toBeNull()
      expect(await testDb.select({ id: statusIncidents.id }).from(statusIncidents)).toHaveLength(
        before.length
      )
      expect(await testDb.select().from(events).where(eq(events.entityId, upcoming.id))).toEqual([])

      const reads = JSON.stringify([
        await getStatusPageSnapshot(ANONYMOUS_ACTOR, { pageDescription: null }),
        await listActiveStatusIncidents(ANONYMOUS_ACTOR),
        await listIncidentHistory(ANONYMOUS_ACTOR, { limit: 100 }),
        await listStatusFeedItems(ANONYMOUS_ACTOR, 100),
      ])
      expect(reads).not.toContain('Silent')
      const [component] = await testDb
        .select({ status: statusComponents.status })
        .from(statusComponents)
        .where(eq(statusComponents.id, monitor))
      expect(component.status).toBe('operational')
    })
  })

  describe('a posted window', () => {
    it('is one maintenance incident, emailed once when saved', async () => {
      const w = await createMaintenanceWindow(
        windowInput(120, { postOnStatusPage: true, repeat: 'daily' }),
        { principalId: null }
      )
      expect(w.announcedAt).toBeInstanceOf(Date)
      const [first] = await maintenanceIncidents()
      expect(first.status_incidents.id).toBe(w.incidentId)
      expect(first.status_incidents.status).toBe('scheduled')
      expect(first.status_incidents.scheduledStartAt).toEqual(w.occurrenceStartAt)
      expect(first.status_incident_components.componentStatus).toBe('under_maintenance')
      expect(await publishEmailCount(w.incidentId!)).toBe(1)

      const snapshot = await getStatusPageSnapshot(ANONYMOUS_ACTOR, { pageDescription: null })
      expect(snapshot.upcomingMaintenance.map((m) => m.id)).toContain(w.incidentId)

      // An edit updates the incident and emails nobody.
      await updateMaintenanceWindow(w.id, { title: 'Database patching, part 2' })
      const [edited] = await maintenanceIncidents()
      expect(edited.status_incidents.id).toBe(w.incidentId)
      expect(edited.status_incidents.title).toBe('Database patching, part 2')

      // Turning posting off and on again does not announce it a second time.
      await updateMaintenanceWindow(w.id, { postOnStatusPage: false })
      expect(await maintenanceIncidents()).toEqual([])
      const again = await updateMaintenanceWindow(w.id, { postOnStatusPage: true })
      expect(again.incidentId).not.toBe(w.incidentId)
      expect(await publishEmailCount(again.incidentId!)).toBe(0)

      // The repeat: the next occurrence, a day later at the same time, emails nobody.
      await endOccurrence(w.id)
      expect((await runMaintenanceWindowSweep(new Date())).moved).toBe(1)
      const moved = await windowRow(w.id)
      expect(moved.lastEndedAt).toBeInstanceOf(Date)
      expect(moved.occurrenceStartAt!.getTime() - moved.lastEndedAt!.getTime()).toBe(
        24 * 60 * MIN - 30 * MIN
      )
      expect(moved.incidentId).not.toBeNull()
      expect(moved.incidentId).not.toBe(again.incidentId)
      expect(await publishEmailCount(moved.incidentId!)).toBe(0)
    })

    it('a second sweep does not move a window twice', async () => {
      const w = await createMaintenanceWindow(
        windowInput(120, { postOnStatusPage: true, repeat: 'daily' }),
        { principalId: null }
      )
      await endOccurrence(w.id)
      const now = new Date()
      const [a, b] = [await runMaintenanceWindowSweep(now), await runMaintenanceWindowSweep(now)]
      expect(a.moved + b.moved).toBe(1)
      const scheduled = (await maintenanceIncidents()).filter(
        (r) => r.status_incidents.status === 'scheduled'
      )
      // The ended occurrence's incident and the next one.
      expect(scheduled.map((r) => r.status_incidents.id)).toContain(
        (await windowRow(w.id)).incidentId
      )
    })

    it('deleting the window takes its upcoming incident off the page', async () => {
      const w = await createMaintenanceWindow(windowInput(120, { postOnStatusPage: true }), {
        principalId: null,
      })
      await deleteMaintenanceWindow(w.id)
      expect(await maintenanceIncidents()).toEqual([])
      expect((await listMaintenanceWindows()).windows).toEqual([])
    })
  })

  it('refuses a window that has already ended, or with no monitors', async () => {
    await expect(createMaintenanceWindow(windowInput(-120), { principalId: null })).rejects.toThrow(
      'This window ends in the past'
    )
    await expect(
      createMaintenanceWindow(windowInput(60, { componentIds: [] }), { principalId: null })
    ).rejects.toThrow('Add at least one monitor')
    await expect(
      createMaintenanceWindow(windowInput(60, { postOnStatusPage: true, message: ' ' }), {
        principalId: null,
      })
    ).rejects.toThrow('Add a message to visitors')
  })
})
