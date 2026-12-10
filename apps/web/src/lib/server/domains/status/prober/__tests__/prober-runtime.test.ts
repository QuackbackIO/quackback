/**
 * The prober runtime on a fake clock with a fake backend: lease liveness on
 * the monotonic clock, check slots, retries, thresholds, writing only on a
 * flip and advancing only after the write commits, the lag guard, reloads,
 * and the shutdown order.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusComponentId } from '@quackback/ids'
import type { ProbeResult } from '../../monitor/probe-client'
import type { RecordSourceVerdictResult } from '../../status.monitor'
import type { MonitorAssignment } from '../prober-assignments'
import type { ProberBackend, ProberVerdict, WorkspaceAssignments } from '../prober-backend'
import type { LeaseGrant } from '../prober-lease'
import type { LagGuard } from '../prober-lag'
import { ProberRuntime } from '../prober-runtime'
import { checkOffsetMs, nextRunAt } from '../prober-schedule'
import { flushOffsetMs } from '../prober-flush'
import type { FlushBatch } from '../prober-rollups'
import type { FreshCheckRequest } from '../prober-fresh-check'
import { FreshCheckResponder, verifyNow } from '../prober-verify'

const logged = vi.hoisted(() => ({ warn: vi.fn() }))

vi.mock('@/lib/server/logger', () => {
  const noop = () => {}
  const log = { trace: noop, debug: noop, info: noop, error: noop, fatal: noop, warn: logged.warn }
  return { logger: { ...log, child: () => log } }
})

const warn = logged.warn

const T0 = 1_800_000_000_000
const MONITOR = 'status_comp_acme' as StatusComponentId
const OTHER = 'status_comp_other' as StatusComponentId
const GRANT: LeaseGrant = { shard: 0, epoch: 4, token: 'tok' }
const WRITTEN: RecordSourceVerdictResult = { written: true, transition: null, downtimeId: null }

function assignment(
  id: StatusComponentId,
  overrides: Partial<MonitorAssignment> = {}
): MonitorAssignment {
  return {
    componentId: id,
    configRevision: 0,
    intervalMs: 60_000,
    probe: { type: 'http', request: { url: `https://example.com/${id}` } },
    fingerprint: `${id}:v1`,
    ...overrides,
  }
}

function result(outcome: ProbeResult['outcome']): ProbeResult {
  return {
    outcome,
    cause: outcome === 'down' ? 'status_code' : outcome === 'not_checked' ? 'busy' : null,
    detail: outcome === 'down' ? '503' : null,
    statusCode: outcome === 'down' ? 503 : 200,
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

interface Harness {
  runtime: ProberRuntime
  backend: {
    sourceId: string
    lease: {
      claim: ReturnType<typeof vi.fn>
      renew: ReturnType<typeof vi.fn>
      release: ReturnType<typeof vi.fn>
    }
    assignments: ReturnType<typeof vi.fn>
    recordSourceVerdict: ReturnType<typeof vi.fn>
    flush: ReturnType<typeof vi.fn>
    breaker: { open: ReturnType<typeof vi.fn>; openUntil: ReturnType<typeof vi.fn> }
    freshChecks: { pending: ReturnType<typeof vi.fn>; answer: ReturnType<typeof vi.fn> }
  }
  probe: ReturnType<typeof vi.fn>
  lag: LagGuard & { stalledSince: ReturnType<typeof vi.fn> }
  order: string[]
  monitors: { list: MonitorAssignment[] }
  verdicts: () => ProberVerdict[]
}

function harness(
  initial: MonitorAssignment[] = [assignment(MONITOR)],
  reloadMs = 3_600_000,
  extra: Partial<ConstructorParameters<typeof ProberRuntime>[0]> = {}
): Harness {
  const order: string[] = []
  const monitors = { list: initial }
  const backend = {
    sourceId: 'builtin',
    lease: {
      claim: vi.fn(async () => ({ shardCount: 1, grants: [GRANT] })),
      renew: vi.fn(async (grants: LeaseGrant[]) => grants),
      release: vi.fn(async () => {
        order.push('release')
      }),
    },
    assignments: vi.fn(
      async ({ grants }: { grants: LeaseGrant[] }): Promise<WorkspaceAssignments[]> =>
        grants.length
          ? [
              {
                workspaceKey: 'ws_acme',
                shard: 0,
                epoch: grants[0].epoch,
                status: 'ok',
                monitors: monitors.list,
              },
            ]
          : []
    ),
    recordSourceVerdict: vi.fn(async (): Promise<RecordSourceVerdictResult> => {
      order.push('verdict')
      return WRITTEN
    }),
    flush: vi.fn(async () => {
      order.push('flush')
      return 'written'
    }),
    breaker: { open: vi.fn(async () => null), openUntil: vi.fn(async () => null) },
    freshChecks: {
      pending: vi.fn(async (): Promise<FreshCheckRequest[]> => []),
      answer: vi.fn(async () => {}),
    },
  }
  const probe = vi.fn(async () => result('up'))
  const lag = { start: vi.fn(), stop: vi.fn(), stalledSince: vi.fn(() => false) }
  const runtime = new ProberRuntime({
    backend: backend as unknown as ProberBackend,
    clock: { now: () => Date.now(), monotonic: () => Date.now() - T0 },
    probe,
    lag,
    reloadMs,
    ...extra,
  })
  return {
    runtime,
    backend,
    probe,
    lag,
    order,
    monitors,
    verdicts: () =>
      (backend.recordSourceVerdict.mock.calls as unknown as Array<[string, ProberVerdict]>).map(
        (c) => c[1]
      ),
  }
}

/** Advance to just after the monitor's next slot, letting the check finish. */
async function toNextSlot(id: StatusComponentId = MONITOR, intervalMs = 60_000) {
  const now = Date.now()
  const at = nextRunAt(now, intervalMs, checkOffsetMs('builtin', id, intervalMs))
  await vi.advanceTimersByTimeAsync(at - now + 1)
}

