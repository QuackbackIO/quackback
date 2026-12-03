/**
 * The prober: holds this source's shard leases, checks every monitor on
 * them at its slot, and writes a source verdict only when it flips.
 *
 * **Ownership.** Every `renewMs` the runtime renews the shards it holds in one
 * call, or claims when it holds fewer than the source has. A shard is live
 * until `ttlMs - safetyMs` after the moment the renew (or claim) was sent,
 * measured on a monotonic clock: if renewals fail, probing stops 5 s before
 * any other process could claim the shard. A renew that comes back without a
 * shard drops it at once. A workspace is probed only after its fence carries
 * the shard's epoch (`assignments`).
 *
 * **Checks.** A monitor runs at a stable offset inside its interval. A failed
 * check is retried at once, up to `CHECK_RETRIES` times, each on a fresh
 * connection (the probe client never reuses one). A check the client could
 * not run (`not_checked`) counts as nothing, and so does a check that
 * overlapped an event loop stall. Thresholds are per source, in memory
 * (`prober-thresholds.ts`). On a flip the lease and the loop are re-checked
 * and the flip is written through `recordSourceVerdict`; the in-memory
 * verdict moves only once that write commits.
 *
 * **Shutdown.** `stop()` gives the leases up first, so a successor can claim
 * at once, then stops the timers, lets in-flight checks settle (none of them
 * writes: the leases are gone) and flushes each workspace, best effort.
 */
import { logger } from '@/lib/server/logger'
import { probeHttp, type ProbeRequest, type ProbeResult } from '../monitor/probe-client'
import type { MonitorAssignment } from './prober-assignments'
import type { ProberBackend, WorkspaceAssignments } from './prober-backend'
import { LagMonitor, systemClock, withTimeout, type LagGuard, type ProberClock } from './prober-lag'
import { LEASE_RENEW_MS, LEASE_SAFETY_MS, LEASE_TTL_MS, type LeaseGrant } from './prober-lease'
import { checkOffsetMs, nextRunAt } from './prober-schedule'
import {
  CHECK_RETRIES,
  applyCheck,
  commitVerdict,
  initialThresholdState,
  type SourceThresholdState,
} from './prober-thresholds'

const log = logger.child({ component: 'status-prober' })

/** How often the leased workspaces' monitors are re-read, so edits are picked up. */
export const RELOAD_MS = 15_000
const STOP_STEP_TIMEOUT_MS = 5_000

export interface ProberRuntimeOptions {
  backend: ProberBackend
  clock?: ProberClock
  probe?: (request: ProbeRequest) => Promise<ProbeResult>
  lag?: LagGuard
  renewMs?: number
  ttlMs?: number
  safetyMs?: number
  reloadMs?: number
}

interface HeldShard {
  grant: LeaseGrant
  /** Monotonic ms after which this shard is not probed. */
  liveUntil: number
}

interface MonitorEntry {
  workspaceKey: string
  assignment: MonitorAssignment
  offsetMs: number
  timer: ReturnType<typeof setTimeout> | null
  running: boolean
  retired: boolean
  threshold: SourceThresholdState
}

interface WorkspaceState {
  key: string
  shard: number
  epoch: number
  monitors: Map<string, MonitorEntry>
}

export class ProberRuntime {
  private readonly backend: ProberBackend
  private readonly clock: ProberClock
  private readonly probe: (request: ProbeRequest) => Promise<ProbeResult>
  private readonly lag: LagGuard
  private readonly renewMs: number
  private readonly ttlMs: number
  private readonly safetyMs: number
  private readonly reloadMs: number

  private readonly held = new Map<number, HeldShard>()
  private shardCount = 0
  private readonly workspaces = new Map<string, WorkspaceState>()
  private readonly inFlight = new Set<Promise<void>>()
  private leaseTimer: ReturnType<typeof setInterval> | null = null
  private reloadTimer: ReturnType<typeof setInterval> | null = null
  private leaseTick: Promise<void> | null = null
  private syncChain: Promise<void> = Promise.resolve()
  private started = false
  private stopping = false
  private stopped: Promise<void> | null = null

