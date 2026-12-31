/**
 * Real-Postgres proof that posting a monitor's incident is safe when writers
 * meet: two escalation sweeps reaching the same due downtime post it once, a
 * person's Post racing a sweep posts once, a Post racing a monitor edit both
 * commit, and a Post that loses a deadlock is retried and lands.
 *
 * The test holds a row lock, queues the writes on their own connections
 * behind it, and releases it once they wait. The writes commit, so they go
 * into copies of the status tables in a schema of this suite's own, which no
 * other suite reads and which is dropped at the end. Events are stubbed: the
 * copy has no outbox.
 */
import { testDatabaseUnusable } from '@/lib/server/__tests__/test-database'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { createId, type PrincipalId, type StatusComponentId, type WorkflowId } from '@quackback/ids'
import type { EventData } from '@/lib/server/events/types'
import { publishCurrentUpdate } from '../../workflows/status-publication'
import { statusEventToWorkflowTrigger } from '../../workflows/status-trigger'

const race = vi.hoisted(() => ({
  schema: `status_post_race_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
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
  sql,
  statusComponents,
  statusIncidents,
  statusIncidentUpdates,
  statusMonitorDowntimes,
  statusMonitorState,
  workflowRuns,
} from '@/lib/server/db'
import { postDowntime } from '../status.monitor-post'
import { autoPostDowntime, type EscalationDeps } from '../status.monitor-escalation'
import { updateStatusComponent } from '../status.monitors'
import { OSS_TIER_LIMITS } from '@/lib/server/domains/settings/tier-limits.types'

const { schema } = race
const TABLES = [
  'status_monitor_sources',
  'status_monitor_prober_claims',
  'status_components',
  'status_component_events',
  'status_monitor_state',
  'status_monitor_source_state',
  'status_monitor_downtimes',
  'status_incidents',
  'status_incident_components',
  'status_incident_updates',
  'workflow_runs',
  'workflow_run_events',
  // The guard reads whether maintenance holds the monitor, and the email cap
  // counts a workflow's emailed updates from the event log.
  'status_maintenance_windows',
  'events',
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
  race.db = drizzle(pool)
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
const deps: EscalationDeps = {
  registry: {
    listSources: async () => [
      {
        id: 'loc_a',
        kind: 'probe',
        label: null,
        region: null,
        enabled: true,
        shardCount: 1,
        breakerOpenUntil: null,
      },
    ],
    openBreaker: async () => null,
  },
  liveSourceIds: async () => new Set(['loc_a']),
  freshCheck: async () => 'down',
  emailCap: async () => 10,
}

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
 * Starts `writes` while this test holds the monitor's state row lock, waits
 * until each of them is queued on a lock, then releases it and returns how
 * each settled.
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

const values = (results: PromiseSettledResult<unknown>[]) =>
  results.map((r) => (r.status === 'fulfilled' ? r.value : 'error'))

describe.skipIf(!available)('posting a monitor incident under races', { timeout: 30_000 }, () => {
  let monitor: StatusComponentId
  let downtimeId: (typeof statusMonitorDowntimes.$inferSelect)['id']
  let postAt: Date
  const person = createId('principal') as PrincipalId

  beforeEach(async () => {
    for (const table of [...TABLES].reverse()) {
      await admin!.unsafe(`delete from ${schema}."${table}"`)
    }
    monitor = createId('status_component') as StatusComponentId
    await db!.insert(statusComponents).values({
      id: monitor,
      name: 'Acme API',
      checkType: 'http',
      checkConfig: { url: 'https://example.com/health' },
      checkSources: ['loc_a'],
      firstUpAt: new Date(Date.now() - 60 * MIN),
    })
    await db!.insert(statusMonitorState).values({ componentId: monitor, state: 'down' })
    const startedAt = new Date(Date.now() - 20 * MIN)
    postAt = new Date(Date.now() - MIN)
    const [row] = await db!
      .insert(statusMonitorDowntimes)
      .values({
        componentId: monitor,
        startedAt,
        confirmedAt: new Date(startedAt.getTime() + MIN),
        postAt,
        state: 'not_posted',
        confirmingSources: ['loc_a'],
        draftTitle: 'Acme API is down',
        draftBody: 'We are investigating.',
      })
      .returning({ id: statusMonitorDowntimes.id })
    downtimeId = row.id
  }, 30_000)

  async function incidentCount() {
    const rows = await db!.select({ id: statusIncidents.id }).from(statusIncidents)
    return rows.length
  }

  it('two sweeps reaching the same due downtime post it exactly once', async () => {
    const now = new Date()
    const results = await queuedBehindMonitorLock(monitor, () => [
      autoPostDowntime(downtimeId, now, deps),
      autoPostDowntime(downtimeId, now, deps),
    ])
    expect(errorsOf(results)).toEqual([])
    expect((values(results) as string[]).sort()).toEqual(['posted', 'skipped'])
    expect(await incidentCount()).toBe(1)
    const [dt] = await db!
      .select()
      .from(statusMonitorDowntimes)
      .where(eq(statusMonitorDowntimes.id, downtimeId))
    expect(dt.state).toBe('posted')
  })

  it.each(['confirmation', 'incident'])(
    'a delayed Down waits for the incident before locking and rechecking the %s',
    async (change) => {
      expect(await autoPostDowntime(downtimeId, new Date(), deps)).toBe('posted')
      const [dt] = await db!
        .select()
        .from(statusMonitorDowntimes)
        .where(eq(statusMonitorDowntimes.id, downtimeId))
      const [run] = await db!
        .insert(workflowRuns)
        .values({ workflowId: createId('workflow') as WorkflowId })
        .returning()
      const confirmedAt = dt.confirmedAt!
      const trigger = statusEventToWorkflowTrigger({
        type: 'status.monitor_down',
        timestamp: confirmedAt.toISOString(),
        data: { componentId: monitor, downtimeId, confirmedAt: confirmedAt.toISOString() },
      } as unknown as EventData)!
      let publication!: ReturnType<typeof publishCurrentUpdate>
      try {
        await holder!.transaction(async (tx) => {
          // Send again takes the incident first and must still be able to write the downtime.
          await tx
            .update(statusIncidents)
            .set({ conversationReplyBy: person })
            .where(eq(statusIncidents.id, dt.incidentId!))
          publication = publishCurrentUpdate(
            run,
            0,
            trigger,
            { id: downtimeId, componentId: monitor, confirmedAt },
            { status: 'identified', body: 'Found the cause.', notifySubscribers: false }
          )
          publication.catch(() => {})
          await waitingOnLocks(1)
          await tx.execute(sql`set local lock_timeout='500ms'`)
          await tx
            .update(statusMonitorDowntimes)
            .set(
              change === 'confirmation'
                ? { confirmedAt: new Date() }
                : { incidentId: createId('status_incident') }
            )
            .where(eq(statusMonitorDowntimes.id, downtimeId))
        })
      } finally {
        await publication?.catch(() => {})
      }
      await expect(publication).rejects.toThrow('The incident is not posted')
      expect(await db!.select().from(statusIncidentUpdates)).toHaveLength(1)
    }
  )

  it('a delayed Down never waits for a downtime while it holds the incident', async () => {
    expect(await autoPostDowntime(downtimeId, new Date(), deps)).toBe('posted')
    const [dt] = await db!
      .select()
      .from(statusMonitorDowntimes)
      .where(eq(statusMonitorDowntimes.id, downtimeId))
    const [run] = await db!
      .insert(workflowRuns)
      .values({ workflowId: createId('workflow') as WorkflowId })
      .returning()
    const confirmedAt = dt.confirmedAt!
    const trigger = statusEventToWorkflowTrigger({
      type: 'status.monitor_down',
      timestamp: confirmedAt.toISOString(),
      data: { componentId: monitor, downtimeId, confirmedAt: confirmedAt.toISOString() },
    } as unknown as EventData)!
    let publication: ReturnType<typeof publishCurrentUpdate> | undefined
    try {
      await holder!.transaction(async (tx) => {
        // A recovery takes the downtime first, then its incident.
        await tx
          .select()
          .from(statusMonitorDowntimes)
          .where(eq(statusMonitorDowntimes.id, downtimeId))
          .for('update')
        publication = publishCurrentUpdate(
          run,
          0,
          trigger,
          { id: downtimeId, componentId: monitor, confirmedAt },
          { status: 'identified', body: 'Found the cause.', notifySubscribers: false }
        )
        const settled = publication.then(
          () => true,
          () => true
        )
        const waited = new Promise((resolve) => setTimeout(() => resolve('blocked'), 5_000))
        expect(await Promise.race([settled, waited])).toBe(true)
      })
    } finally {
      await publication?.catch(() => {})
    }
  })

  it("a person's Post racing a sweep posts once", async () => {
    const results = await queuedBehindMonitorLock(monitor, () => [
      autoPostDowntime(downtimeId, new Date(), deps),
      postDowntime(downtimeId, person),
    ])
    expect(errorsOf(results)).toEqual([])
    expect(await incidentCount()).toBe(1)
    const [sweep, post] = values(results) as [string, { ok: boolean; code?: string }]
    // Whichever took the lock first posted; the other saw it posted.
    expect(
      (sweep === 'posted' && post.code === 'ALREADY_POSTED') || (sweep === 'skipped' && post.ok)
    ).toBe(true)
  })

  it('a Post racing a monitor edit both commit', async () => {
    const results = await queuedBehindMonitorLock(monitor, () => [
      postDowntime(downtimeId, person),
      updateStatusComponent(
        monitor,
        { name: 'Acme API v2', monitor: { escalationMinutes: 20 } },
        { limits: async () => OSS_TIER_LIMITS, registry: deps.registry }
      ),
    ])
    expect(errorsOf(results)).toEqual([])
    expect(await incidentCount()).toBe(1)
    const [component] = await db!
      .select({ name: statusComponents.name, status: statusComponents.status })
      .from(statusComponents)
      .where(eq(statusComponents.id, monitor))
    expect(component).toEqual({ name: 'Acme API v2', status: 'major_outage' })
  })

  it('two monitors posting together never both send the last email under the cap', async () => {
    const other = createId('status_component') as StatusComponentId
    await db!.insert(statusComponents).values({
      id: other,
      name: 'Acme Web',
      checkType: 'http',
      checkConfig: { url: 'https://example.com/' },
      checkSources: ['loc_a'],
      firstUpAt: new Date(Date.now() - 60 * MIN),
    })
    await db!.insert(statusMonitorState).values({ componentId: other, state: 'down' })
    const [second] = await db!
      .insert(statusMonitorDowntimes)
      .values({
        componentId: other,
        startedAt: new Date(Date.now() - 20 * MIN),
        confirmedAt: new Date(Date.now() - 19 * MIN),
        postAt,
        state: 'not_posted',
        confirmingSources: ['loc_a'],
      })
      .returning({ id: statusMonitorDowntimes.id })
    const capOfOne: EscalationDeps = { ...deps, emailCap: async () => 1 }

    // Hold the cap's lock so both posts queue on it, then let them go.
    let release!: () => void
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    let locked!: () => void
    const isLocked = new Promise<void>((resolve) => {
      locked = resolve
    })
    const held = holder!.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('status-auto-post-email-cap'))`)
      locked()
      await released
    })
    await isLocked
    const now = new Date()
    const posts = [
      autoPostDowntime(downtimeId, now, capOfOne),
      autoPostDowntime(second.id, now, capOfOne),
    ]
    try {
      await waitingOnLocks(2)
    } finally {
      release()
      await held
    }
    const results = await Promise.allSettled(posts)
    expect(errorsOf(results)).toEqual([])
    expect(values(results)).toEqual(['posted', 'posted'])
    const emailed = await db!
      .select({ notify: statusIncidents.notifySubscribers })
      .from(statusIncidents)
    expect(emailed.map((r) => r.notify).sort()).toEqual([false, true])
  })

  it('a Post that loses a deadlock is retried and lands', async () => {
    const deadlocks = async () => {
      const [row] = await admin!<{ n: number }[]>`
        select deadlocks::int as n from pg_stat_database where datname = current_database()`
      return row!.n
    }
    const before = await deadlocks()

    // A writer that breaks the lock order: the component first, then the
    // downtime. The Post holds the downtime and waits on the component, so
    // one of them is a deadlock victim; the Post waited first, so it is.
    let componentLocked!: () => void
    const isComponentLocked = new Promise<void>((resolve) => {
      componentLocked = resolve
    })
    let goOn!: () => void
    const proceed = new Promise<void>((resolve) => {
      goOn = resolve
    })
    const rogue = holder!.transaction(async (tx) => {
      await tx
        .select({ id: statusComponents.id })
        .from(statusComponents)
        .where(eq(statusComponents.id, monitor))
        .for('update')
      componentLocked()
      await proceed
      await tx
        .select({ id: statusMonitorDowntimes.id })
        .from(statusMonitorDowntimes)
        .where(eq(statusMonitorDowntimes.id, downtimeId))
        .for('update')
    })
    await isComponentLocked
    const post = postDowntime(downtimeId, person)
    await waitingOnLocks(1)
    goOn()
    await rogue
    expect(await post).toMatchObject({ ok: true })
    expect(await incidentCount()).toBe(1)
    // Stats are flushed lazily; give them a moment.
    let after = before
    for (let i = 0; i < 50 && after === before; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      after = await deadlocks()
    }
    expect(after).toBeGreaterThan(before)
  })
})
