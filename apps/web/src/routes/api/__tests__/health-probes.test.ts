import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'

const execute = vi.fn()
const getMigrationStatus = vi.fn()
vi.mock('@/lib/server/db', () => ({
  db: { execute: (...a: unknown[]) => execute(...a) },
  sql: (strings: TemplateStringsArray) => strings.join('?'),
  getMigrationStatus: (...a: unknown[]) => getMigrationStatus(...a),
}))

// Background work is the job worker.
const getJobWorkerStatus = vi.fn()
vi.mock('@/lib/server/jobs/worker', () => ({
  getJobWorkerStatus: (...a: unknown[]) => getJobWorkerStatus(...a),
}))

// Pooled readiness reads the control database through these; each case sets
// what they answer.
const getControlReadState = vi.fn()
const probeControlDatabase = vi.fn()
vi.mock('@/lib/server/workspaces/registry', () => ({
  getControlReadState: () => getControlReadState(),
  probeControlDatabase: () => probeControlDatabase(),
}))
// The cluster count and its memo belong to the resolver (tested there).
const clusterGuardTripped = vi.fn()
vi.mock('@/lib/server/workspaces/resolver', () => ({
  clusterGuardTripped: () => clusterGuardTripped(),
}))
const directoryStatus = vi.fn()
vi.mock('@/lib/server/workspaces/directory', () => ({
  directoryStatus: () => directoryStatus(),
}))
vi.mock('@/lib/server/workspaces/pool-cache', () => ({
  getPoolCacheStats: () => ({ live: 0, evicted: 0 }),
}))

import { handleLivenessProbe } from '../health.live'
import { handleHealthProbe } from '../health'
import { SEEN_HOST_HEADER } from '@/lib/server/domains/domain-proof/seen-host'
import { handleReadinessProbe, resetReadinessCache } from '../health.ready'