  constructor(options: ProberRuntimeOptions) {
    this.backend = options.backend
    this.clock = options.clock ?? systemClock
    this.probe = options.probe ?? ((request) => probeHttp(request))
    this.lag = options.lag ?? new LagMonitor(this.clock)
    this.renewMs = options.renewMs ?? LEASE_RENEW_MS
    this.ttlMs = options.ttlMs ?? LEASE_TTL_MS
    this.safetyMs = options.safetyMs ?? LEASE_SAFETY_MS
    this.reloadMs = options.reloadMs ?? RELOAD_MS
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.lag.start()
    void this.tickLease()
    this.leaseTimer = setInterval(() => void this.tickLease(), this.renewMs)
    this.leaseTimer.unref?.()
    this.reloadTimer = setInterval(() => void this.sync(), this.reloadMs)
    this.reloadTimer.unref?.()
    log.info({ sourceId: this.backend.sourceId }, 'prober started')
  }

  /** Re-read one workspace's monitors now, for example after an edit. */
  reloadWorkspace(workspaceKey: string): Promise<void> {
    return this.sync(workspaceKey)
  }

  /** Whether the shard is held and inside its safe window. */
  isLive(shard: number): boolean {
    if (this.stopping) return false
    const held = this.held.get(shard)
    return held !== undefined && this.clock.monotonic() < held.liveUntil
  }

  /** What the runtime holds and checks, for status and tests. */
  snapshot(): { shards: LeaseGrant[]; workspaces: Record<string, string[]> } {
    const workspaces: Record<string, string[]> = {}
    for (const ws of this.workspaces.values()) workspaces[ws.key] = [...ws.monitors.keys()].sort()
    return { shards: [...this.held.values()].map((h) => h.grant), workspaces }
  }

  stop(): Promise<void> {
    this.stopped ??= this.shutdown()
    return this.stopped
  }

  private async shutdown(): Promise<void> {
    this.stopping = true
    // 1. Give the leases up first: a successor can claim at once, and nothing
    //    here writes a verdict from now on (`isLive` is false).
    const grants = [...this.held.values()].map((h) => h.grant)
    this.held.clear()
    if (grants.length > 0) {
      await withTimeout(this.backend.lease.release(grants), STOP_STEP_TIMEOUT_MS).catch((err) =>
        log.warn({ err }, 'prober could not release its leases; they lapse on their own')
      )
    }
    // A claim still in flight hands its shards straight back when it lands.
    if (this.leaseTick) {
      await withTimeout(this.leaseTick, STOP_STEP_TIMEOUT_MS).catch(() => {})
    }
    // 2. Stop scheduling.
    if (this.leaseTimer) clearInterval(this.leaseTimer)
    if (this.reloadTimer) clearInterval(this.reloadTimer)
    const flushes = [...this.workspaces.values()].map((ws) => ({ key: ws.key, epoch: ws.epoch }))
    for (const ws of this.workspaces.values()) this.retireAll(ws)
    this.workspaces.clear()
    this.lag.stop()
    // 3. Let in-flight checks settle.
    await withTimeout(Promise.allSettled([...this.inFlight]), STOP_STEP_TIMEOUT_MS).catch(() =>
      log.warn('prober stopped with checks still in flight')
    )
    // 4. The final flush, best effort.
    for (const { key, epoch } of flushes) {
      await withTimeout(this.backend.flush(key, epoch), STOP_STEP_TIMEOUT_MS).catch((err) =>
        log.warn({ err, workspaceKey: key }, 'final prober flush failed')
      )
    }
    log.info({ sourceId: this.backend.sourceId }, 'prober stopped')
  }

  // ---- Lease -------------------------------------------------------------

  /** One renew-or-claim pass. Never runs twice at once. */
  tickLease(): Promise<void> {
    this.leaseTick ??= this.renewOrClaim().finally(() => {
      this.leaseTick = null
    })
    return this.leaseTick
  }

  private async renewOrClaim(): Promise<void> {
    if (this.stopping) return
    const owned = [...this.held.values()].map((h) => h.grant)
    if (owned.length > 0) {
      const sentAt = this.clock.monotonic()
      try {
        const kept = await this.backend.lease.renew(owned)
        if (this.stopping) return
        const keptShards = new Set(kept.map((g) => g.shard))
        for (const grant of owned) {
          if (!keptShards.has(grant.shard)) this.dropShard(grant.shard, 'lease lost')
        }
        for (const grant of kept) {
          const held = this.held.get(grant.shard)
          if (held && held.grant.token === grant.token) held.liveUntil = this.liveUntil(sentAt)
        }
      } catch (err) {
        // Keep probing until the safe window ends; the next renew may succeed.
        log.warn({ err }, 'prober lease renew failed')
      }
    }

    if (this.stopping || (this.held.size > 0 && this.held.size >= this.shardCount)) return
    const sentAt = this.clock.monotonic()
    let claimed
    try {
      claimed = await this.backend.lease.claim()
    } catch (err) {
      log.warn({ err }, 'prober lease claim failed')
      return
    }
    if (this.stopping) {
      // Claimed while shutting down: hand it straight back.
      if (claimed.grants.length > 0)
        await this.backend.lease.release(claimed.grants).catch(() => {})
      return
    }
    this.shardCount = claimed.shardCount
    for (const grant of claimed.grants) {
      this.held.set(grant.shard, { grant, liveUntil: this.liveUntil(sentAt) })
    }
    if (claimed.grants.length > 0) {
      log.info(
        { sourceId: this.backend.sourceId, shards: claimed.grants.map((g) => [g.shard, g.epoch]) },
        'prober claimed shards'
      )
      // Not awaited: loading many workspaces must never hold up the next renew.
      void this.sync()
    }
  }