describe('prober runtime', () => {
  let h: Harness

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(T0)
  })

  afterEach(async () => {
    await h?.runtime.stop()
    vi.useRealTimers()
  })

  it('claims, loads the leased workspace and checks each monitor at its slot', async () => {
    h = harness([assignment(MONITOR), assignment(OTHER, { intervalMs: 30_000 })])
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.backend.lease.claim).toHaveBeenCalledTimes(1)
    expect(h.backend.assignments).toHaveBeenCalledWith({
      shardCount: 1,
      grants: [GRANT],
      workspaceKey: undefined,
    })
    expect(h.runtime.snapshot().workspaces).toEqual({ ws_acme: [OTHER, MONITOR].sort() })

    const seen: Array<[string, number]> = []
    h.probe.mockImplementation(async ({ request }: { request: { url: string } }) => {
      seen.push([request.url, Date.now()])
      return result('up')
    })
    await vi.advanceTimersByTimeAsync(120_000)
    for (const [url, at] of seen) {
      const id = url.endsWith(MONITOR) ? MONITOR : OTHER
      const interval = id === MONITOR ? 60_000 : 30_000
      expect((at - checkOffsetMs('builtin', id, interval)) % interval).toBe(0)
    }
    expect(seen.filter(([u]) => u.endsWith(MONITOR))).toHaveLength(2)
    expect(seen.filter(([u]) => u.endsWith(OTHER))).toHaveLength(4)
  })

  it('writes Up once after 2 passes, then nothing while it stays Up', async () => {
    h = harness()
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    await toNextSlot()
    expect(h.backend.recordSourceVerdict).not.toHaveBeenCalled()
    await toNextSlot()
    expect(h.verdicts()).toEqual([
      expect.objectContaining({
        componentId: MONITOR,
        sourceId: 'builtin',
        verdict: 'up',
        epoch: 4,
        configRevision: 0,
        firstFailedAt: null,
        rootCause: null,
        sample: null,
        leaseLive: true,
      }),
    ])
    await toNextSlot()
    await toNextSlot()
    expect(h.backend.recordSourceVerdict).toHaveBeenCalledTimes(1)
  })

  it('retries a failure twice, then confirms Down on the second failed check with its first failure time', async () => {
    h = harness()
    h.probe.mockResolvedValue(result('down'))
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    await toNextSlot()
    const firstCheckAt = Date.now() - 1
    expect(h.probe).toHaveBeenCalledTimes(3)
    expect(h.backend.recordSourceVerdict).not.toHaveBeenCalled()
    await toNextSlot()
    expect(h.probe).toHaveBeenCalledTimes(6)
    expect(h.verdicts()).toEqual([
      expect.objectContaining({
        verdict: 'down',
        firstFailedAt: new Date(firstCheckAt),
        rootCause: 'HTTP 503',
        sample: expect.objectContaining({ method: 'GET' }),
      }),
    ])
  })

  it('counts a check that passes on a retry as a pass', async () => {
    h = harness()
    h.probe
      .mockResolvedValueOnce(result('down'))
      .mockResolvedValueOnce(result('up'))
      .mockResolvedValueOnce(result('down'))
      .mockResolvedValueOnce(result('down'))
      .mockResolvedValueOnce(result('up'))
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    await toNextSlot()
    await toNextSlot()
    expect(h.probe).toHaveBeenCalledTimes(5)
    expect(h.verdicts().map((v) => v.verdict)).toEqual(['up'])
  })

  it('ignores a check the probe client could not run', async () => {
    h = harness()
    h.probe.mockResolvedValue(result('not_checked'))
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    for (let i = 0; i < 4; i++) await toNextSlot()
    // Not retried, not counted.
    expect(h.probe).toHaveBeenCalledTimes(4)
    expect(h.backend.recordSourceVerdict).not.toHaveBeenCalled()
  })

  it('advances the verdict only after the write commits, and asks again after a failed write', async () => {
    h = harness()
    h.probe.mockResolvedValue(result('down'))
    h.backend.recordSourceVerdict.mockRejectedValueOnce(new Error('connection reset'))
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    await toNextSlot()
    const firstCheckAt = Date.now() - 1
    await toNextSlot()
    expect(h.backend.recordSourceVerdict).toHaveBeenCalledTimes(1)
    await toNextSlot()
    expect(h.backend.recordSourceVerdict).toHaveBeenCalledTimes(2)
    expect(h.verdicts()[1]).toMatchObject({
      verdict: 'down',
      firstFailedAt: new Date(firstCheckAt),
    })
    await toNextSlot()
    expect(h.backend.recordSourceVerdict).toHaveBeenCalledTimes(2)
  })

  it('discards a check that overlapped a stall and skips the confirmation while stalled', async () => {
    h = harness()
    h.probe.mockResolvedValue(result('down'))
    h.lag.stalledSince.mockReturnValue(true)
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    for (let i = 0; i < 3; i++) await toNextSlot()
    expect(h.backend.recordSourceVerdict).not.toHaveBeenCalled()

    // Stalls end: the discarded checks counted for nothing, so two more
    // failures are needed.
    h.lag.stalledSince.mockReturnValue(false)
    await toNextSlot()
    expect(h.backend.recordSourceVerdict).not.toHaveBeenCalled()
    await toNextSlot()
    expect(h.verdicts().map((v) => v.verdict)).toEqual(['down'])
  })

  it('skips the confirmation when the loop stalls after the check counted', async () => {
    h = harness()
    h.probe.mockResolvedValue(result('down'))
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    await toNextSlot()
    // The second check counts (first lag read), then the stall is seen at
    // confirmation (second read).
    h.lag.stalledSince.mockReturnValueOnce(false).mockReturnValueOnce(true)
    await toNextSlot()
    expect(h.backend.recordSourceVerdict).not.toHaveBeenCalled()
    await toNextSlot()
    expect(h.verdicts().map((v) => v.verdict)).toEqual(['down'])
  })

  it('renews every 10 s and keeps probing while renewals succeed', async () => {
    h = harness()
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.backend.lease.renew).toHaveBeenCalledTimes(6)
    expect(h.backend.lease.claim).toHaveBeenCalledTimes(1)
    expect(h.runtime.isLive(0)).toBe(true)
  })

  it('keeps renewing every 10 s while a read of the stored breaker hangs', async () => {
    h = harness()
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    // From now on the breaker read never answers (its table is locked, say).
    h.backend.breaker.openUntil.mockReturnValue(new Promise(() => {}))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.backend.lease.renew).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(h.backend.lease.renew).toHaveBeenCalledTimes(4)
    expect(h.backend.lease.claim).toHaveBeenCalledTimes(1)
    expect(h.runtime.isLive(0)).toBe(true)
  })

  it('reads the breaker one at a time while a read is pending', async () => {
    h = harness(undefined, undefined, { breakerReadTimeoutMs: 1_000_000 })
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.backend.breaker.openUntil).toHaveBeenCalledTimes(1)
    h.backend.breaker.openUntil.mockReturnValue(new Promise(() => {}))
    // Ticks at 10, 20 and 30 s: the first starts a read, the others find it pending.
    await vi.advanceTimersByTimeAsync(30_000)
    expect(h.backend.breaker.openUntil).toHaveBeenCalledTimes(2)
  })

  it('warns once on a hung breaker read and starts no second read until it settles', async () => {
    h = harness()
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    let answer!: (until: Date | null) => void
    h.backend.breaker.openUntil.mockReturnValue(
      new Promise<Date | null>((resolve) => {
        answer = resolve
      })
    )
    warn.mockClear()
    // The read started at 10 s is still pending at 18 s and 40 s: one warn, no new read.
    await vi.advanceTimersByTimeAsync(40_000)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][1]).toMatch(/still pending; no new read/)
    expect(warn.mock.calls[0][0]).toMatchObject({ timeoutMs: 8_000 })
    expect(h.backend.breaker.openUntil).toHaveBeenCalledTimes(2)
    expect(h.runtime.isLive(0)).toBe(true)
    // Once it settles, the next tick reads again.
    h.backend.breaker.openUntil.mockResolvedValue(null)
    answer(null)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.backend.breaker.openUntil).toHaveBeenCalledTimes(3)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('logs no slow-read warning once it has stopped', async () => {
    h = harness()
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    // The read started by the 10 s tick never answers.
    h.backend.breaker.openUntil.mockReturnValue(new Promise(() => {}))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.backend.breaker.openUntil).toHaveBeenCalledTimes(2)
    warn.mockClear()
    await h.runtime.stop()
    // Well past the read's 8 s warning time: a stopped prober has nothing to warn about.
    await vi.advanceTimersByTimeAsync(20_000)
    expect(warn).not.toHaveBeenCalled()
  })

  it('writes nothing from a check that outlasted the safe window', async () => {
    h = harness()
    h.probe.mockResolvedValue(result('down'))
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    await toNextSlot()
    // The confirming check hangs while every renew fails and the window ends.
    let finish!: (r: ProbeResult) => void
    h.probe.mockImplementationOnce(
      () =>
        new Promise<ProbeResult>((resolve) => {
          finish = resolve
        })
    )
    await toNextSlot()
    expect(finish).toBeTypeOf('function')
    h.backend.lease.renew.mockRejectedValue(new Error('database unreachable'))
    await vi.advanceTimersByTimeAsync(40_000)
    expect(h.runtime.isLive(0)).toBe(false)
    finish(result('down'))
    await vi.advanceTimersByTimeAsync(0)
    expect(h.backend.recordSourceVerdict).not.toHaveBeenCalled()
  })

  it('stops probing at TTL minus 5 s after the last renew that was sent and succeeded', async () => {
    h = harness()
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    // Claim sent at 0. Renew at 10 s succeeds: live until 10 + 30 - 5 = 35 s.
    await vi.advanceTimersByTimeAsync(10_000)
    h.backend.lease.renew.mockRejectedValue(new Error('database unreachable'))
    await vi.advanceTimersByTimeAsync(24_999)
    expect(h.runtime.isLive(0)).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.runtime.isLive(0)).toBe(false)

    const before = h.probe.mock.calls.length
    await vi.advanceTimersByTimeAsync(120_000)
    expect(h.probe.mock.calls.length).toBe(before)
  })

  it('times the safe window from before the renew is sent, not from its reply', async () => {
    h = harness()
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    // A renew that takes 20 s to come back: the window still starts at 10 s.
    h.backend.lease.renew.mockImplementationOnce(
      (grants: LeaseGrant[]) => new Promise((resolve) => setTimeout(() => resolve(grants), 20_000))
    )
    h.backend.lease.renew.mockRejectedValue(new Error('database unreachable'))
    await vi.advanceTimersByTimeAsync(10_000 + 20_000)
    expect(h.runtime.isLive(0)).toBe(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(h.runtime.isLive(0)).toBe(false)
  })

  it('drops a shard the renew did not return, at once, and claims again', async () => {
    h = harness()
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    h.backend.lease.renew.mockResolvedValueOnce([])
    h.backend.lease.claim.mockResolvedValue({ shardCount: 1, grants: [] })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.runtime.isLive(0)).toBe(false)
    expect(h.runtime.snapshot()).toEqual({ shards: [], workspaces: {} })
    expect(h.backend.lease.claim).toHaveBeenCalledTimes(2)
    const before = h.probe.mock.calls.length
    await vi.advanceTimersByTimeAsync(120_000)
    expect(h.probe.mock.calls.length).toBe(before)
  })

  it('renews again at once after a renew that took longer than the interval', async () => {
    h = harness()
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    // The renew at 10 s takes 25 s; the ticks at 20 s and 30 s pass meanwhile.
    h.backend.lease.renew.mockImplementationOnce(
      (grants: LeaseGrant[]) =>
        new Promise<LeaseGrant[]>((resolve) => setTimeout(() => resolve(grants), 25_000))
    )
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.backend.lease.renew).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(25_000)
    // At 35 s, not on the next tick at 40 s.
    expect(h.backend.lease.renew).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(h.backend.lease.renew).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(h.backend.lease.renew).toHaveBeenCalledTimes(3)
  })

  describe('counts of a shard whose lease lapsed', () => {
    const counted = (h: Harness) =>
      (h.backend.flush.mock.calls as unknown as Array<[string, FlushBatch]>).map(([, batch]) => [
        batch.epoch,
        batch.rollups.reduce((n, r) => n + r.counts.checks, 0),
      ])

    const grant = (epoch: number): LeaseGrant => ({ shard: 0, epoch, token: `tok-${epoch}` })
    /** Hold the next load until the returned function is called. */
    function holdNextLoad(h: Harness): () => void {
      let loaded!: () => void
      const original = h.backend.assignments.getMockImplementation() as (args: {
        grants: LeaseGrant[]
      }) => Promise<WorkspaceAssignments[]>
      h.backend.assignments.mockImplementationOnce(async (args: { grants: LeaseGrant[] }) => {
        await new Promise<void>((resolve) => (loaded = resolve))
        return original(args)
      })
      return () => loaded()
    }

    // Whether a claim came between is the flush scheduler's call (prober-flush.test.ts).
    it('are written under the next epoch when this process claims it with nobody in between', async () => {
      h = harness()
      h.runtime.start()
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      const checks = h.probe.mock.calls.length
      expect(checks).toBeGreaterThanOrEqual(4)
      h.backend.lease.renew.mockResolvedValueOnce([])
      h.backend.lease.claim.mockResolvedValueOnce({ shardCount: 1, grants: [grant(5)] })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(h.runtime.snapshot().shards).toEqual([grant(5)])
      await h.runtime.stop()
      expect(counted(h)).toEqual([[5, checks]])
    })

    it('carry over through a second lapse that comes before the workspace is loaded again', async () => {
      h = harness()
      h.runtime.start()
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      const checks = h.probe.mock.calls.length
      // The load after the first re-claim waits until after the second.
      const loaded = holdNextLoad(h)
      h.backend.lease.renew.mockResolvedValueOnce([]).mockResolvedValueOnce([])
      h.backend.lease.claim
        .mockResolvedValueOnce({ shardCount: 1, grants: [grant(5)] })
        .mockResolvedValueOnce({ shardCount: 1, grants: [grant(6)] })
      await vi.advanceTimersByTimeAsync(20_000)
      loaded()
      await vi.advanceTimersByTimeAsync(0)
      expect(h.runtime.snapshot().shards).toEqual([grant(6)])
      await h.runtime.stop()
      expect(counted(h)).toEqual([[6, checks]])
    })

    it('are written at shutdown under the epoch they were carried over to, before the workspace is loaded again', async () => {
      h = harness()
      h.runtime.start()
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      const checks = h.probe.mock.calls.length
      expect(checks).toBeGreaterThanOrEqual(4)
      // The load after the re-claim has not answered when the process stops.
      const loaded = holdNextLoad(h)
      h.backend.lease.renew.mockResolvedValueOnce([])
      h.backend.lease.claim.mockResolvedValueOnce({ shardCount: 1, grants: [grant(5)] })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(h.runtime.snapshot().workspaces).toEqual({})
      await h.runtime.stop()
      loaded()
      expect(counted(h)).toEqual([[5, checks]])
    })
  })

  it('stops a shard when a write says a later owner fenced it', async () => {
    h = harness()
    h.probe.mockResolvedValue(result('down'))
    h.backend.recordSourceVerdict.mockResolvedValue({ written: false, reason: 'stale_epoch' })
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    await toNextSlot()
    await toNextSlot()
    expect(h.backend.recordSourceVerdict).toHaveBeenCalledTimes(1)
    expect(h.runtime.snapshot().shards).toEqual([])
    const before = h.probe.mock.calls.length
    h.backend.lease.claim.mockResolvedValue({ shardCount: 1, grants: [] })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(h.probe.mock.calls.length).toBe(before)
  })

  it('does not probe a workspace whose fence names a later owner', async () => {
    h = harness()
    h.backend.assignments.mockResolvedValue([
      { workspaceKey: 'ws_acme', shard: 0, epoch: 4, status: 'fenced', monitors: [] },
    ])
    h.backend.lease.claim
      .mockResolvedValueOnce({ shardCount: 1, grants: [GRANT] })
      .mockResolvedValue({ shardCount: 1, grants: [] })
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(h.probe).not.toHaveBeenCalled()
    expect(h.runtime.snapshot().shards).toEqual([])
  })

  it('reloads one workspace: a changed check starts over, a removed monitor stops', async () => {
    h = harness([assignment(MONITOR), assignment(OTHER)])
    h.probe.mockResolvedValue(result('down'))
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    await toNextSlot()
    h.monitors.list = [assignment(MONITOR, { configRevision: 1, fingerprint: 'changed' })]
    await h.runtime.reloadWorkspace('ws_acme')
    expect(h.runtime.snapshot().workspaces).toEqual({ ws_acme: [MONITOR] })
    // The failure counted before the edit is forgotten: one more is not enough.
    await toNextSlot()
    expect(h.verdicts().filter((v) => v.componentId === MONITOR)).toEqual([])
    await toNextSlot()
    expect(h.verdicts()).toEqual([
      expect.objectContaining({ componentId: MONITOR, verdict: 'down', configRevision: 1 }),
    ])
    expect(h.backend.assignments).toHaveBeenLastCalledWith(
      expect.objectContaining({ workspaceKey: 'ws_acme' })
    )
  })

  it('discards a check still running when a reload removes its monitor (a pause)', async () => {
    h = harness()
    h.probe.mockResolvedValue(result('down'))
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    await toNextSlot()
    // The next check hangs on the network while the monitor is paused.
    let finish: (r: ProbeResult) => void = () => {}
    h.probe.mockImplementation(() => new Promise<ProbeResult>((resolve) => (finish = resolve)))
    await toNextSlot()
    expect(h.probe).toHaveBeenCalledTimes(4)
    h.monitors.list = []
    await h.runtime.reloadWorkspace('ws_acme')
    finish(result('down'))
    await vi.advanceTimersByTimeAsync(0)
    // No retry, no verdict, and nothing for the flush.
    expect(h.probe).toHaveBeenCalledTimes(4)
    expect(h.backend.recordSourceVerdict).not.toHaveBeenCalled()
    await h.runtime.stop()
    // Only the check before the pause is counted.
    const flushed = (h.backend.flush.mock.calls as unknown as Array<[string, FlushBatch]>).flatMap(
      ([, batch]) => batch.rollups
    )
    expect(flushed.reduce((n, r) => n + r.counts.checks, 0)).toBe(1)
  })

  it('picks up edits on the periodic reload', async () => {
    h = harness([assignment(MONITOR)], 15_000)
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    h.monitors.list = [assignment(MONITOR), assignment(OTHER)]
    await vi.advanceTimersByTimeAsync(15_000)
    expect(h.runtime.snapshot().workspaces).toEqual({ ws_acme: [OTHER, MONITOR].sort() })
  })

  it('re-reads the workspace when a write says the check changed', async () => {
    h = harness()
    h.probe.mockResolvedValue(result('down'))
    h.backend.recordSourceVerdict.mockResolvedValueOnce({ written: false, reason: 'stale_config' })
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    const loads = h.backend.assignments.mock.calls.length
    await toNextSlot()
    await toNextSlot()
    expect(h.backend.assignments.mock.calls.length).toBe(loads + 1)
    expect(h.backend.assignments).toHaveBeenLastCalledWith(
      expect.objectContaining({ workspaceKey: 'ws_acme' })
    )
  })

  it('gives the lease up when there is nothing to check, and does not renew it', async () => {
    h = harness([])
    h.backend.lease.claim
      .mockResolvedValueOnce({ shardCount: 1, grants: [GRANT] })
      .mockResolvedValue({ shardCount: 0, grants: [] })
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.backend.lease.release).toHaveBeenCalledWith([GRANT])
    expect(h.runtime.snapshot().shards).toEqual([])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.backend.lease.renew).not.toHaveBeenCalled()
    // It keeps asking, so a first monitor is picked up.
    expect(h.backend.lease.claim).toHaveBeenCalledTimes(7)
  })

  it('a check-changed answer that lands after a reload leaves exactly one check for the monitor', async () => {
    h = harness()
    h.probe.mockResolvedValue(result('down'))
    let answer!: (r: RecordSourceVerdictResult) => void
    h.backend.recordSourceVerdict.mockImplementationOnce(
      () => new Promise<RecordSourceVerdictResult>((resolve) => (answer = resolve))
    )
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    await toNextSlot()
    await toNextSlot()
    expect(answer).toBeTypeOf('function')
    // The edit is picked up while the write is still out.
    h.monitors.list = [assignment(MONITOR, { configRevision: 1, fingerprint: 'edited' })]
    await h.runtime.reloadWorkspace('ws_acme')
    answer({ written: false, reason: 'stale_config' })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.runtime.snapshot().workspaces).toEqual({ ws_acme: [MONITOR] })

    h.probe.mockClear()
    h.probe.mockResolvedValue(result('up'))
    await toNextSlot()
    expect(h.probe).toHaveBeenCalledTimes(1)
  })

  it('a fenced answer for an old epoch does not drop the shard claimed again since', async () => {
    h = harness()
    h.probe.mockResolvedValue(result('down'))
    let answer!: (r: RecordSourceVerdictResult) => void
    h.backend.recordSourceVerdict.mockImplementationOnce(
      () => new Promise<RecordSourceVerdictResult>((resolve) => (answer = resolve))
    )
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    await toNextSlot()
    await toNextSlot()
    expect(answer).toBeTypeOf('function')
    // The lease is lost and claimed again with a new epoch while the write is out.
    const again: LeaseGrant = { shard: 0, epoch: 5, token: 'tok-2' }
    h.backend.lease.renew.mockResolvedValueOnce([])
    h.backend.lease.claim.mockResolvedValueOnce({ shardCount: 1, grants: [again] })
    await h.runtime.tickLease()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.runtime.snapshot().shards).toEqual([again])
    answer({ written: false, reason: 'stale_epoch' })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.runtime.snapshot().shards).toEqual([again])
    expect(h.runtime.isLive(0)).toBe(true)
  })

  it("flushes the counted checks at the workspace's point in each 15 minutes, with its epoch", async () => {
    h = harness()
    for (let i = 0; i < 3; i++) h.probe.mockResolvedValueOnce(result('down'))
    h.runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    const interval = 15 * 60_000
    const flushAt = nextRunAt(Date.now(), interval, flushOffsetMs('ws_acme', interval))
    // Not checked by the probe client: counts for nothing.
    h.probe.mockResolvedValueOnce(result('not_checked'))
    await vi.advanceTimersByTimeAsync(flushAt - Date.now() - 1)
    expect(h.backend.flush).not.toHaveBeenCalled()
    const checks = h.probe.mock.calls.length - 3 // the first check's two retries, the skipped one
    await vi.advanceTimersByTimeAsync(1)
    expect(h.backend.flush).toHaveBeenCalledTimes(1)
    const [key, batch, retry] = h.backend.flush.mock.calls[0] as unknown as [
      string,
      FlushBatch,
      boolean,
    ]
    expect([key, batch.epoch, retry]).toEqual(['ws_acme', 4, false])
    const counted = batch.rollups.reduce((n, r) => n + r.counts.checks, 0)
    const failed = batch.rollups.reduce((n, r) => n + r.counts.failures, 0)
    expect([counted, failed]).toEqual([checks, 1])
    expect(batch.failures).toEqual([
      expect.objectContaining({
        componentId: MONITOR,
        statusCode: 503,
        rootCause: 'HTTP 503',
      }),
    ])
  })

  describe('fresh checks for the unattended post guard', () => {
    it('verifyNow runs one check that counts for nothing, for a monitor it holds', async () => {
      h = harness()
      h.probe.mockResolvedValue(result('down'))
      h.runtime.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(await verifyNow(h.runtime, 'ws_acme', MONITOR, 0)).toBe('down')
      // With its retries, like any check; no verdict, nothing for the flush.
      expect(h.probe).toHaveBeenCalledTimes(3)
      expect(h.backend.recordSourceVerdict).not.toHaveBeenCalled()

      h.probe.mockResolvedValue(result('up'))
      expect(await verifyNow(h.runtime, 'ws_acme', MONITOR, 0)).toBe('up')
    })

    it('verifyNow is null for a workspace it does not hold, and not_checked for a stale revision', async () => {
      h = harness()
      h.runtime.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(await verifyNow(h.runtime, 'ws_other', MONITOR, 0)).toBeNull()
      expect(await verifyNow(h.runtime, 'ws_acme', MONITOR, 3)).toBe('not_checked')
      expect(await verifyNow(h.runtime, 'ws_acme', OTHER, 0)).toBe('not_checked')
      expect(h.probe).not.toHaveBeenCalled()
    })

    it('verifyNow is null once the lease is gone', async () => {
      h = harness()
      h.runtime.start()
      await vi.advanceTimersByTimeAsync(0)
      await h.runtime.stop()
      expect(await verifyNow(h.runtime, 'ws_acme', MONITOR, 0)).toBeNull()
    })

    it('answers open requests where a monitor is not known to be Up, and reads nothing once all are Up', async () => {
      h = harness()
      const request: FreshCheckRequest = {
        componentId: MONITOR,
        configRevision: 0,
        requestedAt: new Date(T0),
      }
      h.backend.freshChecks.pending.mockResolvedValue([request])
      const responder = new FreshCheckResponder(h.runtime, h.backend as unknown as ProberBackend)
      h.runtime.start()
      await vi.advanceTimersByTimeAsync(0)
      // Just claimed, nothing confirmed yet: a request may be waiting.
      h.probe.mockResolvedValue(result('down'))
      await responder.poll()
      await vi.advanceTimersByTimeAsync(0)
      expect(h.backend.freshChecks.answer).toHaveBeenCalledWith('ws_acme', request, 'down')

      // Confirmed Up: no read at all.
      h.probe.mockResolvedValue(result('up'))
      await toNextSlot()
      await toNextSlot()
      h.backend.freshChecks.pending.mockClear()
      await responder.poll()
      expect(h.backend.freshChecks.pending).not.toHaveBeenCalled()

      // Failing again: read and answered.
      h.probe.mockResolvedValue(result('down'))
      await toNextSlot()
      await responder.poll()
      expect(h.backend.freshChecks.pending).toHaveBeenCalledWith('ws_acme')
    })
  })

  describe('shutdown', () => {
    it('releases the leases first, lets in-flight checks settle without writing, then flushes', async () => {
      h = harness()
      h.probe.mockResolvedValue(result('down'))
      h.runtime.start()
      await vi.advanceTimersByTimeAsync(0)
      await toNextSlot()

      // The second failing check is in flight when the stop begins.
      let finish!: (r: ProbeResult) => void
      h.probe.mockImplementationOnce(
        () =>
          new Promise<ProbeResult>((resolve) => {
            finish = resolve
          })
      )
      await toNextSlot()
      expect(finish).toBeTypeOf('function')
      h.order.push('stop')
      const renewals = h.backend.lease.renew.mock.calls.length
      const stopped = h.runtime.stop()
      await vi.advanceTimersByTimeAsync(0)
      expect(h.order).toEqual(['stop', 'release'])
      expect(h.backend.lease.release).toHaveBeenCalledWith([GRANT])
      expect(h.backend.flush).not.toHaveBeenCalled()

      finish(result('down'))
      await stopped
      // The late failure would have confirmed Down: it writes nothing.
      expect(h.order).toEqual(['stop', 'release', 'flush'])
      // The counted first check is flushed; the late one counts for nothing.
      expect(h.backend.flush).toHaveBeenCalledWith(
        'ws_acme',
        expect.objectContaining({
          epoch: 4,
          rollups: [expect.objectContaining({ counts: expect.objectContaining({ checks: 1 }) })],
        }),
        false
      )
      expect(h.backend.recordSourceVerdict).not.toHaveBeenCalled()
      expect(h.lag.stop).toHaveBeenCalled()

      // Nothing runs afterwards.
      const before = h.probe.mock.calls.length
      await vi.advanceTimersByTimeAsync(300_000)
      expect(h.probe.mock.calls.length).toBe(before)
      expect(h.backend.lease.renew).toHaveBeenCalledTimes(renewals)
    })

    it('still stops and flushes when the release fails', async () => {
      h = harness()
      h.backend.lease.release.mockRejectedValue(new Error('database unreachable'))
      h.runtime.start()
      await vi.advanceTimersByTimeAsync(0)
      await toNextSlot()
      await h.runtime.stop()
      expect(h.backend.flush).toHaveBeenCalledTimes(1)
    })

    it('hands back a claim that lands after the stop began', async () => {
      h = harness()
      let grant!: (r: { shardCount: number; grants: LeaseGrant[] }) => void
      h.backend.lease.claim.mockImplementationOnce(
        () => new Promise((resolve) => (grant = resolve))
      )
      h.runtime.start()
      await vi.advanceTimersByTimeAsync(0)
      const stopped = h.runtime.stop()
      grant({ shardCount: 1, grants: [GRANT] })
      await stopped
      await vi.advanceTimersByTimeAsync(0)
      expect(h.backend.lease.release).toHaveBeenCalledWith([GRANT])
      expect(h.backend.assignments).not.toHaveBeenCalled()
    })
  })
})