beforeEach(() => {
  vi.clearAllMocks()
  resetReadinessCache()
  execute.mockResolvedValue([])
  getMigrationStatus.mockResolvedValue({ upToDate: true, bundledCount: 1, appliedCount: 1 })
  getJobWorkerStatus.mockReturnValue({
    running: true,
    workspaces: [{ workspaceKey: 't1', inFlight: 0, schemaMissing: false, refusedCode: null }],
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('GET /api/health/live', () => {
  it('returns 200 without touching any dependency', async () => {
    const res = handleLivenessProbe()
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({ status: 'ok' })
    // Liveness must answer from nothing: a dependency outage restarts a pod
    // only if liveness reads the dependency, which is how a database blip
    // turns into a cluster-wide restart loop.
    expect(execute).not.toHaveBeenCalled()
    expect(getMigrationStatus).not.toHaveBeenCalled()
    expect(getJobWorkerStatus).not.toHaveBeenCalled()
  })
})

describe('GET /api/health', () => {
  it('answers as liveness does, naming the host it was asked on', async () => {
    const res = handleHealthProbe(
      new Request('https://help.acme.com/api/health', { headers: { host: 'Help.Acme.com:443' } })
    )
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({ status: 'ok' })
    // What the custom domain check compares: the host this server saw, as
    // the section routing reads it, not a forwarded one anyone can send.
    expect(res.headers.get(SEEN_HOST_HEADER)).toBe('help.acme.com')
    expect(execute).not.toHaveBeenCalled()
  })

  it('names the host the request reached, never a forwarded one', () => {
    const res = handleHealthProbe(
      new Request('https://feedback.acme.com/api/health', {
        headers: { host: 'feedback.acme.com', 'x-forwarded-host': 'help.acme.com' },
      })
    )
    expect(res.headers.get(SEEN_HOST_HEADER)).toBe('feedback.acme.com')
  })
})

describe('GET /api/health/ready', () => {
  it('returns 200 with a per-check breakdown when everything passes', async () => {
    const res = await handleReadinessProbe()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.status).toBe('ok')
    expect(body.checks.db).toEqual({ ok: true })
    expect(body.checks.migrations).toEqual({ ok: true })
    // The probe reports exactly the dependencies it checks. Pinned as a set so
    // a check that stops being evaluated cannot keep a stale key in the body,
    // and so a re-added dependency has to be asserted rather than appear.
    expect(Object.keys(body.checks).sort()).toEqual(['db', 'migrations', 'workers'])
    expect(body.checks.workers).toEqual({
      ok: true,
      expected: true,
      running: true,
      loops: 1,
      inFlight: 0,
      schemaMissing: 0,
      // How many workspaces the job worker has stopped retrying. Deliberately does
      // not fail the probe: a bad registry record is not this replica's fault.
      refused: 0,
    })
  })

  it('returns 503 when the db check fails, without leaking error detail', async () => {
    execute.mockRejectedValue(new Error('connect ECONNREFUSED postgres://user:secret@db:5432'))
    const res = await handleReadinessProbe()
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.status).toBe('unavailable')
    expect(body.checks.db).toEqual({ ok: false, error: 'failed' })
    expect(JSON.stringify(body)).not.toContain('postgres://')
  })

  it('memoizes a passing migrations check across probes', async () => {
    await handleReadinessProbe()
    await handleReadinessProbe()
    expect(getMigrationStatus).toHaveBeenCalledTimes(1)
  })

  it('keeps polling migrations while behind', async () => {
    getMigrationStatus.mockResolvedValue({ upToDate: false, bundledCount: 2, appliedCount: 1 })
    await handleReadinessProbe()
    await handleReadinessProbe()
    expect(getMigrationStatus).toHaveBeenCalledTimes(2)
  })

  it('returns 503 with error "behind" when migrations lag the bundled ledger', async () => {
    getMigrationStatus.mockResolvedValue({ upToDate: false, bundledCount: 2, appliedCount: 1 })
    const res = await handleReadinessProbe()
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.checks.migrations).toEqual({ ok: false, error: 'behind' })
  })

  it('degrades to 503 with error "timeout" when a dependency hangs', async () => {
    // A hanging dependency is the case a probe exists for and the one it is
    // worst at: without the per-check budget the request never answers, the
    // orchestrator's own probe timeout fires, and the body that says WHICH
    // dependency hung is never produced. This used to hang Redis; it hangs the
    // database now, which is the dependency that actually exists.
    vi.useFakeTimers()
    execute.mockImplementation(() => new Promise(() => {}))
    const resPromise = handleReadinessProbe()
    await vi.advanceTimersByTimeAsync(3_000)
    const res = await resPromise
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.checks.db).toEqual({ ok: false, error: 'timeout' })
    // The other checks still report individually, so the body localises the
    // fault instead of just saying "not ready".
    expect(body.checks.migrations).toEqual({ ok: true })
  })

  it('returns 503 on a worker-role process whose job worker is not running', async () => {
    // The old check computed `ok = failed === 0` over eagerly-initialised BullMQ
    // workers, and a worker that was never CONSTRUCTED is not failed — so a
    // pooled replica running no consumer at all reported
    // `workers ok:true total:0` while every queue accumulated silently. This is
    // the case that reading has to fail.
    getJobWorkerStatus.mockReturnValue({ running: false, workspaces: [] })
    const res = await handleReadinessProbe()
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.checks.workers).toMatchObject({ ok: false, expected: true, running: false })
  })

  it('stays ready on a web-role replica, which is not supposed to run the job worker', async () => {
    vi.stubEnv('QUACKBACK_ROLE', 'web')
    getJobWorkerStatus.mockReturnValue({ running: false, workspaces: [] })
    const res = await handleReadinessProbe()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.checks.workers).toMatchObject({ ok: true, expected: false, running: false })
    vi.unstubAllEnvs()
  })

  it('reports how many workspace loops the job worker is serving', async () => {
    getJobWorkerStatus.mockReturnValue({
      running: true,
      workspaces: [
        { workspaceKey: 'a', inFlight: 2, schemaMissing: false },
        { workspaceKey: 'b', inFlight: 1, schemaMissing: true },
      ],
    })
    const res = await handleReadinessProbe()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.checks.workers).toMatchObject({ loops: 2, inFlight: 3, schemaMissing: 1 })
  })
})