  private liveUntil(sentAt: number): number {
    return sentAt + this.ttlMs - this.safetyMs
  }

  /** Stop probing a shard's workspaces. Its lease is not ours any more, so it is not released. */
  private dropShard(shard: number, reason: string): void {
    if (!this.held.delete(shard)) return
    for (const ws of [...this.workspaces.values()]) {
      if (ws.shard !== shard) continue
      this.retireAll(ws)
      this.workspaces.delete(ws.key)
    }
    log.warn({ sourceId: this.backend.sourceId, shard, reason }, 'prober dropped a shard')
  }

  // ---- Assignments -------------------------------------------------------

  /** Load every leased workspace, or one. Loads run one after another. */
  private sync(workspaceKey?: string): Promise<void> {
    this.syncChain = this.syncChain
      .then(() => this.load(workspaceKey))
      .catch((err) => log.error({ err }, 'prober could not load its monitors'))
    return this.syncChain
  }

  private async load(workspaceKey?: string): Promise<void> {
    if (this.stopping || this.held.size === 0) return
    const results = await this.backend.assignments({
      shardCount: this.shardCount,
      grants: [...this.held.values()].map((h) => h.grant),
      workspaceKey,
    })
    if (this.stopping) return
    const seen = new Set<string>()
    for (const result of results) {
      const held = this.held.get(result.shard)
      // The shard changed hands while loading: this result is stale.
      if (!held || held.grant.epoch !== result.epoch) continue
      if (result.status === 'fenced') {
        this.dropShard(result.shard, 'a later owner stamped a workspace')
        continue
      }
      seen.add(result.workspaceKey)
      if (result.status === 'ok') this.apply(result)
    }
    const stale =
      workspaceKey === undefined ? [...this.workspaces.keys()] : seen.size ? [] : [workspaceKey]
    for (const key of stale) {
      if (seen.has(key)) continue
      const ws = this.workspaces.get(key)
      if (!ws) continue
      this.retireAll(ws)
      this.workspaces.delete(key)
    }
    const idle =
      workspaceKey === undefined &&
      results.every((r) => r.status === 'ok' && r.monitors.length === 0)
    if (idle) await this.releaseIdle()
  }

  /**
   * Nothing to check: give the leases up rather than renewing them every
   * 10 s. The next claim waits until there is a monitor (`lease.claim`).
   */
  private async releaseIdle(): Promise<void> {
    const grants = [...this.held.values()].map((h) => h.grant)
    if (grants.length === 0) return
    for (const grant of grants) this.held.delete(grant.shard)
    await this.backend.lease
      .release(grants)
      .catch((err) => log.warn({ err }, 'prober could not release an idle lease'))
    log.debug({ sourceId: this.backend.sourceId }, 'no monitors to check; prober lease released')
  }

  private apply(result: WorkspaceAssignments): void {
    let ws = this.workspaces.get(result.workspaceKey)
    if (ws && ws.epoch !== result.epoch) {
      // A new claim: verdicts start over, so the first one is re-asserted.
      this.retireAll(ws)
      ws = undefined
    }
    if (!ws) {
      ws = {
        key: result.workspaceKey,
        shard: result.shard,
        epoch: result.epoch,
        monitors: new Map(),
      }
      this.workspaces.set(ws.key, ws)
    }
    const wanted = new Map(result.monitors.map((m) => [m.componentId as string, m]))
    for (const [id, entry] of ws.monitors) {
      const next = wanted.get(id)
      if (next && next.fingerprint === entry.assignment.fingerprint) continue
      this.retire(entry)
      ws.monitors.delete(id)
    }
    for (const [id, assignment] of wanted) {
      if (ws.monitors.has(id)) continue
      const entry: MonitorEntry = {
        workspaceKey: ws.key,
        assignment,
        offsetMs: checkOffsetMs(this.backend.sourceId, id, assignment.intervalMs),
        timer: null,
        running: false,
        retired: false,
        threshold: initialThresholdState(),
      }
      ws.monitors.set(id, entry)
      this.schedule(entry)
    }
  }

