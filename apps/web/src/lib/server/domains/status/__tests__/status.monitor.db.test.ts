/**
 * Monitor transitions against real Postgres: the epoch fence, the quorum over
 * stored source verdicts, opening, resuming and closing downtimes, the First
 * Up stamp, the config edit reset and the team events, inside the fixture's
 * always-rolled-back transaction.
 *
 * The global `db` is the guarded fixture handle, so any use of it inside the
 * transition's transaction (instead of the transaction handle) fails the test.
 * Two transitions racing on separate connections are in
 * status.monitor-race.db.test.ts.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type StatusComponentId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  and,
  asc,
  eq,
  events,
  isNull,
  statusComponents,
  statusMonitorDowntimes,
  statusMonitorProberClaims,
  statusMonitorSources,
  statusMonitorSourceState,
  statusMonitorState,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

import {
  MIN_HOLD_MS,
  RESUME_WINDOW_MS,
  computePostAt,
  recordSourceVerdict,
  resetMonitorForCheckChange,
  type RecordSourceVerdictInput,
} from '../status.monitor'
import { singleDatabaseSourceRegistry, type SourceAvailability } from '../status.monitor-sources'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db
      .select({ id: statusMonitorDowntimes.id, reason: statusMonitorDowntimes.endReason })
      .from(statusMonitorDowntimes)
      .limit(0)
  },
})

const MIN = 60_000
const EPOCH = 7
const LIVE: SourceAvailability = { kind: 'probe', leaseLive: true, breakerClosed: true }
const DARK: SourceAvailability = { kind: 'probe', leaseLive: false, breakerClosed: true }
const SOURCES = ['loc_a', 'loc_b', 'loc_c']

let monitor: StatusComponentId

async function addMonitor(
  values: Partial<typeof statusComponents.$inferInsert> = {}
): Promise<StatusComponentId> {
  const [row] = await testDb
    .insert(statusComponents)
    .values({
      name: 'Acme API',
      checkType: 'http',
      checkConfig: { url: 'https://example.com/health' },
      intervalSeconds: 60,
      checkSources: ['loc_a'],
      ...values,
    })
    .returning({ id: statusComponents.id })
  return row.id
}

function verdict(overrides: Partial<RecordSourceVerdictInput> = {}): RecordSourceVerdictInput {
  const observedAt = new Date()
  return {
    workspace: null,
    componentId: monitor,
    sourceId: 'loc_a',
    verdict: 'down',
    epoch: EPOCH,
    configRevision: 0,
    observedAt,
    firstFailedAt: new Date(observedAt.getTime() - MIN),
    rootCause: 'Connection timed out after 10 s',
    sample: { method: 'GET', url: 'https://example.com/health', statusLine: null },
    availability: { loc_a: LIVE, loc_b: LIVE, loc_c: LIVE },
    ...overrides,
  }
}

async function monitorState() {
  return testDb.query.statusMonitorState.findFirst({
    where: eq(statusMonitorState.componentId, monitor),
  })
}

async function downtimes() {
  return testDb
    .select()
    .from(statusMonitorDowntimes)
    .where(eq(statusMonitorDowntimes.componentId, monitor))
    .orderBy(asc(statusMonitorDowntimes.startedAt))
}

async function sourceRows() {
  return testDb
    .select()
    .from(statusMonitorSourceState)
    .where(eq(statusMonitorSourceState.componentId, monitor))
}

/** Nothing a stale or stray verdict could vote or announce with. */
async function expectNoVerdictStored() {
  expect(await sourceRows()).toEqual([])
  expect(await downtimes()).toEqual([])
  expect(await monitorEvents()).toEqual([])
}

async function monitorEvents() {
  return testDb.select().from(events).where(eq(events.entityId, monitor)).orderBy(asc(events.id))
}

async function component() {
  const [row] = await testDb
    .select({
      configRevision: statusComponents.configRevision,
      firstUpAt: statusComponents.firstUpAt,
      status: statusComponents.status,
      publishedCheckState: statusComponents.publishedCheckState,
    })
    .from(statusComponents)
    .where(eq(statusComponents.id, monitor))
  return row
}

