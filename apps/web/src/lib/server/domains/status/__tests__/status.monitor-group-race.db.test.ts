/**
 * Real-Postgres proof that a group's shared incident holds when monitors of
 * the group change state together, each on its own connection:
 *
 * - Two monitors going Down at the same moment open exactly one group draft
 *   (the partial unique index on the open draft), and both attach to it.
 * - Two monitors of a posted group incident recovering at the same moment
 *   resolve it: the second to decide sees the first Up.
 *
 * The test holds a lock the writes need, queues them on their own
 * connections behind it, and releases it once they wait. The writes commit,
 * so they go into copies of the status tables in a schema of this suite's
 * own, dropped at the end. Events are stubbed: the copy has no outbox.
 */
import { testDatabaseUnusable } from '@/lib/server/__tests__/test-database'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { createId, type StatusComponentGroupId, type StatusComponentId } from '@quackback/ids'

const race = vi.hoisted(() => ({
  schema: `status_group_race_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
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

vi.mock('@/lib/server/events/emit', () => ({ emit: vi.fn() }))
vi.mock('@/lib/server/events/outbox-dispatch', () => ({ writeEventToOutbox: vi.fn() }))

import {
  eq,
  statusComponentEvents,
  statusComponentGroups,
  statusComponents,
  statusGroupDrafts,
  statusIncidentComponents,
  statusIncidentUpdates,
  statusIncidents,
  statusMonitorDowntimes,
  statusMonitorProberClaims,
  statusMonitorSources,
  statusMonitorState,
} from '@/lib/server/db'
import { recordSourceVerdict } from '../status.monitor'
import type { SourceAvailability } from '../status.monitor-sources'

const { schema } = race
const TABLES = [
  'status_monitor_sources',
  'status_monitor_prober_claims',
  'status_component_groups',
  'status_components',
  'status_component_events',
  'status_incidents',
  'status_incident_components',
  'status_incident_updates',
  'status_monitor_state',
  'status_monitor_source_state',
  'status_group_drafts',
  'status_monitor_downtimes',
  // A Down reads whether maintenance holds the monitor.
  'status_maintenance_windows',
  // An Up looks for conversations linked to the downtime it ends.
  'status_incident_conversations',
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
    max: 6,
    onnotice: () => {},
    // A wait that outlives this is a hang, not a deadlock the server resolves.
    connection: { search_path: schema, application_name: schema, lock_timeout: 15_000 },
  })
  // Resolving an incident reads it through the relational query API.
  race.db = drizzle(pool, {
    schema: {
      statusComponents,
      statusComponentEvents,
      statusIncidents,
      statusIncidentComponents,
      statusIncidentUpdates,
    },
  })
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

const MIN = 60_000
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
  throw new Error(`fewer than ${count} writes queued on the lock`)
}

/**
 * Runs `hold` in a transaction on the holder's connection, starts `writes`,
 * waits until each of them is queued on a lock, then rolls the holder back
 * and returns how each write settled.
 */
async function queuedBehind(
  hold: (
    tx: Parameters<Parameters<NonNullable<typeof holder>['transaction']>[0]>[0]
  ) => Promise<unknown>,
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
  const rolledBack = new Error('holder rolls back')
  const held = holder!
    .transaction(async (tx) => {
      await hold(tx)
      locked()
      await released
      throw rolledBack
    })
    .catch((err) => {
      if (err !== rolledBack) throw err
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

function verdict(componentId: StatusComponentId, v: 'up' | 'down') {
  const observedAt = new Date()
  return recordSourceVerdict({
    workspace: null,
    componentId,
    sourceId: 'loc_a',
    verdict: v,
    epoch: 1,
    configRevision: 0,
    observedAt,
    firstFailedAt: v === 'down' ? new Date(observedAt.getTime() - MIN) : null,
    rootCause: v === 'down' ? 'HTTP 503' : null,
    sample: null,
    availability: { loc_a: LIVE },
  })
}

describe.skipIf(!available)("a group's shared incident under races", { timeout: 30_000 }, () => {
  let group: StatusComponentGroupId
  let a: StatusComponentId
  let b: StatusComponentId

  beforeEach(async () => {
    for (const table of [...TABLES].reverse()) {
      await admin!.unsafe(`delete from ${schema}."${table}"`)
    }
    await db!.insert(statusMonitorSources).values({ id: 'loc_a', kind: 'probe' })
    await db!.insert(statusMonitorProberClaims).values({ sourceId: 'loc_a', proberEpoch: 1 })
    group = createId('status_group') as StatusComponentGroupId
    await db!.insert(statusComponentGroups).values({ id: group, name: 'Payments' })
    a = createId('status_component') as StatusComponentId
    b = createId('status_component') as StatusComponentId
    for (const [id, name] of [
      [a, 'Checkout'],
      [b, 'Cards'],
    ] as const) {
      await db!.insert(statusComponents).values({
        id,
        groupId: group,
        name,
        checkType: 'http',
        checkConfig: { url: 'https://example.com/health' },
        checkSources: ['loc_a'],
        firstUpAt: new Date(Date.now() - 60 * MIN),
      })
      await db!.insert(statusMonitorState).values({ componentId: id, state: 'up' })
    }
  }, 30_000)

  it('two monitors going Down together open exactly one draft and both attach to it', async () => {
    // An uncommitted open draft for the group: both Downs queue on its
    // open-draft index entry, then race once it rolls back.
    const results = await queuedBehind(
      (tx) => tx.insert(statusGroupDrafts).values({ groupId: group }),
      () => [verdict(a, 'down'), verdict(b, 'down')]
    )
    expect(errorsOf(results)).toEqual([])
    const drafts = await db!.select().from(statusGroupDrafts)
    expect(drafts).toHaveLength(1)
    const downtimes = await db!.select().from(statusMonitorDowntimes)
    expect(downtimes).toHaveLength(2)
    expect(downtimes.every((d) => d.groupDraftId === drafts[0].id)).toBe(true)
    expect(downtimes.every((d) => d.postAt === null)).toBe(true)
  })

  it('two monitors of a posted group incident recovering together resolve it', async () => {
    await verdict(a, 'down')
    await verdict(b, 'down')
    const [draft] = await db!.select().from(statusGroupDrafts)
    const [incident] = await db!
      .insert(statusIncidents)
      .values({
        kind: 'incident',
        title: 'Payments is down',
        status: 'investigating',
        source: 'monitor',
        autoResolve: true,
        notifiedAt: new Date(),
      })
      .returning({ id: statusIncidents.id })
    await db!.insert(statusIncidentComponents).values([
      { incidentId: incident.id, componentId: a, componentStatus: 'major_outage' },
      { incidentId: incident.id, componentId: b, componentStatus: 'major_outage' },
    ])
    await db!
      .update(statusMonitorDowntimes)
      .set({ state: 'posted', incidentId: incident.id, postedAt: new Date() })
    await db!
      .update(statusGroupDrafts)
      .set({ incidentId: incident.id, postAt: null })
      .where(eq(statusGroupDrafts.id, draft.id))

    // Both recoveries close their downtime, then queue on the draft.
    const results = await queuedBehind(
      (tx) =>
        tx
          .select({ id: statusGroupDrafts.id })
          .from(statusGroupDrafts)
          .where(eq(statusGroupDrafts.id, draft.id))
          .for('update'),
      () => [verdict(a, 'up'), verdict(b, 'up')]
    )
    expect(errorsOf(results)).toEqual([])
    const [after] = await db!
      .select({ status: statusIncidents.status })
      .from(statusIncidents)
      .where(eq(statusIncidents.id, incident.id))
    expect(after.status).toBe('resolved')
  })
})