  private retire(entry: MonitorEntry): void {
    entry.retired = true
    if (entry.timer) clearTimeout(entry.timer)
    entry.timer = null
  }

  private retireAll(ws: WorkspaceState): void {
    for (const entry of ws.monitors.values()) this.retire(entry)
  }

  // ---- Checks ------------------------------------------------------------

  private schedule(entry: MonitorEntry): void {
    if (entry.retired || this.stopping) return
    const now = this.clock.now()
    const at = nextRunAt(now, entry.assignment.intervalMs, entry.offsetMs)
    entry.timer = setTimeout(() => this.fire(entry), at - now)
    entry.timer.unref?.()
  }

  private fire(entry: MonitorEntry): void {
    entry.timer = null
    this.schedule(entry)
    const ws = this.workspaces.get(entry.workspaceKey)
    if (!ws || entry.retired || !this.isLive(ws.shard)) return
    // A check still running (a slow target with retries) keeps its slot.
    if (entry.running) return
    entry.running = true
    const run = this.check(entry, ws).catch((err) =>
      log.error({ err, componentId: entry.assignment.componentId }, 'monitor check failed')
    )
    const tracked = run.finally(() => {
      entry.running = false
      this.inFlight.delete(tracked)
    })
    this.inFlight.add(tracked)
  }

  private async check(entry: MonitorEntry, ws: WorkspaceState): Promise<void> {
    const startedMono = this.clock.monotonic()
    const startedAt = this.clock.now()
    let result: ProbeResult | null = null
    for (let attempt = 0; attempt <= CHECK_RETRIES; attempt++) {
      if (entry.retired || this.stopping) return
      result = await this.probe(entry.assignment.request)
      if (result.outcome !== 'down') break
    }
    if (!result || result.outcome === 'not_checked' || entry.retired || this.stopping) return
    if (this.lag.stalledSince(startedMono)) {
      log.warn(
        { componentId: entry.assignment.componentId },
        'check discarded: the event loop stalled while it ran'
      )
      return
    }
    const counted = applyCheck(entry.threshold, result.outcome === 'up', startedAt)
    entry.threshold = counted.state
    if (counted.flip) await this.confirm(entry, ws, counted.flip, result, startedMono, startedAt)
  }

  private async confirm(
    entry: MonitorEntry,
    ws: WorkspaceState,
    verdict: 'up' | 'down',
    result: ProbeResult,
    startedMono: number,
    startedAt: number
  ): Promise<void> {
    // Both re-checked at the last moment: a check with retries can outlast
    // the safe window, and a stall makes the failure our own.
    if (this.lag.stalledSince(startedMono)) return
    if (entry.retired || !this.isLive(ws.shard)) return
    const firstFailedAt = entry.threshold.firstFailedAt ?? startedAt
    const epoch = ws.epoch
    const outcome = await this.backend.recordSourceVerdict(ws.key, {
      componentId: entry.assignment.componentId,
      sourceId: this.backend.sourceId,
      verdict,
      epoch,
      configRevision: entry.assignment.configRevision,
      observedAt: new Date(this.clock.now()),
      firstFailedAt: verdict === 'down' ? new Date(firstFailedAt) : null,
      rootCause:
        verdict === 'down' && result.cause
          ? result.detail
            ? `${result.cause}: ${result.detail}`
            : result.cause
          : null,
      sample: verdict === 'down' ? result.sample : null,
      leaseLive: true,
    })
    if (outcome.written) {
      if (!entry.retired) entry.threshold = commitVerdict(entry.threshold, verdict)
      return
    }
    // Everything below acts only on what is still current: a reload or a new
    // claim may have replaced the entry or the shard while the write ran.
    if (outcome.reason === 'stale_epoch') {
      if (this.held.get(ws.shard)?.grant.epoch === epoch) {
        this.dropShard(ws.shard, 'fenced by a later owner')
      }
      return
    }
    // The monitor changed under us (edited, paused, deleted, moved off this
    // source): stop checking it and read the workspace again.
    this.retire(entry)
    if (ws.monitors.get(entry.assignment.componentId) === entry) {
      ws.monitors.delete(entry.assignment.componentId)
    }
    void this.sync(ws.key)
  }
}