async function backdateClosedDowntime(endedAgoMs: number) {
  await testDb
    .update(statusMonitorDowntimes)
    .set({ endedAt: new Date(Date.now() - endedAgoMs) })
    .where(eq(statusMonitorDowntimes.componentId, monitor))
}

function near(date: Date | null | undefined, expected: number, slackMs = 5_000) {
  expect(date).toBeInstanceOf(Date)
  expect(Math.abs(date!.getTime() - expected)).toBeLessThan(slackMs)
}

describe.skipIf(!fixture.available)('monitor transitions (real Postgres)', () => {
  beforeEach(async () => {
    await fixture.begin()
    for (const id of SOURCES) {
      await testDb.insert(statusMonitorSources).values({ id, kind: 'probe' }).onConflictDoNothing()
      await testDb
        .insert(statusMonitorProberClaims)
        .values({ sourceId: id, proberEpoch: EPOCH })
        .onConflictDoUpdate({
          target: statusMonitorProberClaims.sourceId,
          set: { proberEpoch: EPOCH },
        })
    }
    monitor = await addMonitor()
  })
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  describe('the epoch fence', () => {
    it('writes nothing for a stale epoch', async () => {
      const result = await recordSourceVerdict(verdict({ epoch: EPOCH - 1 }))
      expect(result).toEqual({ written: false, reason: 'stale_epoch' })
      expect(await monitorState()).toBeUndefined()
      expect(await downtimes()).toEqual([])
      expect(await monitorEvents()).toEqual([])
      const rows = await testDb
        .select()
        .from(statusMonitorSourceState)
        .where(eq(statusMonitorSourceState.componentId, monitor))
      expect(rows).toEqual([])
    })

    it('writes nothing for an epoch the claim has not stamped yet', async () => {
      const result = await recordSourceVerdict(verdict({ epoch: EPOCH + 1 }))
      expect(result).toEqual({ written: false, reason: 'stale_epoch' })
      expect(await monitorState()).toBeUndefined()
    })

    it('writes nothing for a source with no claim row', async () => {
      await testDb
        .delete(statusMonitorProberClaims)
        .where(eq(statusMonitorProberClaims.sourceId, 'loc_a'))
      const result = await recordSourceVerdict(verdict())
      expect(result).toEqual({ written: false, reason: 'stale_epoch' })
      expect(await downtimes()).toEqual([])
    })
  })

  describe('what is not a checked monitor', () => {
    it.each([
      ['a manual component', { checkType: 'manual' as const }],
      ['a paused monitor', { pausedAt: new Date() }],
      ['a deleted monitor', { deletedAt: new Date() }],
    ])('writes nothing for %s', async (_label, values) => {
      monitor = await addMonitor(values)
      const result = await recordSourceVerdict(verdict())
      expect(result).toEqual({ written: false, reason: 'not_monitored' })
      expect(await monitorState()).toBeUndefined()
      expect(await downtimes()).toEqual([])
    })

    it('writes nothing for a source the monitor is not checked from', async () => {
      const result = await recordSourceVerdict(verdict({ sourceId: 'loc_b' }))
      expect(result).toEqual({ written: false, reason: 'source_not_assigned' })
      await expectNoVerdictStored()
    })

    it('writes nothing for a verdict against an older check', async () => {
      await testDb
        .update(statusComponents)
        .set({ configRevision: 3 })
        .where(eq(statusComponents.id, monitor))
      const result = await recordSourceVerdict(verdict({ configRevision: 2 }))
      expect(result).toEqual({ written: false, reason: 'stale_config' })
      await expectNoVerdictStored()
    })
  })

  describe('1 of 1', () => {
    it('a Down opens a Not posted downtime with the three moments', async () => {
      const input = verdict()
      const result = await recordSourceVerdict(input)
      expect(result).toMatchObject({ written: true, transition: 'down' })

      const [downtime] = await downtimes()
      expect(result).toMatchObject({ downtimeId: downtime.id })
      expect(downtime).toMatchObject({
        state: 'not_posted',
        endedAt: null,
        endReason: null,
        startedAt: input.firstFailedAt,
        configRevision: 0,
        confirmingSources: ['loc_a'],
        rootCause: 'Connection timed out after 10 s',
        sample: { method: 'GET', url: 'https://example.com/health', statusLine: null },
        draftTitle: 'Acme API is down',
        incidentId: null,
      })
      expect(downtime.draftBody).toContain('Acme API')
      near(downtime.confirmedAt, Date.now())
      expect(downtime.postAt).toEqual(computePostAt(downtime.startedAt, downtime.confirmedAt!, 10))

      const state = await monitorState()
      expect(state).toMatchObject({
        state: 'down',
        quorumRequired: 1,
        quorumTotal: 1,
        quorumSourceIds: ['loc_a'],
      })
      expect(state!.confirmedAt).toEqual(downtime.confirmedAt)
    })

    it('drafts with the name on the status page', async () => {
      monitor = await addMonitor({ name: 'api-prod-1', publicName: 'Acme API' })
      await recordSourceVerdict(verdict())
      const [downtime] = await downtimes()
      expect(downtime.draftTitle).toBe('Acme API is down')
      expect(downtime.draftBody).not.toContain('api-prod-1')
    })

    it('never touches the public status', async () => {
      const before = await component()
      await recordSourceVerdict(verdict())
      await recordSourceVerdict(verdict({ verdict: 'up', firstFailedAt: null }))
      const after = await component()
      expect(after.status).toBe(before.status)
      expect(after.publishedCheckState).toBe(before.publishedCheckState)
    })

    it('a Down from an unavailable source confirms nothing', async () => {
      const result = await recordSourceVerdict(verdict({ availability: { loc_a: DARK } }))
      expect(result).toEqual({ written: true, transition: null, downtimeId: null })
      expect(await downtimes()).toEqual([])
      expect((await monitorState())?.state).toBe('pending')
    })

    it('a source with no availability given counts as unavailable', async () => {
      const result = await recordSourceVerdict(verdict({ availability: {} }))
      expect(result).toMatchObject({ transition: null })
      expect(await downtimes()).toEqual([])
    })

    it('an Up from an unavailable source recovers once it is re-sent available', async () => {
      await recordSourceVerdict(verdict())
      const dark = await recordSourceVerdict(
        verdict({ verdict: 'up', firstFailedAt: null, availability: { loc_a: DARK } })
      )
      expect(dark).toEqual({ written: true, transition: null, downtimeId: null })
      expect((await monitorState())?.state).toBe('down')

      // The verdict is already Up; re-sending it with the source available
      // is what recovers the monitor.
      const again = await recordSourceVerdict(verdict({ verdict: 'up', firstFailedAt: null }))
      expect(again).toMatchObject({ transition: 'up' })
      expect((await downtimes())[0].endReason).toBe('recovered')
    })

    it('an open breaker holds a Down but never a recovery', async () => {
      const OPEN: SourceAvailability = { kind: 'probe', leaseLive: true, breakerClosed: false }
      const held = await recordSourceVerdict(verdict({ availability: { loc_a: OPEN } }))
      expect(held).toEqual({ written: true, transition: null, downtimeId: null })
      expect(await downtimes()).toEqual([])

      await recordSourceVerdict(verdict())
      const up = await recordSourceVerdict(
        verdict({ verdict: 'up', firstFailedAt: null, availability: { loc_a: OPEN } })
      )
      expect(up).toMatchObject({ written: true, transition: 'up' })
      expect((await monitorState())?.state).toBe('up')
      expect((await downtimes())[0].endReason).toBe('recovered')
    })

    it('Up closes the downtime, which stays Not posted', async () => {
      await recordSourceVerdict(verdict())
      const result = await recordSourceVerdict(verdict({ verdict: 'up', firstFailedAt: null }))
      const [downtime] = await downtimes()
      expect(result).toEqual({ written: true, transition: 'up', downtimeId: downtime.id })
      expect(downtime.state).toBe('not_posted')
      expect(downtime.endReason).toBe('recovered')
      near(downtime.endedAt, Date.now())
      expect((await monitorState())?.state).toBe('up')
    })

    it('a repeated verdict changes nothing', async () => {
      await recordSourceVerdict(verdict())
      const result = await recordSourceVerdict(verdict())
      expect(result).toEqual({ written: true, transition: null, downtimeId: null })
      expect(await downtimes()).toHaveLength(1)
      expect((await monitorEvents()).map((e) => e.type)).toEqual(['status.monitor_down'])
    })

    it('a re-asserted Down keeps the earliest first failure', async () => {
      const early = new Date(Date.now() - 4 * MIN)
      await recordSourceVerdict(verdict({ availability: { loc_a: DARK }, firstFailedAt: early }))
      await recordSourceVerdict(verdict({ firstFailedAt: new Date(Date.now() - MIN) }))
      const [row] = await testDb
        .select()
        .from(statusMonitorSourceState)
        .where(eq(statusMonitorSourceState.componentId, monitor))
      expect(row.firstFailedAt).toEqual(early)
      const [downtime] = await downtimes()
      expect(downtime.startedAt).toEqual(early)
    })
  })

  describe('post_at', () => {
    it('is the later of started_at + the escalation window and confirmed_at + 5 minutes', () => {
      const confirmed = new Date('2026-12-01T09:42:00Z')
      // Confirmed quickly: the escalation window decides.
      expect(computePostAt(new Date('2026-12-01T09:41:00Z'), confirmed, 10)).toEqual(
        new Date('2026-12-01T09:51:00Z')
      )
      // Confirmed slowly: the team still gets 5 minutes.
      expect(computePostAt(new Date('2026-12-01T09:20:00Z'), confirmed, 10)).toEqual(
        new Date('2026-12-01T09:47:00Z')
      )
      // Exactly equal.
      expect(computePostAt(new Date('2026-12-01T09:37:00Z'), confirmed, 10)).toEqual(
        new Date('2026-12-01T09:47:00Z')
      )
      expect(MIN_HOLD_MS).toBe(5 * MIN)
    })

    it('uses the monitor escalation window on a quick confirmation', async () => {
      monitor = await addMonitor({ escalationMinutes: 15 })
      const firstFailedAt = new Date(Date.now() - 2 * MIN)
      await recordSourceVerdict(verdict({ firstFailedAt }))
      const [downtime] = await downtimes()
      expect(downtime.postAt).toEqual(new Date(firstFailedAt.getTime() + 15 * MIN))
    })

    it('holds 5 minutes after a slow confirmation', async () => {
      await recordSourceVerdict(verdict({ firstFailedAt: new Date(Date.now() - 40 * MIN) }))
      const [downtime] = await downtimes()
      expect(downtime.postAt).toEqual(new Date(downtime.confirmedAt!.getTime() + MIN_HOLD_MS))
    })

    it('never starts a downtime after its confirmation', async () => {
      await recordSourceVerdict(verdict({ firstFailedAt: new Date(Date.now() + 10 * MIN) }))
      const [downtime] = await downtimes()
      expect(downtime.startedAt.getTime()).toBeLessThanOrEqual(downtime.confirmedAt!.getTime())
    })
  })

  describe('repeated short outages', () => {
    it('a Down within 10 minutes of recovering resumes the same downtime', async () => {
      await recordSourceVerdict(verdict())
      await recordSourceVerdict(verdict({ verdict: 'up', firstFailedAt: null }))
      await backdateClosedDowntime(RESUME_WINDOW_MS - MIN)
      await testDb
        .update(statusMonitorDowntimes)
        .set({ confirmedAt: new Date(Date.now() - RESUME_WINDOW_MS) })
        .where(eq(statusMonitorDowntimes.componentId, monitor))
      const [first] = await downtimes()

      const result = await recordSourceVerdict(verdict())
      const rows = await downtimes()
      expect(rows).toHaveLength(1)
      expect(result).toMatchObject({ transition: 'down', downtimeId: first.id })
      expect(rows[0]).toMatchObject({
        endedAt: null,
        endReason: null,
        startedAt: first.startedAt,
        postAt: first.postAt,
        state: 'not_posted',
      })
      // Confirmed again now: the guard judges it from this confirmation.
      expect(rows[0].confirmedAt!.getTime()).toBeGreaterThan(first.confirmedAt!.getTime())
      const down = (await monitorEvents()).filter((e) => e.type === 'status.monitor_down')
      expect(down.map((e) => e.payload)).toMatchObject([{ resumed: false }, { resumed: true }])
    })

    it('a downtime from before groups were recorded on it still resumes for an ungrouped monitor', async () => {
      await recordSourceVerdict(verdict({ rootCause: 'HTTP 503' }))
      await recordSourceVerdict(verdict({ verdict: 'up', firstFailedAt: null }))
      await testDb
        .update(statusMonitorDowntimes)
        .set({ groupId: null })
        .where(eq(statusMonitorDowntimes.componentId, monitor))
      const [first] = await downtimes()

      const result = await recordSourceVerdict(verdict({ rootCause: 'HTTP 504' }))
      expect(result).toMatchObject({ transition: 'down', downtimeId: first.id })
      const rows = await downtimes()
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ endedAt: null, rootCause: 'HTTP 504' })
    })

    it("a resumed downtime carries the new Down's root cause, not the old one", async () => {
      await recordSourceVerdict(verdict({ rootCause: 'HTTP 503' }))
      await recordSourceVerdict(verdict({ verdict: 'up', firstFailedAt: null }))
      const sample = {
        method: 'GET',
        url: 'https://example.com/health',
        statusLine: 'HTTP/1.1 504 Gateway Timeout',
        bodyExcerpt: null,
      }
      await recordSourceVerdict(verdict({ rootCause: 'HTTP 504', sample }))
      const rows = await downtimes()
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ endedAt: null, rootCause: 'HTTP 504', sample })
    })

    it('a Down more than 10 minutes after recovering opens a new downtime', async () => {
      await recordSourceVerdict(verdict())
      await recordSourceVerdict(verdict({ verdict: 'up', firstFailedAt: null }))
      await backdateClosedDowntime(RESUME_WINDOW_MS + MIN)
      await recordSourceVerdict(verdict())
      const rows = await downtimes()
      expect(rows).toHaveLength(2)
      expect(rows.filter((r) => r.endedAt === null)).toHaveLength(1)
    })

    it.each([
      ['posted', { state: 'posted' as const }],
      ['dismissed', { state: 'dismissed' as const }],
      ['closed by a check change', { endReason: 'check_changed' as const }],
      ['on an older check', { configRevision: -1 }],
    ])('does not resume a downtime that was %s', async (_label, values) => {
      await recordSourceVerdict(verdict())
      await recordSourceVerdict(verdict({ verdict: 'up', firstFailedAt: null }))
      await testDb
        .update(statusMonitorDowntimes)
        .set(values)
        .where(eq(statusMonitorDowntimes.componentId, monitor))
      await recordSourceVerdict(verdict())
      expect(await downtimes()).toHaveLength(2)
    })
  })

  describe('first Up', () => {
    it('is stamped on the first Up and kept after later ones', async () => {
      expect((await component()).firstUpAt).toBeNull()
      await recordSourceVerdict(verdict({ verdict: 'up', firstFailedAt: null }))
      const first = (await component()).firstUpAt
      near(first, Date.now())

      await recordSourceVerdict(verdict())
      await recordSourceVerdict(verdict({ verdict: 'up', firstFailedAt: null }))
      expect((await component()).firstUpAt).toEqual(first)
    })

    it('a Down before any Up says so', async () => {
      await recordSourceVerdict(verdict())
      expect((await component()).firstUpAt).toBeNull()
      const [event] = await monitorEvents()
      expect(event.payload).toMatchObject({ neverUp: true })

      await recordSourceVerdict(verdict({ verdict: 'up', firstFailedAt: null }))
      await backdateClosedDowntime(RESUME_WINDOW_MS + MIN)
      await recordSourceVerdict(verdict())
      const down = (await monitorEvents()).filter((e) => e.type === 'status.monitor_down')
      expect(down[1].payload).toMatchObject({ neverUp: false })
    })
  })

  describe('2 of 3', () => {
    beforeEach(async () => {
      monitor = await addMonitor({ checkSources: SOURCES })
    })

    it('one Down changes nothing; two confirm it from the earliest first failure', async () => {
      const t = Date.now()
      await recordSourceVerdict(verdict({ firstFailedAt: new Date(t - 3 * MIN) }))
      expect(await downtimes()).toEqual([])

      const result = await recordSourceVerdict(
        verdict({ sourceId: 'loc_b', firstFailedAt: new Date(t - 5 * MIN) })
      )
      expect(result).toMatchObject({ transition: 'down' })
      const [downtime] = await downtimes()
      expect(downtime.startedAt).toEqual(new Date(t - 5 * MIN))
      expect(downtime.confirmingSources).toEqual(['loc_a', 'loc_b'])
      expect(await monitorState()).toMatchObject({ quorumRequired: 2, quorumTotal: 3 })
    })

    it('a dark source never flips the monitor to Up', async () => {
      await recordSourceVerdict(verdict())
      await recordSourceVerdict(verdict({ sourceId: 'loc_b' }))
      expect((await monitorState())?.state).toBe('down')

      // loc_c goes dark, then loc_a recovers: loc_b's Down plus the dark
      // source could still make two, so the monitor stays Down.
      const darkC = { loc_a: LIVE, loc_b: LIVE, loc_c: DARK }
      const result = await recordSourceVerdict(
        verdict({ verdict: 'up', firstFailedAt: null, availability: darkC })
      )
      expect(result).toMatchObject({ transition: null })
      expect((await monitorState())?.state).toBe('down')
      const [downtime] = await downtimes()
      expect(downtime.endedAt).toBeNull()
    })

    it('a source that has not reported yet holds a recovery back', async () => {
      // A new monitor: loc_a says Up while loc_b and loc_c have no row, so 0
      // Down + 2 silent is not fewer than 2. Once loc_b says Up too, 0 Down + 1
      // silent is, so it is Up.
      await recordSourceVerdict(verdict({ verdict: 'up', firstFailedAt: null }))
      expect((await monitorState())?.state).toBe('pending')
      await recordSourceVerdict(verdict({ sourceId: 'loc_b', verdict: 'up', firstFailedAt: null }))
      expect((await monitorState())?.state).toBe('up')
    })

    it('a first Down with two sources silent leaves the monitor Pending', async () => {
      await recordSourceVerdict(verdict())
      expect((await monitorState())?.state).toBe('pending')
      expect((await component()).firstUpAt).toBeNull()
    })

    it('a dark source with an earlier failure does not set started_at', async () => {
      const t = Date.now()
      const darkC = { loc_a: LIVE, loc_b: LIVE, loc_c: DARK }
      await recordSourceVerdict(
        verdict({ sourceId: 'loc_c', firstFailedAt: new Date(t - 20 * MIN), availability: darkC })
      )
      await recordSourceVerdict(
        verdict({ firstFailedAt: new Date(t - 3 * MIN), availability: darkC })
      )
      await recordSourceVerdict(
        verdict({ sourceId: 'loc_b', firstFailedAt: new Date(t - 2 * MIN), availability: darkC })
      )
      const [downtime] = await downtimes()
      expect(downtime.startedAt).toEqual(new Date(t - 3 * MIN))
      expect(downtime.confirmingSources).toEqual(['loc_a', 'loc_b'])
    })
  })

  describe('events', () => {
    it('writes status.monitor_down and status.monitor_up for the team', async () => {
      await recordSourceVerdict(verdict())
      await recordSourceVerdict(verdict({ verdict: 'up', firstFailedAt: null }))
      const [down, up] = await monitorEvents()
      const [downtime] = await downtimes()

      expect(down).toMatchObject({ type: 'status.monitor_down', entityType: 'status_component' })
      expect(down.payload).toEqual({
        version: 1,
        componentId: monitor,
        componentName: 'Acme API',
        downtimeId: downtime.id,
        startedAt: downtime.startedAt.toISOString(),
        confirmedAt: downtime.confirmedAt!.toISOString(),
        postAt: downtime.postAt!.toISOString(),
        rootCause: 'Connection timed out after 10 s',
        confirmingSourceIds: ['loc_a'],
        uncountedSourceIds: [],
        quorumRequired: 1,
        quorumTotal: 1,
        configRevision: 0,
        neverUp: true,
        resumed: false,
      })
      // The sample is for status_page.manage holders only; events never carry it.
      expect(JSON.stringify(down.payload)).not.toContain('example.com/health')

      expect(up).toMatchObject({ type: 'status.monitor_up', entityType: 'status_component' })
      expect(up.payload).toEqual({
        version: 1,
        componentId: monitor,
        componentName: 'Acme API',
        previousState: 'down',
        downtimeId: downtime.id,
        startedAt: downtime.startedAt.toISOString(),
        endedAt: downtime.endedAt!.toISOString(),
        // Not posted, so there is no incident to resolve.
        incidentId: null,
        incidentResolved: false,
      })
    })

    it('a first Up names the state it left and no downtime', async () => {
      await recordSourceVerdict(verdict({ verdict: 'up', firstFailedAt: null }))
      const [up] = await monitorEvents()
      expect(up.payload).toMatchObject({
        previousState: 'pending',
        downtimeId: null,
        startedAt: null,
      })
    })

    it('a verdict that changes nothing writes no event', async () => {
      monitor = await addMonitor({ checkSources: SOURCES })
      await recordSourceVerdict(verdict())
      expect(await monitorEvents()).toEqual([])
    })
  })

  describe('config edits reset', () => {
    it('bumps the revision, goes Pending, clears first Up and closes the Not posted downtime', async () => {
      await recordSourceVerdict(verdict({ verdict: 'up', firstFailedAt: null }))
      await recordSourceVerdict(verdict())
      expect((await component()).firstUpAt).not.toBeNull()

      const result = await testDb.transaction((tx) => resetMonitorForCheckChange(monitor, tx))
      const [downtime] = await downtimes()
      expect(result).toEqual({ configRevision: 1, closedDowntimeId: downtime.id })

      expect(await component()).toMatchObject({ configRevision: 1, firstUpAt: null })
      expect(await monitorState()).toMatchObject({ state: 'pending', quorumSourceIds: [] })
      expect(downtime).toMatchObject({ state: 'not_posted', endReason: 'check_changed' })
      near(downtime.endedAt, Date.now())
      const sourceRows = await testDb
        .select()
        .from(statusMonitorSourceState)
        .where(eq(statusMonitorSourceState.componentId, monitor))
      expect(sourceRows).toMatchObject([{ verdict: 'unknown', firstFailedAt: null }])
    })

    it('a verdict against the old check writes nothing after the reset', async () => {
      await testDb.transaction((tx) => resetMonitorForCheckChange(monitor, tx))
      const stale = await recordSourceVerdict(verdict({ verdict: 'up', firstFailedAt: null }))
      expect(stale).toEqual({ written: false, reason: 'stale_config' })
      expect((await component()).firstUpAt).toBeNull()

      const fresh = await recordSourceVerdict(
        verdict({ verdict: 'up', firstFailedAt: null, configRevision: 1 })
      )
      expect(fresh).toMatchObject({ transition: 'up' })
    })

    it('the old check votes nothing on the new one', async () => {
      monitor = await addMonitor({ checkSources: SOURCES })
      await recordSourceVerdict(verdict())
      await recordSourceVerdict(verdict({ sourceId: 'loc_b' }))
      await testDb.transaction((tx) => resetMonitorForCheckChange(monitor, tx))
      // One Down on the new check; the old Down from loc_b no longer counts.
      await recordSourceVerdict(verdict({ sourceId: 'loc_c', configRevision: 1 }))
      expect((await monitorState())?.state).toBe('pending')
      const open = await testDb
        .select()
        .from(statusMonitorDowntimes)
        .where(
          and(
            eq(statusMonitorDowntimes.componentId, monitor),
            isNull(statusMonitorDowntimes.endedAt)
          )
        )
      expect(open).toEqual([])
    })

    it('leaves a posted downtime open, and a new Down reuses it', async () => {
      await recordSourceVerdict(verdict())
      await testDb
        .update(statusMonitorDowntimes)
        .set({ state: 'posted' })
        .where(eq(statusMonitorDowntimes.componentId, monitor))
      const result = await testDb.transaction((tx) => resetMonitorForCheckChange(monitor, tx))
      expect(result.closedDowntimeId).toBeNull()

      const [posted] = await downtimes()
      expect(posted.endedAt).toBeNull()
      const again = await recordSourceVerdict(verdict({ configRevision: 1 }))
      expect(again).toMatchObject({ transition: 'down', downtimeId: posted.id })
      expect(await downtimes()).toHaveLength(1)
    })

    it('starts a monitor that has never been checked as Pending', async () => {
      const result = await testDb.transaction((tx) => resetMonitorForCheckChange(monitor, tx))
      expect(result).toEqual({ configRevision: 1, closedDowntimeId: null })
      expect((await monitorState())?.state).toBe('pending')
    })
  })

  it('the single-database registry lists every source, the built-in one included', async () => {
    await testDb
      .update(statusMonitorSources)
      .set({ enabled: false, breakerOpenUntil: new Date('2026-12-01T09:00:00Z') })
      .where(eq(statusMonitorSources.id, 'loc_c'))
    const listed = await singleDatabaseSourceRegistry.listSources()
    expect(listed.map((s) => s.id)).toEqual(expect.arrayContaining(['builtin', ...SOURCES]))
    expect(listed.find((s) => s.id === 'loc_c')).toEqual({
      id: 'loc_c',
      kind: 'probe',
      label: null,
      region: null,
      enabled: false,
      shardCount: 1,
      breakerOpenUntil: new Date('2026-12-01T09:00:00Z'),
    })
  })

  it('a disabled source is not assigned, so its verdict writes nothing', async () => {
    monitor = await addMonitor({ checkSources: SOURCES })
    await testDb
      .update(statusMonitorSources)
      .set({ enabled: false })
      .where(eq(statusMonitorSources.id, 'loc_c'))
    const result = await recordSourceVerdict(verdict({ sourceId: 'loc_c' }))
    expect(result).toEqual({ written: false, reason: 'source_not_assigned' })
    // Two assigned now: Down needs both.
    await recordSourceVerdict(verdict())
    expect((await monitorState())?.state).toBe('pending')
    await recordSourceVerdict(verdict({ sourceId: 'loc_b' }))
    expect(await monitorState()).toMatchObject({ state: 'down', quorumTotal: 2 })
  })

  it('the partial unique index refuses a second open downtime', async () => {
    await recordSourceVerdict(verdict())
    const second = testDb.transaction((tx) =>
      tx.insert(statusMonitorDowntimes).values({
        id: createId('status_downtime'),
        componentId: monitor,
        startedAt: new Date(),
      })
    )
    await expect(second).rejects.toMatchObject({ cause: { code: '23505' } })
  })
})
