/**
 * Heartbeat monitors against real Postgres, inside the fixture's
 * always-rolled-back transaction: the ping token, pings and their throttle,
 * the miss sweep on a fake clock, ingest liveness holding a miss, recovery,
 * rotate, pause and the plan limit.
 *
 * The global `db` is the guarded fixture handle, so a read on it inside a
 * write's transaction (instead of the transaction handle) fails the test.
 */
import { createHash } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusComponentId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  and,
  eq,
  isNull,
  statusComponents,
  statusIngestLiveness,
  statusMaintenanceWindows,
  statusMonitorDowntimes,
  statusMonitorSourceState,
  statusMonitorState,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/config')>()),
  getBaseUrl: () => 'https://acme.example.com',
}))

import { TierLimitError } from '@/lib/server/errors/tier-limit-error'
import { OSS_TIER_LIMITS, type TierLimits } from '@/lib/server/domains/settings/tier-limits.types'
import type { MonitorSettingsInput } from '@/lib/shared/status-monitor-config'
import {
  createStatusComponent,
  setStatusMonitorPaused,
  updateStatusComponent,
  type MonitorWriteDeps,
} from '../status.monitors'
import { recordSourceVerdict, releaseMaintenanceHold } from '../status.monitor'
import {
  HEARTBEAT_MISSED_ROOT_CAUSE,
  __resetHeartbeatThrottleForTests,
  acceptHeartbeatPing,
  nextHeartbeatMissAt,
  rotateHeartbeatPingUrl,
  runHeartbeatSweep,
} from '../status.heartbeat'
import type postgres from 'postgres'
import {
  boundByArrival,
  createRegistryIngestLiveness,
  databaseIngestLiveness,
  type IngestLivenessStore,
} from '../status.ingest-liveness'
import { clearFleetStateRefusal, fleetStateRefusals } from '../status.fleet-state'
import { HEARTBEAT_EPOCH, HEARTBEAT_SOURCE_ID } from '../status.monitor-sources'
import { generateHeartbeatToken } from '../monitor/heartbeat-token'
import type { MonitorSourceRegistry } from '../status.monitor-sources'

/** Every statement the suite sends, to count the monitor reads a flood causes. */
const statements: string[] = []
const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db
      .select({ id: statusIngestLiveness.role, since: statusIngestLiveness.aliveSince })
      .from(statusIngestLiveness)
      .limit(0)
  },
  logger: { logQuery: (query) => statements.push(query) },
})
/** Statements since the count was reset that read or write a monitor's token row. */
const monitorReads = () => statements.filter((q) => q.includes('"status_monitor_state"')).length

const registry: MonitorSourceRegistry = {
  listSources: async () => [
    {
      id: 'builtin',
      kind: 'probe',
      label: null,
      region: null,
      enabled: true,
      shardCount: 1,
      breakerOpenUntil: null,
    },
  ],
  openBreaker: async () => null,
}

function deps(limits: Partial<TierLimits> = {}): MonitorWriteDeps {
  return { registry, limits: async () => ({ ...OSS_TIER_LIMITS, ...limits }) }
}

const MINUTE = 60_000
/** A day ago, on a minute: the fake clock runs in the past, before the real one. */
const T0 = Math.floor((Date.now() - 24 * 60 * MINUTE) / MINUTE) * MINUTE
const at = (ms: number) => new Date(T0 + ms)

/** Ingest alive since long before T0, unless a test says otherwise. */
let aliveSince: Date | null = new Date(T0 - 60 * MINUTE)
const liveness: IngestLivenessStore = {
  stamp: async () => {},
  aliveSince: async () => aliveSince,
}

const clientOf = (i: number) => `10.0.${Math.floor(i / 256)}.${i % 256}`
const ping = (token: string, ms: number) => acceptHeartbeatPing(token, at(ms))
const sweep = (ms: number) => runHeartbeatSweep(at(ms), liveness)

