/**
 * The circuit breaker inside the prober runtime, on a fake clock with a fake
 * backend: it opens before a broken network confirms any Down and stays open
 * for as long as the network is broken, Up is still written while it is
 * open, the stored breaker holds a process that did not open it, canaries
 * open it by majority, and on close each held monitor is re-checked once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusComponentId } from '@quackback/ids'
import type { ProbeResult } from '../../monitor/probe-client'
import type { MonitorProbe } from '../../monitor/probe-monitor'
import type { MonitorAssignment } from '../prober-assignments'
import type {
  ProberBackend,
  ProberVerdict,
  ProberVerdictResult,
  WorkspaceAssignments,
} from '../prober-backend'
import { BREAKER_HOLD_MS } from '../prober-breaker'
import type { FlushBatch } from '../prober-rollups'
import type { LeaseGrant } from '../prober-lease'
import { ProberRuntime } from '../prober-runtime'

const T0 = 1_800_000_000_000
const GRANT: LeaseGrant = { shard: 0, epoch: 4, token: 'tok' }
const WRITTEN: ProberVerdictResult = { written: true, transition: null, downtimeId: null }
const CANARIES = ['https://a.example.com/', 'https://b.example.org/', 'https://c.example.net/']

const id = (i: number) => `status_comp_${i}` as StatusComponentId
const url = (i: number) => `https://t${i}.example.com/health`

function assignment(i: number): MonitorAssignment {
  return {
    componentId: id(i),
    configRevision: 0,
    intervalMs: 60_000,
    probe: { type: 'http', request: { url: url(i) } },
    fingerprint: `${i}:v1`,
  }
}

function result(outcome: ProbeResult['outcome']): ProbeResult {
  return {
    outcome,
    cause: outcome === 'down' ? 'timeout' : null,
    detail: null,
    statusCode: outcome === 'up' ? 200 : null,
    statusLine: null,
    latencyMs: 12,
    certDaysLeft: null,
    redirects: 0,
    bodyTruncated: false,
    timings: { dnsMs: null, connectMs: null, tlsMs: null, firstByteMs: null, totalMs: 12 },
    sample: {
      method: 'GET',
      url: 'https://example.com/',
      statusLine: null,
      headers: {},
      bodyExcerpt: '',
    },
  }
}

function harness(count: number, options: { canaries?: boolean } = {}) {
  /** URLs that fail; everything else passes. */
  const failing = new Set<string>()
  const stored = { until: null as Date | null }
  const backend = {
    sourceId: 'builtin',
    lease: {
      claim: vi.fn(async () => ({ shardCount: 1, grants: [GRANT] })),
      renew: vi.fn(async (grants: LeaseGrant[]) => grants),
      release: vi.fn(async () => {}),
    },
    assignments: vi.fn(
      async ({ grants }: { grants: LeaseGrant[] }): Promise<WorkspaceAssignments[]> => [
        {
          workspaceKey: 'ws_acme',
          shard: 0,
          epoch: grants[0].epoch,
          status: 'ok',
          monitors: Array.from({ length: count }, (_, i) => assignment(i)),
        },
      ]
    ),
    recordSourceVerdict: vi.fn(async (): Promise<ProberVerdictResult> => WRITTEN),
    breaker: {
      open: vi.fn(async (holdMs: number) => {
        const until = new Date(Math.max(stored.until?.getTime() ?? 0, Date.now() + holdMs))
        stored.until = until
        return until
      }),
      openUntil: vi.fn(async () =>
        stored.until && stored.until.getTime() > Date.now() ? stored.until : null
      ),
    },
    flush: vi.fn(async () => 'written'),
    freshChecks: { pending: vi.fn(async () => []), answer: vi.fn(async () => {}) },
  }
  const urlOf = (probe: MonitorProbe) => (probe.type === 'http' ? probe.request.url : '')
  const probe = vi.fn(async (target: MonitorProbe) =>
    result(failing.has(urlOf(target)) ? 'down' : 'up')
  )
  const runtime = new ProberRuntime({
    backend: backend as unknown as ProberBackend,
    clock: { now: () => Date.now(), monotonic: () => Date.now() - T0 },
    probe,
    lag: { start: vi.fn(), stop: vi.fn(), stalledSince: vi.fn(() => false) },
    reloadMs: 3_600_000,
    breaker: { canaries: options.canaries ? { urls: CANARIES, intervalMs: 30_000 } : null },
  })
  const verdicts = () =>
    (backend.recordSourceVerdict.mock.calls as unknown as Array<[string, ProberVerdict]>).map(
      (c) => c[1]
    )
  const downs = () => verdicts().filter((v) => v.verdict === 'down')
  const ups = () => verdicts().filter((v) => v.verdict === 'up')
  return { runtime, backend, probe, failing, stored, verdicts, downs, ups }
}