describe('GET /api/health/ready on a prober in another place', () => {
  it('is ready without a database or workers', async () => {
    vi.stubEnv('QUACKBACK_ROLE', 'prober')
    vi.stubEnv('QUACKBACK_PROBER_API_URL', 'https://feedback.example.com')
    try {
      const res = await handleReadinessProbe()
      expect(res.status).toBe(200)
      await expect(res.json()).resolves.toEqual({ status: 'ok', role: 'prober', checks: {} })
      expect(execute).not.toHaveBeenCalled()
      expect(getMigrationStatus).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('GET /api/health/ready under pooled tenancy without a fleet id', () => {
  beforeEach(() => {
    vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
    vi.stubEnv('QUACKBACK_FLEET_ID', '')
    getControlReadState.mockReturnValue({ lastOkAt: 0, lastErrorAt: 0, lastError: null })
    probeControlDatabase.mockResolvedValue(undefined)
    clusterGuardTripped.mockResolvedValue(false)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('is ready when every registry row is on one cluster', async () => {
    const res = await handleReadinessProbe()
    expect(res.status).toBe(200)
    expect(directoryStatus).not.toHaveBeenCalled()
  })

  it('refuses to become ready when the registry spans more than one cluster, and asks on every probe', async () => {
    // A process with no fleet id serves every row, which is only right while
    // there is one cluster. It must not take traffic next to a second.
    clusterGuardTripped.mockResolvedValue(true)
    const res = await handleReadinessProbe()
    expect(res.status).toBe(503)
    expect((await res.json()).checks.db).toEqual({ ok: false, error: 'fleet_id_required' })
    // A row that moved back must not leave the process out for good.
    clusterGuardTripped.mockResolvedValue(false)
    expect((await handleReadinessProbe()).status).toBe(200)
  })
})

describe('GET /api/health/ready while the prober refuses to start', () => {
  afterEach(async () => {
    const { setProberRefused } = await import('@/lib/server/domains/status/prober/prober-status')
    setProberRefused(null)
  })

  it('reports it in the body without failing the probe', async () => {
    const { setProberRefused } = await import('@/lib/server/domains/status/prober/prober-status')
    setProberRefused(['cp_monitor_fleet_prober_shards'])
    const res = await handleReadinessProbe()
    const body = await res.json()
    expect(body.prober).toBe('refused')
    expect(res.status).toBe(200)
  })
})

describe('GET /api/health/ready while per-fleet uptime state is refused', () => {
  afterEach(async () => {
    const { clearFleetStateRefusal } =
      await import('@/lib/server/domains/status/status.fleet-state')
    clearFleetStateRefusal('ingestLiveness')
    clearFleetStateRefusal('breakers')
  })

  it('reports each refused feature in the body without failing the probe', async () => {
    const { refuseFleetState } = await import('@/lib/server/domains/status/status.fleet-state')
    refuseFleetState('ingestLiveness', 'fleet-a')
    const res = await handleReadinessProbe()
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.ingestLiveness).toBe('refused')
    expect(body.breakers).toBeUndefined()
  })
})

describe('GET /api/health/ready with a fleet id', () => {
  beforeEach(() => {
    vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
    vi.stubEnv('QUACKBACK_FLEET_ID', 'fleet-a')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('is ready on a loaded directory without reading the control database, and reports its age', async () => {
    directoryStatus.mockReturnValue({
      loaded: true,
      ready: true,
      ageMs: 12_000,
      workspaces: 4,
      problem: null,
    })
    const res = await handleReadinessProbe()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.checks.db).toEqual({ ok: true })
    expect(body.directory).toEqual({ ageMs: 12_000 })
    expect(probeControlDatabase).not.toHaveBeenCalled()
    expect(clusterGuardTripped).not.toHaveBeenCalled()
  })

  it.each([
    ['not_loaded', null],
    ['empty', 3_000],
    ['control_misconfigured', 90_000],
  ] as const)('is not ready when the directory is %s', async (problem, ageMs) => {
    directoryStatus.mockReturnValue({
      loaded: problem !== 'not_loaded',
      ready: false,
      ageMs,
      workspaces: 0,
      problem,
    })
    const res = await handleReadinessProbe()
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.checks.db).toEqual({ ok: false, error: problem })
    expect(body.directory).toEqual({ ageMs })
  })
})