function tokenOf(pingUrl: string | undefined): string {
  expect(pingUrl).toMatch(
    /^https:\/\/acme\.example\.com\/api\/v1\/status\/heartbeat\/[0-9a-f]{64}$/
  )
  return pingUrl!.slice(pingUrl!.lastIndexOf('/') + 1)
}

async function heartbeat(settings: MonitorSettingsInput = {}, limits: Partial<TierLimits> = {}) {
  const row = await createStatusComponent(
    {
      name: 'Nightly backup',
      monitor: { checkType: 'heartbeat', intervalSeconds: 60, ...settings },
    },
    deps(limits)
  )
  return { id: row.id, token: tokenOf(row.pingUrl), row }
}

async function state(id: StatusComponentId) {
  const [row] = await testDb
    .select()
    .from(statusMonitorState)
    .where(eq(statusMonitorState.componentId, id))
  return row
}

async function openDowntime(id: StatusComponentId) {
  const [row] = await testDb
    .select()
    .from(statusMonitorDowntimes)
    .where(and(eq(statusMonitorDowntimes.componentId, id), isNull(statusMonitorDowntimes.endedAt)))
  return row
}

afterAll(() => fixture.close())

describe.skipIf(!fixture.available)('heartbeat monitors (real Postgres)', () => {
  beforeEach(async () => {
    await fixture.begin()
    __resetHeartbeatThrottleForTests()
    aliveSince = new Date(T0 - 60 * MINUTE)
  })
  afterEach(() => fixture.rollback())

  it('issues a ping URL once on create, storing only the hash of its token', async () => {
    const { id, token, row } = await heartbeat({ intervalSeconds: 3600 })
    expect(row.checkType).toBe('heartbeat')
    expect(row.checkConfig).toBeNull()
    expect(row.graceSeconds).toBe(360)
    const stored = await state(id)
    expect(stored.heartbeatTokenHash).toBe(createHash('sha256').update(token).digest('hex'))
    expect(stored.state).toBe('pending')
    expect(stored.lastPingAt).toBeNull()
    expect(JSON.stringify(stored)).not.toContain(token)

    // An edit that is not a switch to Heartbeat issues nothing.
    const edited = await updateStatusComponent(id, { monitor: { graceSeconds: 600 } }, deps())
    expect(edited.pingUrl).toBeUndefined()
    expect(edited.graceSeconds).toBe(600)
  })

  it('the first ping stores last_ping_at and brings the new monitor Up', async () => {
    const { id, token } = await heartbeat()
    expect(await ping(token, 0)).toBe('accepted')
    const stored = await state(id)
    expect(stored.lastPingAt).toEqual(at(0))
    expect(stored.state).toBe('up')
    const [component] = await testDb
      .select({ firstUpAt: statusComponents.firstUpAt })
      .from(statusComponents)
      .where(eq(statusComponents.id, id))
    expect(component.firstUpAt).not.toBeNull()
  })

  it('stores one ping per token per 10 seconds and answers the rest', async () => {
    const { id, token } = await heartbeat()
    expect(await ping(token, 0)).toBe('accepted')
    expect(await ping(token, 9_999)).toBe('throttled')
    expect((await state(id)).lastPingAt).toEqual(at(0))
    expect(await ping(token, 10_000)).toBe('accepted')
    expect((await state(id)).lastPingAt).toEqual(at(10_000))
  })

  it('refuses malformed and unknown tokens', async () => {
    const { token } = await heartbeat()
    expect(await ping('not-a-token', 0)).toBe('unknown')
    // Each a read apart, so the set is read again for it.
    expect(await ping(`${token.slice(0, 32)}${'0'.repeat(32)}`, 0)).toBe('unknown')
    expect(await ping('0'.repeat(64), 5_000)).toBe('unknown')
  })

  it('a flood of guesses from many addresses reads the token set at most once per interval and no monitor', async () => {
    const { token } = await heartbeat()
    expect(await acceptHeartbeatPing(token, at(0), '1.2.3.4')).toBe('accepted')
    const guess = (i: number) => `${token.slice(0, 32)}${i.toString(16).padStart(32, '0')}`
    statements.length = 0
    const outcomes = new Set<string>()
    for (let i = 0; i < 400; i++) {
      outcomes.add(await acceptHeartbeatPing(guess(i), at(1_000), clientOf(i)))
    }
    // Inside the interval since the set was read: no read at all, and each
    // is told to try again, as a token issued elsewhere just now would be.
    expect(outcomes).toEqual(new Set(['limited']))
    expect(monitorReads()).toBe(0)
    const after: string[] = []
    for (let i = 0; i < 400; i++) {
      after.push(await acceptHeartbeatPing(guess(400 + i), at(6_000), clientOf(i)))
    }
    // One read, and the guess it was read for is the one answered unknown.
    expect(after[0]).toBe('unknown')
    expect(new Set(after.slice(1))).toEqual(new Set(['limited']))
    expect(monitorReads()).toBe(1)
    // The real token is still remembered and keeps its throttle window.
    expect(await acceptHeartbeatPing(token, at(5_000), '1.2.3.4')).toBe('throttled')
    expect(await acceptHeartbeatPing(token, at(10_000), '1.2.3.4')).toBe('accepted')
  })

  it('guesses sent all at once from many addresses share one read of the token set', async () => {
    const { token } = await heartbeat()
    const guess = (i: number) => `${token.slice(0, 32)}${i.toString(16).padStart(32, '0')}`
    statements.length = 0
    const outcomes = await Promise.all(
      Array.from({ length: 400 }, (_, i) => acceptHeartbeatPing(guess(i), at(0), clientOf(i)))
    )
    // The first started the read and is answered unknown; the rest joined a
    // read that started before they arrived, so they are told to try again.
    expect(outcomes.filter((o) => o === 'unknown')).toHaveLength(1)
    expect(outcomes.filter((o) => o === 'limited')).toHaveLength(399)
    expect(monitorReads()).toBe(1)
  })

  it("one client's tokens that name no monitor are answered limited once it has sent a few", async () => {
    const { id, token } = await heartbeat()
    expect(await acceptHeartbeatPing(token, at(0), '1.2.3.4')).toBe('accepted')
    // Rotated here: the old hash stays in the set until it is read again, so
    // each ping of it is looked up and names no monitor.
    const { pingUrl } = await rotateHeartbeatPingUrl(id)
    const outcomes: string[] = []
    for (let i = 0; i < 40; i++) {
      outcomes.push(await acceptHeartbeatPing(token, at(20_000), '9.9.9.9'))
    }
    expect(outcomes.slice(0, 10).every((o) => o === 'unknown')).toBe(true)
    expect(outcomes.at(-1)).toBe('limited')
    // The same client's valid token is still taken.
    expect(await acceptHeartbeatPing(tokenOf(pingUrl), at(20_000), '9.9.9.9')).toBe('accepted')
  })

  it('guesses never refuse a valid token, even from the address that sent them', async () => {
    const { token } = await heartbeat()
    const guess = (i: number) => `${token.slice(0, 32)}${i.toString(16).padStart(32, '0')}`
    for (let i = 0; i < 70; i++) {
      await acceptHeartbeatPing(guess(i), at(0), clientOf(Math.floor(i / 10)))
    }
    expect(await acceptHeartbeatPing(guess(999), at(0), clientOf(0))).toBe('limited')
    // The real job's first ping, from a guesser's address and a clean one.
    expect(await acceptHeartbeatPing(token, at(0), clientOf(0))).toBe('accepted')
    const other = await heartbeat()
    expect(await acceptHeartbeatPing(other.token, at(0), '1.2.3.4')).toBe('accepted')
  })

  it('a token issued by another process is taken after one read; the one it replaced is refused', async () => {
    const { id, token } = await heartbeat()
    expect(await acceptHeartbeatPing(token, at(0))).toBe('accepted')
    // Another process rotates the token.
    const issued = generateHeartbeatToken(id)
    await testDb
      .update(statusMonitorState)
      .set({ heartbeatTokenHash: issued.hash })
      .where(eq(statusMonitorState.componentId, id))
    statements.length = 0
    expect(await acceptHeartbeatPing(issued.token, at(6_000))).toBe('accepted')
    // One read of the set, then the ping's own write.
    expect(monitorReads()).toBe(2)
    expect(await acceptHeartbeatPing(token, at(20_000))).toBe('unknown')
  })

  it('a token issued elsewhere since the last read is told to try again, never that it does not exist', async () => {
    const { id, token } = await heartbeat()
    expect(await acceptHeartbeatPing(token, at(0))).toBe('accepted')
    const issued = generateHeartbeatToken(id)
    await testDb
      .update(statusMonitorState)
      .set({ heartbeatTokenHash: issued.hash })
      .where(eq(statusMonitorState.componentId, id))
    statements.length = 0
    // Inside the interval since the set was read: no read, and no 404.
    expect(await acceptHeartbeatPing(issued.token, at(1_000))).toBe('limited')
    expect(monitorReads()).toBe(0)
    expect(await acceptHeartbeatPing(issued.token, at(5_000))).toBe('accepted')
  })

  it('a 1-minute heartbeat pinged every minute never goes Down', async () => {
    const { id, token } = await heartbeat({ intervalSeconds: 60 })
    for (let minute = 0; minute < 180; minute++) {
      // Pings land anywhere inside their minute.
      const pingedAt = minute * MINUTE + ((minute * 7_919) % 50_000)
      expect(await ping(token, pingedAt)).toBe('accepted')
      expect((await sweep(minute * MINUTE + 59_999)).down).toBe(0)
    }
    expect((await state(id)).state).toBe('up')
    expect(await openDowntime(id)).toBeUndefined()
  })

  it('a miss past the period and grace confirms Down, and the next ping recovers it', async () => {
    const { id, token } = await heartbeat({ intervalSeconds: 60 })
    await ping(token, 0)
    expect(await nextHeartbeatMissAt(at(0), liveness)).toEqual(at(2 * MINUTE))
    expect(await sweep(2 * MINUTE - 1)).toEqual({ down: 0, held: 0 })
    expect(await sweep(2 * MINUTE)).toEqual({ down: 1, held: 0 })

    expect((await state(id)).state).toBe('down')
    const downtime = await openDowntime(id)
    expect(downtime.rootCause).toBe(HEARTBEAT_MISSED_ROOT_CAUSE)
    expect(downtime.confirmingSources).toEqual([HEARTBEAT_SOURCE_ID])
    // A Down monitor is not swept again, so it never sets a deadline.
    expect(await nextHeartbeatMissAt(at(3 * MINUTE), liveness)).toBeNull()

    expect(await ping(token, 5 * MINUTE)).toBe('accepted')
    expect((await state(id)).state).toBe('up')
    expect(await openDowntime(id)).toBeUndefined()
  })

  it('holds a miss while ingest is not alive, and restarts the window when it comes back', async () => {
    const { id, token } = await heartbeat({ intervalSeconds: 60 })
    await ping(token, 0)

    aliveSince = null
    // The sweep still runs, to hold the miss and say so.
    expect(await nextHeartbeatMissAt(at(5 * MINUTE), liveness)).toEqual(at(2 * MINUTE))
    expect(await sweep(5 * MINUTE)).toEqual({ down: 0, held: 1 })
    expect((await state(id)).state).toBe('up')

    // Ingest came back at 4:00: the job gets a full period and grace from then.
    aliveSince = at(4 * MINUTE)
    expect(await nextHeartbeatMissAt(at(5 * MINUTE), liveness)).toEqual(at(6 * MINUTE))
    expect(await sweep(6 * MINUTE - 1)).toEqual({ down: 0, held: 1 })
    expect(await sweep(6 * MINUTE)).toEqual({ down: 1, held: 0 })
    expect((await state(id)).state).toBe('down')
  })

  it('with a fleet id, holds a miss until a whole window has passed since the workspace arrived', async () => {
    const { id, token } = await heartbeat({ intervalSeconds: 60 })
    await ping(token, 0)
    // The fleet's ingest has been alive for an hour, but this workspace only
    // entered its directory at 4:00: pings sent before then went elsewhere.
    const arrived = boundByArrival(liveness, () => at(4 * MINUTE))
    expect(await nextHeartbeatMissAt(at(5 * MINUTE), arrived)).toEqual(at(6 * MINUTE))
    expect(await runHeartbeatSweep(at(5 * MINUTE), arrived)).toEqual({ down: 0, held: 1 })
    expect(await runHeartbeatSweep(at(6 * MINUTE - 1), arrived)).toEqual({ down: 0, held: 1 })
    expect((await state(id)).state).toBe('up')
    // A workspace the directory does not hold is never judged.
    const absent = boundByArrival(liveness, () => null)
    expect(await runHeartbeatSweep(at(6 * MINUTE), absent)).toEqual({ down: 0, held: 1 })
    expect(await runHeartbeatSweep(at(6 * MINUTE), arrived)).toEqual({ down: 1, held: 0 })
    expect((await state(id)).state).toBe('down')
  })

  it('with a fleet id and no per-fleet liveness table, confirms no Down and opens no downtime', async () => {
    const missing = (() =>
      Promise.reject(
        Object.assign(new Error('relation does not exist'), { code: '42P01' })
      )) as unknown as postgres.Sql
    const refused = createRegistryIngestLiveness(() => missing, 'fleet-a')
    try {
      const { id, token } = await heartbeat({ intervalSeconds: 60 })
      await ping(token, 0)
      expect(await nextHeartbeatMissAt(at(30 * MINUTE), refused)).toEqual(at(2 * MINUTE))
      expect(await runHeartbeatSweep(at(30 * MINUTE), refused)).toEqual({ down: 0, held: 1 })
      expect((await state(id)).state).toBe('up')
      expect(await openDowntime(id)).toBeUndefined()
      expect(fleetStateRefusals()).toContain('ingestLiveness')
    } finally {
      clearFleetStateRefusal('ingestLiveness')
    }
  })

  it('a Down judged on an older ping is stale once a newer ping is stored', async () => {
    const { id, token } = await heartbeat({ intervalSeconds: 60 })
    await ping(token, 0)
    await ping(token, MINUTE)
    const [component] = await testDb
      .select({ rev: statusComponents.configRevision })
      .from(statusComponents)
      .where(eq(statusComponents.id, id))
    const result = await recordSourceVerdict({
      workspace: null,
      componentId: id,
      sourceId: HEARTBEAT_SOURCE_ID,
      verdict: 'down',
      epoch: HEARTBEAT_EPOCH,
      configRevision: component.rev,
      observedAt: at(2 * MINUTE),
      firstFailedAt: at(MINUTE),
      rootCause: HEARTBEAT_MISSED_ROOT_CAUSE,
      sample: null,
      availability: { [HEARTBEAT_SOURCE_ID]: { kind: 'push', ingestAlive: true } },
      lastPingAt: at(0),
    })
    expect(result).toEqual({ written: false, reason: 'stale_ping' })
    expect((await state(id)).state).toBe('up')
  })

  describe('a miss while a maintenance window runs', () => {
    /** A silent one-off window over the monitor, running now (maintenance holds use the real clock). */
    async function runningWindow(id: StatusComponentId) {
      const start = new Date(Date.now() - 5 * MINUTE)
      const [row] = await testDb
        .insert(statusMaintenanceWindows)
        .values({
          title: 'Backup server patching',
          componentIds: [id],
          postOnStatusPage: false,
          startsOn: start.toISOString().slice(0, 10),
          startTime: start.toISOString().slice(11, 16),
          durationMinutes: 30,
          occurrenceStartAt: start,
          occurrenceEndAt: new Date(start.getTime() + 30 * MINUTE),
        })
        .returning({ id: statusMaintenanceWindows.id })
      return row.id
    }

    async function endWindow(windowId: string) {
      await testDb
        .update(statusMaintenanceWindows)
        .set({ occurrenceEndAt: new Date(Date.now() - MINUTE) })
        .where(eq(statusMaintenanceWindows.id, windowId as never))
    }

    it('a ping during the hold clears it, so the window ending opens no Down', async () => {
      const { id, token } = await heartbeat({ intervalSeconds: 60 })
      await ping(token, 0)
      const windowId = await runningWindow(id)

      // The miss is confirmed but held: the monitor stays Up and is marked.
      expect(await sweep(2 * MINUTE)).toEqual({ down: 0, held: 0 })
      expect((await state(id)).state).toBe('up')
      expect((await state(id)).maintenanceHeldAt).toBeInstanceOf(Date)

      // The job recovers and pings while the window still runs.
      expect(await ping(token, 3 * MINUTE)).toBe('accepted')
      expect((await state(id)).maintenanceHeldAt).toBeNull()

      await endWindow(windowId)
      expect(await releaseMaintenanceHold(id)).toBe('none')
      expect((await state(id)).state).toBe('up')
      expect(await openDowntime(id)).toBeUndefined()
      expect(await sweep(3 * MINUTE + 30_000)).toEqual({ down: 0, held: 0 })
    })

    it('a ping after the window ends, before the hold is released, opens no Down', async () => {
      const { id, token } = await heartbeat({ intervalSeconds: 60 })
      await ping(token, 0)
      const windowId = await runningWindow(id)
      expect(await sweep(2 * MINUTE)).toEqual({ down: 0, held: 0 })
      expect((await state(id)).maintenanceHeldAt).toBeInstanceOf(Date)

      await endWindow(windowId)
      expect(await ping(token, 3 * MINUTE)).toBe('accepted')
      expect(await releaseMaintenanceHold(id)).toBe('none')
      expect((await state(id)).state).toBe('up')
      expect(await openDowntime(id)).toBeUndefined()
    })

    it('a ping stored but not yet recorded as Up when the hold is released opens no Down', async () => {
      const { id, token } = await heartbeat({ intervalSeconds: 60 })
      await ping(token, 0)
      const windowId = await runningWindow(id)
      expect(await sweep(2 * MINUTE)).toEqual({ down: 0, held: 0 })
      const heldAt = (await state(id)).maintenanceHeldAt
      expect(heldAt).toBeInstanceOf(Date)

      await endWindow(windowId)
      // The ping's row update has landed; its Up verdict has not been recorded yet.
      await testDb
        .update(statusMonitorState)
        .set({ lastPingAt: new Date(heldAt!.getTime() + 1_000) })
        .where(eq(statusMonitorState.componentId, id))
      expect(await releaseMaintenanceHold(id)).toBe('cleared')
      expect((await state(id)).state).toBe('up')
      expect((await state(id)).maintenanceHeldAt).toBeNull()
      expect(await openDowntime(id)).toBeUndefined()
      const [source] = await testDb
        .select({ verdict: statusMonitorSourceState.verdict })
        .from(statusMonitorSourceState)
        .where(
          and(
            eq(statusMonitorSourceState.componentId, id),
            eq(statusMonitorSourceState.sourceId, HEARTBEAT_SOURCE_ID)
          )
        )
      expect(source.verdict).toBe('up')
    })

    it('a heartbeat still missing when the window ends goes Down', async () => {
      const { id, token } = await heartbeat({ intervalSeconds: 60 })
      await ping(token, 0)
      const windowId = await runningWindow(id)
      expect(await sweep(2 * MINUTE)).toEqual({ down: 0, held: 0 })
      expect((await state(id)).maintenanceHeldAt).toBeInstanceOf(Date)

      await endWindow(windowId)
      expect(await releaseMaintenanceHold(id)).toBe('opened')
      expect((await state(id)).state).toBe('down')
      expect((await openDowntime(id)).rootCause).toBe(HEARTBEAT_MISSED_ROOT_CAUSE)
    })
  })

  it('a monitor that has never pinged stays Pending', async () => {
    const { id } = await heartbeat({ intervalSeconds: 60 })
    expect(await nextHeartbeatMissAt(at(0), liveness)).toBeNull()
    expect(await sweep(24 * 60 * MINUTE)).toEqual({ down: 0, held: 0 })
    expect((await state(id)).state).toBe('pending')
  })

  it('rotate stops the old URL at once and the new one works', async () => {
    const { id, token } = await heartbeat()
    await ping(token, 0)
    const { pingUrl } = await rotateHeartbeatPingUrl(id)
    const fresh = tokenOf(pingUrl)
    expect(fresh).not.toBe(token)
    expect(await ping(token, 20_000)).toBe('unknown')
    expect(await ping(fresh, 20_000)).toBe('accepted')
    expect((await state(id)).lastPingAt).toEqual(at(20_000))
  })

  it('rotate refuses a monitor that is not a heartbeat', async () => {
    const row = await createStatusComponent({ name: 'Acme API' }, deps())
    await expect(rotateHeartbeatPingUrl(row.id)).rejects.toMatchObject({
      code: 'STATUS_COMPONENT_NOT_FOUND',
    })
  })

  it('a paused monitor is skipped, and resumed it waits for a new ping', async () => {
    const { id, token } = await heartbeat({ intervalSeconds: 60 })
    await ping(token, 0)
    await setStatusMonitorPaused(id, true, 'manual', deps())
    expect(await sweep(10 * MINUTE)).toEqual({ down: 0, held: 0 })

    // Pings while paused are answered and stored, and bring nothing Up.
    expect(await ping(token, 11 * MINUTE)).toBe('accepted')
    expect((await state(id)).state).toBe('pending')

    await setStatusMonitorPaused(id, false, 'manual', deps())
    expect((await state(id)).lastPingAt).toBeNull()
    expect(await sweep(60 * MINUTE)).toEqual({ down: 0, held: 0 })
    expect((await state(id)).state).toBe('pending')
  })

  it('switching to Heartbeat issues a ping URL; switching away stops it', async () => {
    const row = await createStatusComponent(
      { name: 'Acme API', monitor: { checkType: 'http', check: { url: 'https://example.com' } } },
      deps()
    )
    expect(row.pingUrl).toBeUndefined()
    const switched = await updateStatusComponent(
      row.id,
      { monitor: { checkType: 'heartbeat' } },
      deps()
    )
    const token = tokenOf(switched.pingUrl)
    expect(await ping(token, 0)).toBe('accepted')

    await updateStatusComponent(row.id, { monitor: { checkType: 'http' } }, deps())
    __resetHeartbeatThrottleForTests()
    expect(await ping(token, 20_000)).toBe('unknown')
    expect((await state(row.id)).heartbeatTokenHash).toBeNull()
  })

  it('counts heartbeat monitors toward maxStatusMonitors', async () => {
    await createStatusComponent(
      { name: 'Acme API', monitor: { checkType: 'http', check: { url: 'https://example.com' } } },
      deps({ maxStatusMonitors: 1 })
    )
    await expect(heartbeat({}, { maxStatusMonitors: 1 })).rejects.toBeInstanceOf(TierLimitError)
  })
})

describe.skipIf(!fixture.available)('ingest liveness in the database (real Postgres)', () => {
  beforeEach(() => fixture.begin())
  afterEach(() => fixture.rollback())

  it('is alive since the start of the unbroken run of stamps, and not alive after a gap', async () => {
    const store = databaseIngestLiveness
    await testDb.delete(statusIngestLiveness)
    expect(await store.aliveSince(at(0))).toBeNull()

    await store.stamp('web', at(0))
    await store.stamp('web', at(15_000))
    await store.stamp('web', at(30_000))
    expect(await store.aliveSince(at(40_000))).toEqual(at(0))

    // Nothing for over 40 s: not alive, and the next stamp starts a new run.
    expect(await store.aliveSince(at(71_000))).toBeNull()
    await store.stamp('web', at(100_000))
    expect(await store.aliveSince(at(100_000))).toEqual(at(100_000))

    // Another role alive for longer covers the gap.
    await store.stamp('all', at(90_000))
    expect(await store.aliveSince(at(100_000))).toEqual(at(90_000))
  })
})