type Harness = ReturnType<typeof harness>

describe('prober circuit breaker', () => {
  let h: Harness
  const heldDowns = () =>
    h.runtime.breaker
      .held()
      .map((e) => e.assignment.componentId as string)
      .sort()

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(T0)
  })

  afterEach(async () => {
    await h?.runtime.stop()
    vi.useRealTimers()
  })

  async function startUp(count: number, options?: { canaries?: boolean }) {
    h = harness(count, options)
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    // Two passes each: every monitor is Up.
    await vi.advanceTimersByTimeAsync(120_000)
    expect(h.ups()).toHaveLength(count)
  }

  it('opens before a broken network confirms any Down, holds for 5 minutes, and writes no Down', async () => {
    await startUp(30)
    for (let i = 0; i < 30; i++) h.failing.add(url(i))
    await vi.advanceTimersByTimeAsync(300_000)
    expect(h.runtime.breaker.isOpen()).toBe(true)
    expect(h.backend.breaker.open).toHaveBeenCalled()
    expect(h.downs()).toEqual([])
    expect(heldDowns()).toHaveLength(30)
    // Renewed while it holds: the stored time is never more than a hold away.
    expect(h.stored.until!.getTime()).toBeGreaterThan(Date.now())
    expect(h.stored.until!.getTime()).toBeLessThanOrEqual(Date.now() + BREAKER_HOLD_MS)

    // Failed checks while it was open may be our own: none are counted.
    await h.runtime.stop()
    const batches = h.backend.flush.mock.calls.map((c) => (c as unknown as [string, FlushBatch])[1])
    const failures = batches.flatMap((b) => b.rollups).reduce((n, r) => n + r.counts.failures, 0)
    expect(failures).toBeLessThan(30)
    expect(batches.flatMap((b) => b.failures).length).toBe(failures)
  })

  it('closes when the network comes back, and the held monitors write nothing', async () => {
    await startUp(30)
    for (let i = 0; i < 30; i++) h.failing.add(url(i))
    await vi.advanceTimersByTimeAsync(300_000)
    expect(h.runtime.breaker.isOpen()).toBe(true)
    // The network comes back: it closes, the held monitors pass their fresh
    // check, and nothing is written.
    h.failing.clear()
    await vi.advanceTimersByTimeAsync(BREAKER_HOLD_MS + 60_000)
    expect(h.runtime.breaker.isOpen()).toBe(false)
    expect(heldDowns()).toEqual([])
    expect(h.downs()).toEqual([])
  })

  it('confirms Downs normally when fewer than 20 hosts fail and there are no canaries', async () => {
    await startUp(19)
    for (let i = 0; i < 19; i++) h.failing.add(url(i))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(h.runtime.breaker.isOpen()).toBe(false)
    expect(h.backend.breaker.open).not.toHaveBeenCalled()
    expect(h.downs()).toHaveLength(19)
  })

  it('writes Up while open, holds Down, and on close re-checks each held monitor once', async () => {
    await startUp(30)
    // A stored breaker opened by another process holds this one.
    h.stored.until = new Date(Date.now() + 600_000)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.runtime.breaker.isOpen()).toBe(true)

    h.failing.add(url(1))
    h.failing.add(url(2))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(h.downs()).toEqual([])
    expect(heldDowns()).toEqual([id(1), id(2)].sort())

    // Monitor 2 recovers while held: it leaves the held set and stays Up.
    h.failing.delete(url(2))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(heldDowns()).toEqual([id(1)])

    // The stored breaker runs out. The next lease tick closes it and re-checks
    // monitor 1 at once, not at its next slot.
    const probesBefore = h.probe.mock.calls.filter(
      ([r]) => r.type === 'http' && r.request.url === url(1)
    ).length
    h.stored.until = null
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.runtime.breaker.isOpen()).toBe(false)
    expect(
      h.probe.mock.calls.filter(([r]) => r.type === 'http' && r.request.url === url(1)).length
    ).toBe(probesBefore + 3)
    expect(h.downs()).toEqual([expect.objectContaining({ componentId: id(1) })])
  })

  it('records Up for a monitor that was Down while the breaker is open', async () => {
    h = harness(1)
    h.failing.add(url(0))
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(h.downs()).toHaveLength(1)
    h.stored.until = new Date(Date.now() + 600_000)
    await vi.advanceTimersByTimeAsync(10_000)
    h.failing.clear()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(h.runtime.breaker.isOpen()).toBe(true)
    expect(h.ups()).toHaveLength(1)
  })

  it('opens again before writing when the network is still broken at close', async () => {
    await startUp(30)
    for (let i = 0; i < 30; i++) h.failing.add(url(i))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(heldDowns()).toHaveLength(30)
    // Restart-like: this process forgets its own trip, so only the stored
    // breaker held it, and that runs out while the network is still down.
    const control = (h.runtime as unknown as { breaker: { localUntil: number; trippedAt: null } })
      .breaker
    control.localUntil = 0
    control.trippedAt = null
    h.stored.until = null
    await vi.advanceTimersByTimeAsync(10_000)
    // The fresh checks all ran first, fed the breaker and opened it again.
    expect(h.runtime.breaker.isOpen()).toBe(true)
    expect(h.downs()).toEqual([])
    expect(heldDowns()).toHaveLength(30)
  })

  it('holds a Down the backend refuses because the stored breaker opened, and keeps checking', async () => {
    h = harness(1)
    h.failing.add(url(0))
    h.backend.recordSourceVerdict.mockResolvedValueOnce({ written: false, reason: 'breaker_open' })
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(heldDowns()).toEqual([id(0)])
    expect(h.runtime.snapshot().workspaces.ws_acme).toEqual([id(0)])
    // Nothing is stored, so the next check confirms it.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.downs()).toHaveLength(2)
    expect(heldDowns()).toEqual([])
  })

  describe('canaries', () => {
    it('open the breaker when a majority fail, even with few hosts', async () => {
      await startUp(2, { canaries: true })
      h.failing.add(CANARIES[0])
      await vi.advanceTimersByTimeAsync(30_000)
      expect(h.runtime.breaker.isOpen()).toBe(false)
      h.failing.add(CANARIES[1])
      h.failing.add(url(0))
      await vi.advanceTimersByTimeAsync(120_000)
      expect(h.runtime.breaker.isOpen()).toBe(true)
      expect(h.downs()).toEqual([])
      // Back: the breaker closes after its hold and monitor 0, still failing,
      // is confirmed by its fresh check.
      h.failing.delete(CANARIES[0])
      h.failing.delete(CANARIES[1])
      await vi.advanceTimersByTimeAsync(30_000 + BREAKER_HOLD_MS + 10_000)
      expect(h.runtime.breaker.isOpen()).toBe(false)
      expect(h.downs()).toEqual([expect.objectContaining({ componentId: id(0) })])
    })

    it('do not run while no shard is held', async () => {
      h = harness(1, { canaries: true })
      h.backend.lease.claim.mockResolvedValue({ shardCount: 1, grants: [] })
      h.runtime.start()
      await vi.advanceTimersByTimeAsync(120_000)
      expect(h.probe).not.toHaveBeenCalled()
    })
  })
})
