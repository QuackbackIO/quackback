/**
 * Creating, editing, pausing and deleting monitors against real Postgres,
 * inside the fixture's always-rolled-back transaction: what is stored, what
 * the prober then loads, the plan limits, the check reset, pause, type
 * switches and visibility.
 *
 * The global `db` is the guarded fixture handle, so a read on it inside a
 * write's transaction (instead of the transaction handle) fails the test.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusComponentId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  and,
  eq,
  isNull,
  statusComponents,
  statusMonitorDowntimes,
  statusMonitorProberClaims,
  statusMonitorState,
} from '@/lib/server/db'

// Sealing is covered by the encryption suite; here it only has to round-trip
// under the right purpose, and, like the real thing, never seal the same
// plaintext to the same text twice.
const seal = vi.hoisted(() => ({ nonce: 0 }))
vi.mock('@/lib/server/encryption', () => ({
  encrypt: (plaintext: string, purpose: string) =>
    `sealed:${purpose}:${seal.nonce++}.${Buffer.from(plaintext).toString('base64url')}`,
  decrypt: (ciphertext: string, purpose: string) => {
    const prefix = `sealed:${purpose}:`
    if (!ciphertext.startsWith(prefix)) throw new Error('cannot open')
    const body = ciphertext.slice(prefix.length)
    return Buffer.from(body.slice(body.indexOf('.') + 1), 'base64url').toString()
  },
}))

const prober = vi.hoisted(() => ({ reloads: [] as string[] }))
// The prober in this process: what a monitor write asks it to reload, once committed.
vi.mock('../prober', () => ({
  reloadProberAfterCommit: async () => {
    const { afterCommit } = await import('@/lib/server/workspaces/after-commit')
    await afterCommit(() => prober.reloads.push('__single__'))
  },
}))

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

import { componentReadFilter } from '@/lib/server/policy/status'
import { TierLimitError } from '@/lib/server/errors/tier-limit-error'
import { OSS_TIER_LIMITS, type TierLimits } from '@/lib/server/domains/settings/tier-limits.types'
import { ValidationError } from '@/lib/shared/errors'
import type { MonitorSettingsInput } from '@/lib/shared/status-monitor-config'
import {
  createStatusComponent,
  deleteStatusComponent,
  findStatusMonitorSecrets,
  setStatusMonitorPaused,
  updateStatusComponent,
  type MonitorWriteDeps,
} from '../status.monitors'
import { recordSourceVerdict, type RecordSourceVerdictInput } from '../status.monitor'
import { loadCheckedMonitors } from '../prober/prober-assignments'
import { loadUsageCounts } from '@/lib/server/domains/billing/usage-counts'
import type { MonitorSourceRegistry } from '../status.monitor-sources'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db
      .select({ id: statusComponents.id, rev: statusComponents.configRevision })
      .from(statusComponents)
      .limit(0)
  },
})

const SOURCE = 'builtin'
const EPOCH = 3
const registry: MonitorSourceRegistry = {
  listSources: async () => [
    {
      id: SOURCE,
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

const HTTP: MonitorSettingsInput = {
  checkType: 'http',
  check: { url: 'https://example.com/health', expectedStatus: ['2xx'] },
  secretHeaders: [{ name: 'Authorization', value: 'Bearer s3cret-token' }],
}

async function stored(id: StatusComponentId) {
  const [row] = await testDb.select().from(statusComponents).where(eq(statusComponents.id, id))
  return row
}

async function openDowntimes(id: StatusComponentId) {
  return testDb
    .select()
    .from(statusMonitorDowntimes)
    .where(and(eq(statusMonitorDowntimes.componentId, id), isNull(statusMonitorDowntimes.endedAt)))
}

async function closedDowntime(id: StatusComponentId) {
  const [row] = await testDb
    .select()
    .from(statusMonitorDowntimes)
    .where(eq(statusMonitorDowntimes.componentId, id))
  return row
}

async function monitorState(id: StatusComponentId) {
  const [row] = await testDb
    .select()
    .from(statusMonitorState)
    .where(eq(statusMonitorState.componentId, id))
  return row
}

async function verdict(
  id: StatusComponentId,
  value: 'up' | 'down',
  overrides: Partial<RecordSourceVerdictInput> = {}
) {
  const observedAt = new Date()
  return recordSourceVerdict(
    {
      workspace: null,
      componentId: id,
      sourceId: SOURCE,
      verdict: value,
      epoch: EPOCH,
      configRevision: (await stored(id)).configRevision,
      observedAt,
      firstFailedAt: value === 'down' ? new Date(observedAt.getTime() - 60_000) : null,
      rootCause: value === 'down' ? 'Connection timed out' : null,
      sample: null,
      availability: { [SOURCE]: { kind: 'probe', leaseLive: true, breakerClosed: true } },
      ...overrides,
    },
    registry
  )
}

async function publicCount(id: StatusComponentId) {
  const rows = await testDb
    .select({ id: statusComponents.id })
    .from(statusComponents)
    .where(and(eq(statusComponents.id, id), componentReadFilter('public')))
  return rows.length
}

describe.skipIf(!fixture.available)('monitor writes (real Postgres)', () => {
  beforeEach(async () => {
    await fixture.begin()
    await testDb
      .insert(statusMonitorProberClaims)
      .values({ sourceId: SOURCE, proberEpoch: EPOCH })
      .onConflictDoUpdate({
        target: statusMonitorProberClaims.sourceId,
        set: { proberEpoch: EPOCH },
      })
  })
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  describe('create', () => {
    it('stores the check apart from its secrets, and the prober loads it with them marked secret', async () => {
      const row = await createStatusComponent({ name: 'Acme API', monitor: HTTP }, deps())
      const raw = await stored(row.id)
      expect(raw.checkType).toBe('http')
      expect(raw.intervalSeconds).toBe(60)
      expect(raw.checkConfig).toEqual({
        url: 'https://example.com/health',
        expectedStatus: ['2xx'],
      })
      expect(JSON.stringify(raw.checkConfig)).not.toContain('s3cret')
      expect(raw.checkSecretsEnc).toMatch(/^sealed:status-monitor-check-secrets:/)

      // Never returned: the row carries the header's name only.
      expect(JSON.stringify(row)).not.toContain('s3cret')
      expect(row.checkConfig?.secretHeaderNames).toEqual(['Authorization'])

      const loaded = await loadCheckedMonitors(SOURCE, {
        registry,
        limits: async () => OSS_TIER_LIMITS,
      })
      const mine = loaded.find((m) => m.componentId === row.id)
      expect(mine?.probe.request).toMatchObject({
        url: 'https://example.com/health',
        headers: [{ name: 'Authorization', value: 'Bearer s3cret-token', secret: true }],
      })
      expect(mine?.fingerprint).not.toContain('s3cret')
    })

    it('exposes only the origin and header names of a request retained on a heartbeat', async () => {
      const row = await createStatusComponent({ name: 'API', monitor: HTTP }, deps())
      const push = await updateStatusComponent(
        row.id,
        { monitor: { checkType: 'heartbeat' } },
        deps()
      )
      expect(push.checkConfig).toBeNull()
      expect(push.retainedHttpAuth).toEqual({
        origin: 'https://example.com',
        secretHeaderNames: ['Authorization'],
      })
      expect(push.automaticGrace).toBe(true)
      expect(JSON.stringify(push)).not.toContain('s3cret')
      expect(JSON.stringify(push)).not.toContain('/health')
    })

    it('a manual monitor is created as before and reads no limits', async () => {
      const row = await createStatusComponent(
        { name: 'Acme Website', status: 'degraded_performance' },
        {
          limits: () => {
            throw new Error('no limits read for a manual monitor')
          },
        }
      )
      expect(row.checkType).toBe('manual')
      expect(row.status).toBe('degraded_performance')
      expect(row.checkConfig).toBeNull()
    })

    it('refuses a checked monitor past maxStatusMonitors, hidden and paused ones counted', async () => {
      const first = await createStatusComponent(
        { name: 'One', monitor: { ...HTTP, visibility: 'hidden' } },
        deps({ maxStatusMonitors: 2 })
      )
      await setStatusMonitorPaused(first.id, true, 'manual', deps({ maxStatusMonitors: 2 }))
      await createStatusComponent({ name: 'Two', monitor: HTTP }, deps({ maxStatusMonitors: 2 }))
      const refused = createStatusComponent(
        { name: 'Three', monitor: HTTP },
        deps({ maxStatusMonitors: 2 })
      )
      await expect(refused).rejects.toBeInstanceOf(TierLimitError)
      await expect(refused).rejects.toMatchObject({ limit: 'maxStatusMonitors', max: 2 })
      // Manual monitors never count.
      await createStatusComponent({ name: 'Manual' }, deps({ maxStatusMonitors: 2 }))
    })

    it('counts Port and DNS monitors as checked monitors against the plan', async () => {
      const PORT = {
        checkType: 'port' as const,
        check: { host: 'db.example.com', port: 5432 },
        intervalSeconds: 60,
      }
      const DNS = {
        checkType: 'dns' as const,
        check: { host: 'example.com', recordType: 'MX' as const },
        intervalSeconds: 60,
      }
      const port = await createStatusComponent(
        { name: 'Database', monitor: PORT },
        deps({ maxStatusMonitors: 2 })
      )
      expect(port.checkConfig).toMatchObject({ host: 'db.example.com', port: 5432 })
      await createStatusComponent(
        { name: 'Mail DNS', monitor: DNS },
        deps({ maxStatusMonitors: 2 })
      )
      await expect(
        createStatusComponent({ name: 'Three', monitor: HTTP }, deps({ maxStatusMonitors: 2 }))
      ).rejects.toMatchObject({ limit: 'maxStatusMonitors', max: 2 })
      await expect(
        createStatusComponent({ name: 'Free', monitor: PORT }, deps({ maxStatusMonitors: 0 }))
      ).rejects.toThrow(/not included on your plan/)
    })

    it('says checked monitors are not on a plan without them', async () => {
      await expect(
        createStatusComponent({ name: 'Acme API', monitor: HTTP }, deps({ maxStatusMonitors: 0 }))
      ).rejects.toThrow(/not included on your plan/)
    })

    it('refuses an interval under the plan floor', async () => {
      await expect(
        createStatusComponent(
          { name: 'Acme API', monitor: { ...HTTP, intervalSeconds: 30 } },
          deps({ minStatusMonitorIntervalSeconds: 60 })
        )
      ).rejects.toThrow('The monitoring interval must be at least 60 seconds on your plan.')
    })
  })

  describe('edit', () => {
    it('resets the check on a URL change only', async () => {
      const row = await createStatusComponent({ name: 'Acme API', monitor: HTTP }, deps())
      await verdict(row.id, 'down')
      expect(await openDowntimes(row.id)).toHaveLength(1)

      await updateStatusComponent(
        row.id,
        {
          name: 'Acme API v2',
          monitor: {
            publicName: 'API',
            visibility: 'hidden',
            publishMode: 'post_automatically',
            intervalSeconds: 120,
            escalationMinutes: 15,
          },
        },
        deps()
      )
      expect((await stored(row.id)).configRevision).toBe(0)
      expect((await monitorState(row.id)).state).toBe('down')
      expect(await openDowntimes(row.id)).toHaveLength(1)

      await updateStatusComponent(
        row.id,
        { monitor: { check: { url: 'https://example.com/v2/health' } } },
        deps()
      )
      expect((await stored(row.id)).configRevision).toBe(1)
      expect((await monitorState(row.id)).state).toBe('pending')
      expect(await openDowntimes(row.id)).toEqual([])
      expect((await closedDowntime(row.id)).endReason).toBe('check_changed')
    })

    it('keeps stored secrets when they are left out, and never stores them in the clear', async () => {
      const row = await createStatusComponent({ name: 'Acme API', monitor: HTTP }, deps())
      const before = (await stored(row.id)).checkSecretsEnc
      await updateStatusComponent(row.id, { monitor: { publicName: 'API' } }, deps())
      expect((await stored(row.id)).checkSecretsEnc).toBe(before)
      // The same secret kept by name is not a check change, and is not sealed again.
      await updateStatusComponent(
        row.id,
        { monitor: { secretHeaders: [{ name: 'Authorization' }] } },
        deps()
      )
      expect((await stored(row.id)).configRevision).toBe(0)
      expect((await stored(row.id)).checkSecretsEnc).toBe(before)
      await updateStatusComponent(row.id, { monitor: { secretHeaders: [] } }, deps())
      const cleared = await stored(row.id)
      expect(cleared.checkSecretsEnc).toBeNull()
      expect(cleared.configRevision).toBe(1)
    })

    it('a manual monitor made checked must fit the plan', async () => {
      await createStatusComponent({ name: 'One', monitor: HTTP }, deps({ maxStatusMonitors: 1 }))
      const manual = await createStatusComponent({ name: 'Acme Website' })
      await expect(
        updateStatusComponent(manual.id, { monitor: HTTP }, deps({ maxStatusMonitors: 1 }))
      ).rejects.toBeInstanceOf(TierLimitError)
      expect((await stored(manual.id)).checkType).toBe('manual')
    })

    it('switches manual to checked and back, keeping what a person set', async () => {
      const row = await createStatusComponent({ name: 'Acme API', status: 'partial_outage' })
      expect((await stored(row.id)).status).toBe('partial_outage')

      await updateStatusComponent(row.id, { monitor: HTTP }, deps())
      let raw = await stored(row.id)
      expect(raw).toMatchObject({
        checkType: 'http',
        manualStatus: 'partial_outage',
        publishedCheckState: null,
        status: 'operational',
        configRevision: 1,
      })
      expect((await monitorState(row.id)).state).toBe('pending')

      await updateStatusComponent(row.id, { monitor: { checkType: 'manual' } }, deps())
      raw = await stored(row.id)
      expect(raw).toMatchObject({
        checkType: 'manual',
        manualStatus: 'partial_outage',
        publishedCheckState: null,
        status: 'partial_outage',
        configRevision: 2,
      })
      // The check is kept, so switching back restores it.
      expect(raw.checkConfig).toMatchObject({ url: 'https://example.com/health' })
      expect(raw.checkSecretsEnc).not.toBeNull()
    })

    it('a hidden monitor is never public, and showing it must fit the public line cap', async () => {
      await createStatusComponent({ name: 'Visible' })
      const hidden = await createStatusComponent(
        { name: 'Internal', monitor: { visibility: 'hidden' } },
        deps()
      )
      expect(await publicCount(hidden.id)).toBe(0)
      await expect(
        updateStatusComponent(
          hidden.id,
          { monitor: { visibility: 'everyone' } },
          deps({ maxStatusComponents: 1 })
        )
      ).rejects.toMatchObject({ limit: 'maxStatusComponents' })
      await updateStatusComponent(hidden.id, { monitor: { visibility: 'everyone' } }, deps())
      expect(await publicCount(hidden.id)).toBe(1)
    })

    it('keeps visibility and segments in step for a caller that sends only segments', async () => {
      const row = await createStatusComponent({ name: 'Acme API' })
      const segment = 'segment_01h455vb4pex5vsknk084sn02q' as never
      let raw = await updateStatusComponent(row.id, { segmentIds: [segment] })
      expect(raw).toMatchObject({ visibility: 'segments', segmentIds: [segment] })
      raw = await updateStatusComponent(row.id, { segmentIds: [] })
      expect(raw).toMatchObject({ visibility: 'everyone', segmentIds: [] })
      await updateStatusComponent(row.id, { monitor: { visibility: 'hidden' } }, deps())
      raw = await updateStatusComponent(row.id, { segmentIds: [] })
      expect(raw.visibility).toBe('hidden')
    })

    it('refuses an invalid edit without writing', async () => {
      const row = await createStatusComponent({ name: 'Acme API', monitor: HTTP }, deps())
      await expect(
        updateStatusComponent(
          row.id,
          { name: 'Renamed', monitor: { escalationMinutes: 1 } },
          deps()
        )
      ).rejects.toBeInstanceOf(ValidationError)
      expect((await stored(row.id)).name).toBe('Acme API')
    })
  })

  describe('pause', () => {
    it('stops the check, shows the status set by hand, and starts afresh on resume', async () => {
      const row = await createStatusComponent({ name: 'Acme API', monitor: HTTP }, deps())
      await verdict(row.id, 'down')
      expect(await openDowntimes(row.id)).toHaveLength(1)

      prober.reloads = []
      await setStatusMonitorPaused(row.id, true, 'manual', deps())
      // A prober in this process reads the workspace again at once.
      expect(prober.reloads).toEqual(['__single__'])
      const paused = await stored(row.id)
      expect(paused.pausedAt).toBeInstanceOf(Date)
      expect(paused.status).toBe('operational')
      expect(await openDowntimes(row.id)).toEqual([])
      expect((await closedDowntime(row.id)).endReason).toBe('paused')
      expect((await monitorState(row.id)).state).toBe('pending')
      expect(await verdict(row.id, 'down')).toEqual({ written: false, reason: 'not_monitored' })
      const loaded = await loadCheckedMonitors(SOURCE, {
        registry,
        limits: async () => OSS_TIER_LIMITS,
      })
      expect(loaded.map((m) => m.componentId)).not.toContain(row.id)

      await setStatusMonitorPaused(row.id, false, 'manual', deps())
      expect((await stored(row.id)).pausedAt).toBeNull()
      // Still down after resuming: the next confirmed Down is a transition.
      expect(await verdict(row.id, 'down')).toMatchObject({ written: true, transition: 'down' })
      expect(await openDowntimes(row.id)).toHaveLength(1)
    })

    it('closes a downtime and clears the check when a rename also pauses the monitor', async () => {
      const row = await createStatusComponent({ name: 'Acme API', monitor: HTTP }, deps())
      await verdict(row.id, 'down')
      expect(await openDowntimes(row.id)).toHaveLength(1)

      const changed = await updateStatusComponent(
        row.id,
        { name: 'Renamed', paused: true, source: 'api' },
        deps()
      )
      expect(changed).toMatchObject({
        name: 'Renamed',
        status: 'operational',
        pausedAt: expect.any(Date),
      })
      expect(await openDowntimes(row.id)).toEqual([])
      expect((await closedDowntime(row.id)).endReason).toBe('paused')
      expect((await monitorState(row.id)).state).toBe('pending')
    })

    it('a paused line shows the status a person set', async () => {
      const row = await createStatusComponent({ name: 'Acme API' })
      await updateStatusComponent(row.id, { monitor: HTTP }, deps())
      await testDb
        .update(statusComponents)
        .set({ manualStatus: 'under_maintenance', publishedCheckState: 'down' })
        .where(eq(statusComponents.id, row.id))
      await setStatusMonitorPaused(row.id, true, 'manual', deps())
      expect((await stored(row.id)).status).toBe('under_maintenance')
    })

    it('refuses to resume past the plan cap', async () => {
      const row = await createStatusComponent({ name: 'One', monitor: HTTP }, deps())
      await createStatusComponent({ name: 'Two', monitor: HTTP }, deps())
      await setStatusMonitorPaused(row.id, true, 'manual', deps())
      await expect(
        setStatusMonitorPaused(row.id, false, 'manual', deps({ maxStatusMonitors: 1 }))
      ).rejects.toBeInstanceOf(TierLimitError)
      await setStatusMonitorPaused(row.id, false, 'manual', deps({ maxStatusMonitors: 2 }))
    })

    it('keeps the original settings when a combined edit cannot resume the monitor', async () => {
      const row = await createStatusComponent({ name: 'One', monitor: HTTP }, deps())
      await createStatusComponent({ name: 'Two', monitor: HTTP }, deps())
      await setStatusMonitorPaused(row.id, true, 'api', deps())
      const before = await stored(row.id)
      const edit = { name: 'Renamed', paused: false, source: 'api' as const }
      await expect(
        updateStatusComponent(row.id, edit, deps({ maxStatusMonitors: 1 }))
      ).rejects.toBeInstanceOf(TierLimitError)
      expect(await stored(row.id)).toEqual(before)

      await updateStatusComponent(row.id, edit, deps({ maxStatusMonitors: 2 }))
      expect(await stored(row.id)).toMatchObject({ name: 'Renamed', pausedAt: null })
    })

    it('a manual monitor has nothing to pause', async () => {
      const row = await createStatusComponent({ name: 'Acme Website' })
      await expect(setStatusMonitorPaused(row.id, true, 'manual', deps())).rejects.toThrow(
        'A manual monitor has no check to pause.'
      )
    })
  })

  describe('delete', () => {
    it('stops the check and closes its Not posted downtime', async () => {
      const row = await createStatusComponent({ name: 'Acme API', monitor: HTTP }, deps())
      await verdict(row.id, 'down')
      await deleteStatusComponent(row.id)
      expect((await stored(row.id)).deletedAt).toBeInstanceOf(Date)
      expect((await closedDowntime(row.id)).endReason).toBe('deleted')
      await expect(deleteStatusComponent(row.id)).rejects.toMatchObject({
        code: 'STATUS_COMPONENT_NOT_FOUND',
      })
    })
  })

  it('plan usage counts checked monitors, hidden and paused ones included', async () => {
    const before = (await loadUsageCounts()).maxStatusMonitors
    await createStatusComponent(
      { name: 'Hidden', monitor: { ...HTTP, visibility: 'hidden' } },
      deps()
    )
    const paused = await createStatusComponent({ name: 'Paused', monitor: HTTP }, deps())
    await setStatusMonitorPaused(paused.id, true, 'manual', deps())
    await createStatusComponent({ name: 'Manual' })
    const gone = await createStatusComponent({ name: 'Gone', monitor: HTTP }, deps())
    await deleteStatusComponent(gone.id)
    expect((await loadUsageCounts()).maxStatusMonitors).toBe(before + 2)
  })

  describe('Test now secrets', () => {
    it('come back only for the same site', async () => {
      const row = await createStatusComponent({ name: 'Acme API', monitor: HTTP }, deps())
      expect(await findStatusMonitorSecrets(row.id, 'https://example.com/other')).toEqual([
        { name: 'Authorization', value: 'Bearer s3cret-token' },
      ])
      expect(await findStatusMonitorSecrets(row.id, 'https://example.net/health')).toEqual([])
      expect(await findStatusMonitorSecrets(row.id, 'http://example.com/health')).toEqual([])
    })
  })
})
