/**
 * Shared setup for the suites that post monitor incidents against real
 * Postgres (status.monitor-post.db.test.ts, status.monitor-recovery.db.test.ts):
 * the always-rolled-back fixture, a source and its claim, an admin, and
 * monitors whose downtimes open the way the prober opens them
 * (`recordSourceVerdict`).
 *
 * The sources, leases, ingest liveness, fresh check and email cap the sweep
 * reads from outside this database are doubles that answer from their
 * arguments: the lease double by source id, the fresh check by the monitor's
 * URL. A heartbeat's fresh check is never a double: it reads the monitor's
 * state row. Each suite mocks
 * the global `db` onto the fixture's guarded handle itself.
 */
import { expect } from 'vitest'
import { createId, type PrincipalId, type StatusComponentId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  asc,
  eq,
  events,
  principal,
  statusComponents,
  statusIncidents,
  statusIncidentUpdates,
  statusMonitorDowntimes,
  statusMonitorProberClaims,
  statusMonitorSources,
  statusMonitorState,
} from '@/lib/server/db'
import { recordSourceVerdict, type RecordSourceVerdictInput } from '../status.monitor'
import { runEscalationSweep, type EscalationDeps } from '../status.monitor-escalation'
import type { FreshCheckOutcome } from '../status.monitor-guard'
import {
  HEARTBEAT_EPOCH,
  HEARTBEAT_SOURCE_ID,
  singleDatabaseSourceRegistry,
  type MonitorSource,
} from '../status.monitor-sources'

export const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db
      .select({ id: statusMonitorDowntimes.id, at: statusMonitorDowntimes.postedAt })
      .from(statusMonitorDowntimes)
      .limit(0)
  },
})

export const MIN = 60_000
const EPOCH = 3
export const URL_A = 'https://a.example.com/health'
export const URL_B = 'https://b.example.com/health'

// ---- The doubles for what lives outside this database, keyed on their inputs.
/** What the doubles answer; each test's `beginPostTest` resets it. */
export const doubles = {
  liveSources: new Set<string>(),
  breakerOpenUntil: null as Date | null,
  freshByUrl: {} as Record<string, FreshCheckOutcome>,
  emailCap: 10,
  probedUrls: [] as string[],
  /** When ingest's current run began; null while it is not alive. */
  ingestAliveSince: null as Date | null,
}

function source(id: string): MonitorSource {
  return {
    id,
    kind: 'probe',
    label: null,
    region: null,
    enabled: true,
    shardCount: 1,
    breakerOpenUntil: doubles.breakerOpenUntil,
  }
}

export const deps: EscalationDeps = {
  registry: { listSources: async () => [source('loc_a')], openBreaker: async () => null },
  liveSourceIds: async () => new Set(doubles.liveSources),
  freshCheck: async (monitor) => {
    const url = (monitor.checkConfig as { url: string }).url
    doubles.probedUrls.push(url)
    return doubles.freshByUrl[url] ?? 'not_checked'
  },
  emailCap: async () => doubles.emailCap,
  ingestLiveness: { stamp: async () => {}, aliveSince: async () => doubles.ingestAliveSince },
  // The fixture runs every transaction on one connection, where transactions
  // side by side would share it; the race suite covers rows posted together.
  concurrency: 1,
}

/** The admin who acts in the current test. */
export let person: PrincipalId

export async function addMonitor(values: Partial<typeof statusComponents.$inferInsert> = {}) {
  const [row] = await testDb
    .insert(statusComponents)
    .values({
      name: 'Acme API health',
      publicName: 'Acme API',
      checkType: 'http',
      checkConfig: { url: URL_A },
      intervalSeconds: 60,
      checkSources: ['loc_a'],
      // Up once already, so the First Up guard passes unless a test says otherwise.
      firstUpAt: new Date(Date.now() - 60 * MIN),
      ...values,
    })
    .returning({ id: statusComponents.id })
  return row.id
}

export function verdict(
  componentId: StatusComponentId,
  v: 'up' | 'down',
  overrides: Partial<RecordSourceVerdictInput> = {}
): RecordSourceVerdictInput {
  const observedAt = new Date()
  return {
    workspace: null,
    componentId,
    sourceId: 'loc_a',
    verdict: v,
    epoch: EPOCH,
    configRevision: 0,
    observedAt,
    firstFailedAt: v === 'down' ? new Date(observedAt.getTime() - MIN) : null,
    rootCause: v === 'down' ? 'HTTP 503' : null,
    sample: null,
    availability: { loc_a: { kind: 'probe', leaseLive: true, breakerClosed: true } },
    ...overrides,
  }
}

