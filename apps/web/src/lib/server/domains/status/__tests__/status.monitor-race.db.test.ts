/**
 * Real-Postgres proof that transitions arriving together for one monitor
 * serialise on its state row: two sources confirming the same Down at once
 * open one downtime, and a verdict racing a check edit both commit without a
 * deadlock.
 *
 * The test holds the monitor's state row lock, queues the writes on their own
 * connections behind it, and releases it once both wait. The writes commit,
 * so they go into copies of the monitor tables in a schema of this suite's
 * own, which no other suite reads and which is dropped at the end. Events are
 * stubbed: the copy has no outbox.
 */
import { testDatabaseUnusable } from '@/lib/server/__tests__/test-database'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { createId, type StatusComponentId } from '@quackback/ids'

const race = vi.hoisted(() => ({
  schema: `status_monitor_race_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
  db: null as unknown,
}))

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: new Proxy(
    {},
    {
      get(_, prop) {
        const target = race.db as Record<string | symbol, unknown>
        const value = target[prop]
        return typeof value === 'function' ? value.bind(target) : value
      },
    }
  ),
}))

const mockEmit = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/events/emit', () => ({ emit: mockEmit }))
// Two locations make the verdict read the plan's locations per monitor; the
// scratch schema has no settings table, so the plan is the open-source one.
vi.mock('@/lib/server/domains/settings/tier-limits.service', async () => {
  const { OSS_TIER_LIMITS } = await import('@/lib/server/domains/settings/tier-limits.types')
  return { getTierLimits: async () => OSS_TIER_LIMITS }
})

import {
  eq,
  isNull,
  and,
  statusComponents,
  statusMonitorDowntimes,
  statusMonitorProberClaims,
  statusMonitorSources,
  statusMonitorSourceState,
  statusMonitorState,
  type Transaction,
} from '@/lib/server/db'
import { recordSourceVerdict, resetMonitorForCheckChange } from '../status.monitor'
import type { SourceAvailability } from '../status.monitor-sources'

const { schema } = race
const TABLES = [
  'status_monitor_sources',
  'status_monitor_prober_claims',
  'status_components',
  // A new downtime reads the incident it may reopen.
  'status_incidents',
  'status_monitor_state',
  'status_monitor_source_state',
  'status_monitor_downtimes',
  // A Down reads whether maintenance holds the monitor.
  'status_maintenance_windows',
  'status_incident_components',
]

let admin: postgres.Sql | null = null
let pool: postgres.Sql | null = null
let holderPool: postgres.Sql | null = null
let available = false
try {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('no test database')
  admin = postgres(url, { max: 2, onnotice: () => {} })
  await admin.unsafe(`create schema ${schema}`)
  for (const table of TABLES) {
    await admin.unsafe(`create table ${schema}."${table}" (like public."${table}" including all)`)
  }
  pool = postgres(url, {
    max: 4,
    onnotice: () => {},
    // A wait that outlives this is a hang, not a deadlock the server resolves.
    connection: { search_path: schema, application_name: schema, lock_timeout: 15_000 },
  })
  race.db = drizzle(pool)
  // The test's own connection, which holds the monitor lock; its name keeps
  // it out of the count of queued writes.
  holderPool = postgres(url, {
    max: 1,
    onnotice: () => {},
    connection: { search_path: schema, application_name: `${schema}_h` },
  })
  available = true
} catch (error) {
  // A test database that cannot be used fails this file. It never skips.
  throw testDatabaseUnusable(error)
}

const db = pool ? drizzle(pool) : null
const holder = holderPool ? drizzle(holderPool) : null

afterAll(async () => {
  await pool?.end()
  await holderPool?.end()
  await admin?.unsafe(`drop schema if exists ${schema} cascade`).catch(() => {})
  await admin?.end()
})

const LIVE: SourceAvailability = { kind: 'probe', leaseLive: true, breakerClosed: true }

/** Resolves once `count` connections of the code under test wait on a lock. */
async function waitingOnLocks(count: number): Promise<void> {
  for (let i = 0; i < 750; i++) {
    const [row] = await admin!<{ waiting: number }[]>`
      select count(*)::int as waiting from pg_stat_activity
       where application_name = ${schema} and wait_event_type = 'Lock'`
    if (row!.waiting >= count) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`fewer than ${count} writes queued on the monitor lock`)
}

/**
 * Starts `writes` while this test holds the monitor's state row lock, waits
 * until each of them is queued on a lock, then releases it and returns how
 * each settled. The lock is released even when the wait fails, so a failure
 * never leaves the next test blocked.
 */
async function queuedBehindMonitorLock(
  componentId: StatusComponentId,
  writes: () => Promise<unknown>[]
): Promise<PromiseSettledResult<unknown>[]> {
  let release!: () => void
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  let locked!: () => void
  const isLocked = new Promise<void>((resolve) => {
    locked = resolve
  })
  const held = holder!.transaction(async (tx) => {
    await tx
      .select({ id: statusMonitorState.componentId })
      .from(statusMonitorState)
      .where(eq(statusMonitorState.componentId, componentId))
      .for('update')
    locked()
    await released
  })
  await isLocked
  const started = writes()
  try {
    await waitingOnLocks(started.length)
  } finally {
    release()
    await held
  }
  return Promise.allSettled(started)
}

function errorsOf(results: PromiseSettledResult<unknown>[]): string[] {
  type QueryError = { code?: string; cause?: { code?: string; message?: string } }
  return results.flatMap((r) => {
    if (r.status === 'fulfilled') return []
    const err = r.reason as QueryError
    return [`${err.cause?.code ?? err.code}: ${err.cause?.message ?? String(r.reason)}`]
  })
}

// Each write opens its own connections, which a loaded machine can take
// seconds to hand out.
describe.skipIf(!available)(
  'monitor transitions racing on one monitor',
  { timeout: 30_000 },
  () => {
    let monitor: StatusComponentId

    beforeEach(async () => {
      for (const table of [...TABLES].reverse()) {
        await admin!.unsafe(`delete from ${schema}."${table}"`)
      }
      mockEmit.mockReset()
      await db!.insert(statusMonitorSources).values([
        { id: 'loc_a', kind: 'probe' },
        { id: 'loc_b', kind: 'probe' },
      ])
      await db!.insert(statusMonitorProberClaims).values([
        { sourceId: 'loc_a', proberEpoch: 1 },
        { sourceId: 'loc_b', proberEpoch: 1 },
      ])
      monitor = createId('status_component') as StatusComponentId
      // Down when 1 of the 2 locations fails, so either verdict alone confirms it.
      await db!.insert(statusComponents).values({
        id: monitor,
        name: 'Acme API',
        checkType: 'http',
        checkSources: ['loc_a', 'loc_b'],
        downQuorum: 1,
      })
      await db!.insert(statusMonitorState).values({ componentId: monitor })
    }, 30_000)

    function down(sourceId: string) {
      const observedAt = new Date()
      return recordSourceVerdict({
        workspace: null,
        componentId: monitor,
        sourceId,
        verdict: 'down',
        epoch: 1,
        configRevision: 0,
        observedAt,
        firstFailedAt: new Date(observedAt.getTime() - 60_000),
        rootCause: 'Connection refused',
        sample: null,
        availability: { loc_a: LIVE, loc_b: LIVE },
      })
    }

    it('two sources confirming the same Down open one downtime', async () => {
      const results = await queuedBehindMonitorLock(monitor, () => [down('loc_a'), down('loc_b')])

      expect(errorsOf(results)).toEqual([])
      const transitions = results.map((r) =>
        r.status === 'fulfilled' ? (r.value as { transition: string | null }).transition : 'error'
      )
      expect(transitions.sort()).toEqual(['down', null].sort())

      const open = await db!
        .select()
        .from(statusMonitorDowntimes)
        .where(
          and(
            eq(statusMonitorDowntimes.componentId, monitor),
            isNull(statusMonitorDowntimes.endedAt)
          )
        )
      expect(open).toHaveLength(1)
      const verdicts = await db!
        .select({ verdict: statusMonitorSourceState.verdict })
        .from(statusMonitorSourceState)
        .where(eq(statusMonitorSourceState.componentId, monitor))
      expect(verdicts.map((v) => v.verdict)).toEqual(['down', 'down'])
      expect(mockEmit).toHaveBeenCalledTimes(1)
    })

    it('a second open downtime is refused by the index even without the lock', async () => {
      await down('loc_a')
      const second = db!.insert(statusMonitorDowntimes).values({
        id: createId('status_downtime'),
        componentId: monitor,
        startedAt: new Date(),
      })
      await expect(second).rejects.toMatchObject({ cause: { code: '23505' } })
    })

    it('a verdict and a check edit racing both commit, in either order', async () => {
      const results = await queuedBehindMonitorLock(monitor, () => [
        down('loc_a'),
        db!.transaction((tx) => resetMonitorForCheckChange(monitor, tx as unknown as Transaction)),
      ])
      expect(errorsOf(results)).toEqual([])

      const [component] = await db!
        .select({ configRevision: statusComponents.configRevision })
        .from(statusComponents)
        .where(eq(statusComponents.id, monitor))
      expect(component.configRevision).toBe(1)
      // Whichever ran first, no Not posted downtime is left open on the new check.
      const open = await db!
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
  }
)