export async function goDown(componentId: StatusComponentId, overrides = {}) {
  const result = await recordSourceVerdict(
    verdict(componentId, 'down', overrides),
    singleDatabaseSourceRegistry
  )
  expect(result).toMatchObject({ written: true, transition: 'down' })
  return openDowntime(componentId)
}

/** A heartbeat monitor (60s period, 60s grace) that last pinged `lastPingAt`. */
export async function addHeartbeat(lastPingAt: Date) {
  const id = await addMonitor({
    checkType: 'heartbeat',
    checkConfig: { graceSeconds: 60 },
    checkSources: null,
  })
  await setLastPing(id, lastPingAt)
  return id
}

export async function setLastPing(componentId: StatusComponentId, lastPingAt: Date) {
  await testDb
    .insert(statusMonitorState)
    .values({ componentId, lastPingAt })
    .onConflictDoUpdate({ target: statusMonitorState.componentId, set: { lastPingAt } })
}

/** A heartbeat Down judged on `lastPingAt`, the way the miss sweep records it. */
export function heartbeatGoDown(componentId: StatusComponentId, lastPingAt: Date) {
  return goDown(componentId, {
    sourceId: HEARTBEAT_SOURCE_ID,
    epoch: HEARTBEAT_EPOCH,
    firstFailedAt: new Date(lastPingAt.getTime() + MIN),
    rootCause: 'No ping arrived within the period and grace period',
    availability: { [HEARTBEAT_SOURCE_ID]: { kind: 'push', ingestAlive: true } },
    lastPingAt,
  })
}

export async function goUp(componentId: StatusComponentId) {
  const result = await recordSourceVerdict(verdict(componentId, 'up'), singleDatabaseSourceRegistry)
  expect(result).toMatchObject({ written: true, transition: 'up' })
}

export async function downtimesOf(componentId: StatusComponentId) {
  return testDb
    .select()
    .from(statusMonitorDowntimes)
    .where(eq(statusMonitorDowntimes.componentId, componentId))
    .orderBy(asc(statusMonitorDowntimes.createdAt))
}

export async function openDowntime(componentId: StatusComponentId) {
  const rows = await downtimesOf(componentId)
  const open = rows.find((r) => r.endedAt === null)
  expect(open).toBeDefined()
  return open!
}

export async function downtime(id: string) {
  const [row] = await testDb
    .select()
    .from(statusMonitorDowntimes)
    .where(eq(statusMonitorDowntimes.id, id as never))
  return row
}

export async function incidents() {
  return testDb.select().from(statusIncidents).orderBy(asc(statusIncidents.createdAt))
}

export async function updatesOf(incidentId: string) {
  return testDb
    .select()
    .from(statusIncidentUpdates)
    .where(eq(statusIncidentUpdates.incidentId, incidentId as never))
    .orderBy(asc(statusIncidentUpdates.createdAt), asc(statusIncidentUpdates.id))
}

export async function component(componentId: StatusComponentId) {
  const [row] = await testDb
    .select()
    .from(statusComponents)
    .where(eq(statusComponents.id, componentId))
  return row
}

export async function eventsOfType(type: string) {
  return testDb.select().from(events).where(eq(events.type, type)).orderBy(asc(events.id))
}

/** The sweep at an instant just after `postAt`. */
export function sweepAt(postAt: Date | null, extraMs = 1_000) {
  return runEscalationSweep(new Date(postAt!.getTime() + extraMs), deps)
}

/** Opens the test's transaction, resets the doubles and adds the source and an admin. */
export async function beginPostTest(): Promise<void> {
  await fixture.begin()
  doubles.liveSources = new Set(['loc_a'])
  doubles.breakerOpenUntil = null
  doubles.freshByUrl = { [URL_A]: 'down', [URL_B]: 'down' }
  doubles.emailCap = 10
  doubles.probedUrls = []
  doubles.ingestAliveSince = new Date(Date.now() - 120 * MIN)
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
  person = createId('principal')
  await testDb
    .insert(principal)
    .values({ id: person, role: 'admin', type: 'service', createdAt: new Date() })
}
