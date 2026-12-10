/**
 * The prober: holds this source's shard leases, checks every monitor on
 * them at its slot, and writes a source verdict only when it flips.
 *
 * **Ownership.** Every `renewMs` the runtime renews the shards it holds, or
 * claims more (`prober-shards.ts`); probing stops 5 s before any other
 * process could claim a shard whose renewals fail, and a shard the renew
 * did not return is dropped at once. A workspace is probed only after its
 * fence carries the shard's epoch (`assignments`).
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
 * **Circuit breaker** (`prober-breaker.ts`). Every counted check feeds the
 * hosts leg, and canaries, when configured, run on their own timer while a
 * shard is live. When either leg trips, the breaker is written to the source
 * row (`breaker_open_until`) and renewed while the condition holds; the
 * stored value is read back on every lease tick, so a breaker another
 * process opened holds this one too. While it is open, checks go on and Up
 * is written as usual, but a Down flip is held, not written. When it closes,
 * every held monitor gets one fresh check: all of them run first and feed
 * the breaker, so a network that is still broken opens it again before
 * anything is written; a monitor still failing then records its Down
 * normally (its downtime's `post_at` follows from that confirmation), and a
 * monitor that passes records nothing. A held Down never opened a downtime,
 * so "not confirmed after our network issue" leaves no trace but the log.
 *
 * **Fresh checks** (`prober-verify.ts`) for the unattended post guard read
 * the loaded workspaces and run through `probeWithRetries`, counting for
 * nothing.
 *
 * **Counts.** Every counted check also goes to the flush buffer
 * (`prober-flush.ts`), which writes each workspace's rollups on its own
 * schedule. A shard whose lease lapsed under this process keeps its counts
 * parked until the next claim shows whether anyone else held it in between;
 * a shard fenced by a later owner drops them.
 *
 * **Shutdown.** `stop()` gives the leases up first, so a successor can claim
 * at once, then stops the timers, lets in-flight checks settle (none of them
 * writes: the leases are gone) and flushes each workspace, best effort, with
 * parked counts already carried over to an epoch it held.
 */
import { logger } from '@/lib/server/logger'
import { isPooledTenancy } from '@/lib/server/workspaces/mode'
import type { ProbeResult } from '../monitor/probe-client'
import { runMonitorProbe, type MonitorProbe } from '../monitor/probe-monitor'
import type { ProberBackend, WorkspaceAssignments } from './prober-backend'
import { LagMonitor, systemClock, withTimeout, type LagGuard, type ProberClock } from './prober-lag'
import { LEASE_RENEW_MS, LEASE_SAFETY_MS, LEASE_TTL_MS, type LeaseGrant } from './prober-lease'
import { BreakerControl, type Recheck } from './prober-breaker-control'
import {
  breakerHostFor,
  MAX_WORKSPACE_CHECKS_IN_FLIGHT,
  newMonitorEntry,
  newWorkspaceState,
  type MonitorEntry,
  type ProberRuntimeOptions,
  type WorkspaceState,
  warnWhenBreakerReadSlow,
} from './prober-runtime-state'
import { nextRunAt } from './prober-schedule'
import { ShardLeases } from './prober-shards'
import { checkRecord, flipVerdict, runCheck, type Probed } from './prober-check'
import { FlushScheduler } from './prober-flush'
import { applyCheck, commitVerdict } from './prober-thresholds'

const log = logger.child({ component: 'status-prober' })

/**
 * How often the leased workspaces' monitors are re-read, so edits are picked
 * up. A pooled prober re-reads far less often and reloads one workspace when
 * the monitoring index says it changed (`index.ts`).
 */
export const RELOAD_MS = 15_000
const STOP_STEP_TIMEOUT_MS = 5_000
/** How long a read of the stored breaker may stay pending before it is logged. */
const BREAKER_READ_TIMEOUT_MS = 8_000

export class ProberRuntime {
  private readonly backend: ProberBackend
  private readonly clock: ProberClock
  private readonly probe: (probe: MonitorProbe) => Promise<ProbeResult>
  private readonly lag: LagGuard
  private readonly renewMs: number
  private readonly breakerReadTimeoutMs: number
  private readonly reloadMs: number
  private readonly pooled: boolean

  private readonly shards: ShardLeases
  /** The loaded workspaces; read by the fresh checks (`prober-verify.ts`). */
  readonly workspaces = new Map<string, WorkspaceState>()
  private readonly inFlight = new Set<Promise<void>>()
  private leaseTimer: ReturnType<typeof setInterval> | null = null
  private reloadTimer: ReturnType<typeof setInterval> | null = null
  private leaseTick: Promise<void> | null = null
  private breakerRead: Promise<void> | null = null
  /** Cancels the slow-read warning of the latest breaker read. */
  private slowWarn: () => void = () => {}
  private syncChain: Promise<void> = Promise.resolve()
  private started = false
  private stopping = false
  private stopped: Promise<void> | null = null

  /** The circuit breaker; read for status and tests. */
  readonly breaker: BreakerControl<MonitorEntry>
  private readonly flusher: FlushScheduler

  constructor(options: ProberRuntimeOptions) {
    this.backend = options.backend
    this.pooled = options.pooled ?? isPooledTenancy()
    this.clock = options.clock ?? systemClock
    this.probe = options.probe ?? ((probe) => runMonitorProbe(probe))
    this.lag = options.lag ?? new LagMonitor(this.clock)
    this.renewMs = options.renewMs ?? LEASE_RENEW_MS
    this.breakerReadTimeoutMs = options.breakerReadTimeoutMs ?? BREAKER_READ_TIMEOUT_MS
    this.reloadMs = options.reloadMs ?? RELOAD_MS
    this.shards = new ShardLeases({
      sourceId: this.backend.sourceId,
      lease: this.backend.lease,
      clock: this.clock,
      ttlMs: options.ttlMs ?? LEASE_TTL_MS,
      safetyMs: options.safetyMs ?? LEASE_SAFETY_MS,
      stopping: () => this.stopping,
      onLost: (shard) => this.dropShard(shard, 'lease lost', { parkCounts: true }),
      renewMs: this.renewMs,
      afterClaim: (claimed, held) => this.flusher.claimed(claimed, held),
      // Not awaited: loading many workspaces must never hold up the next renew.
      onClaimed: () => void this.sync(),
      // Every pass reads the stored breaker, so renews that all overrun never starve it.
      onOverran: () => void this.refreshBreaker(),
    })
    this.flusher = new FlushScheduler({
      write: (key, batch, retry) => this.backend.flush(key, batch, retry),
      clock: this.clock,
      epochOf: (key) => {
        const ws = this.workspaces.get(key)
        return ws && this.isLive(ws.shard) ? ws.epoch : null
      },
      intervalMs: options.flushIntervalMs,
    })
    this.breaker = new BreakerControl<MonitorEntry>({
      sourceId: this.backend.sourceId,
      clock: this.clock,
      store: this.backend.breaker,
      probe: this.probe,
      lag: this.lag,
      canaries: null,
      ...options.breaker,
      pooled: this.pooled,
      active: () => this.anyLive(),
      hosts: () => this.loadedHosts(),
      recheck: (entry) => this.recheck(entry),
      track: (run) => this.track(run),
    })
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
    this.breaker.start()
    log.info({ sourceId: this.backend.sourceId }, 'prober started')
  }

  /** Re-read one workspace's monitors now, for example after an edit. */
  reloadWorkspace(workspaceKey: string): Promise<void> {
    return this.sync(workspaceKey)
  }

  /** Whether the shard is held and inside its safe window. */
  isLive(shard: number): boolean {
    return !this.stopping && this.shards.isLive(shard)
  }

  /** What the runtime holds and checks, for status and tests. */
  snapshot(): { shards: LeaseGrant[]; workspaces: Record<string, string[]> } {
    const workspaces: Record<string, string[]> = {}
    for (const ws of this.workspaces.values()) workspaces[ws.key] = [...ws.monitors.keys()].sort()
    return { shards: this.shards.grants(), workspaces }
  }

  stop(): Promise<void> {
    this.stopped ??= this.shutdown()
    return this.stopped
  }

  private async shutdown(): Promise<void> {
    this.stopping = true
    // 1. Give the leases up first: a successor can claim at once, and nothing
    //    here writes a verdict from now on (`isLive` is false).
    const held = await this.shards.releaseAll(STOP_STEP_TIMEOUT_MS)
    // A claim still in flight hands its shards straight back when it lands.
    if (this.leaseTick) {
      await withTimeout(this.leaseTick, STOP_STEP_TIMEOUT_MS).catch(() => {})
    }
    // 2. Stop scheduling.
    if (this.leaseTimer) clearInterval(this.leaseTimer)
    if (this.reloadTimer) clearInterval(this.reloadTimer)
    this.breaker.stop()
    // A read still pending is no longer ours to wait on: no warning about it.
    this.slowWarn()
    const flushes = [...this.workspaces.values()].map((ws) => ({ key: ws.key, epoch: ws.epoch }))
    for (const ws of this.workspaces.values()) this.retireAll(ws)
    this.workspaces.clear()
    this.lag.stop()
    // 3. Let in-flight checks settle.
    await withTimeout(Promise.allSettled([...this.inFlight]), STOP_STEP_TIMEOUT_MS).catch(() =>
      log.warn('prober stopped with checks still in flight')
    )
    // 4. The final flush, best effort.
    await withTimeout(this.flusher.flushAll(flushes, held), STOP_STEP_TIMEOUT_MS).catch((err) =>
      log.warn({ err }, 'final prober flush did not finish')
    )
    log.info({ sourceId: this.backend.sourceId }, 'prober stopped')
  }

  // ---- Lease -------------------------------------------------------------

  /**
   * A renew-or-claim pass (followed at once by another when it overran the
   * renew interval), then a read of the stored breaker; every pass but the
   * last starts its read through `onOverran`. Neither runs twice at once, and
   * the next renew never waits for the read: a slow read must not hold the
   * lease up until it lapses.
   */
  tickLease(): Promise<void> {
    this.leaseTick ??= this.shards.renewOrClaim().finally(() => {
      this.leaseTick = null
    })
    return this.leaseTick.then(() => this.refreshBreaker())
  }

  /**
   * Every read of the stored breaker goes through here, so no two overlap. A
   * read that is still pending after the timeout is logged, but its slot is
   * kept until it settles: a stalled database must not collect one more
   * query per tick, each holding a pool connection.
   */
  private refreshBreaker(): Promise<void> {
    if (this.breakerRead) return this.breakerRead
    this.slowWarn = warnWhenBreakerReadSlow(log, this.backend.sourceId, this.breakerReadTimeoutMs)
    const read: Promise<void> = this.breaker.refresh().finally(() => {
      this.slowWarn()
      this.breakerRead = null
    })
    this.breakerRead = read
    return read
  }

  /**
   * Stop probing a shard's workspaces. Its lease is not ours any more, so it
   * is not released. With `parkCounts` (the lease lapsed; nobody fenced us)
   * their counts wait for the next claim; otherwise they are dropped.
   */
  private dropShard(shard: number, reason: string, { parkCounts = false } = {}): void {
    if (!this.shards.delete(shard)) return
    for (const ws of [...this.workspaces.values()]) {
      if (ws.shard !== shard) continue
      this.retireAll(ws)
      this.workspaces.delete(ws.key)
      this.flusher.letGo(ws.key, parkCounts ? { shard, epoch: ws.epoch } : null)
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
    if (this.stopping || this.shards.size === 0) return
    const results = await this.backend.assignments({
      shardCount: this.shards.shardCount,
      grants: this.shards.grants(),
      workspaceKey,
    })
    if (this.stopping) return
    const seen = new Set<string>()
    for (const result of results) {
      // The shard changed hands while loading: this result is stale.
      if (this.shards.epochOf(result.shard) !== result.epoch) continue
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
      void this.flusher.release(key, ws.epoch)
    }
    const idle =
      workspaceKey === undefined &&
      results.every((r) => r.status === 'ok' && r.monitors.length === 0)
    if (idle) await this.shards.releaseIdle()
  }

  private apply(result: WorkspaceAssignments): void {
    let ws = this.workspaces.get(result.workspaceKey)
    if (ws && ws.epoch !== result.epoch) {
      // A new claim: verdicts start over, so the first one is re-asserted.
      this.retireAll(ws)
      ws = undefined
    }
    if (!ws) {
      ws = newWorkspaceState(result)
      this.workspaces.set(ws.key, ws)
      this.flusher.track(ws.key, ws.epoch)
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
      this.breaker.hostsChanged()
      const host = breakerHostFor(assignment.probe, this.pooled)
      const entry = newMonitorEntry(ws.key, assignment, host, this.backend.sourceId)
      ws.monitors.set(id, entry)
      this.schedule(entry)
    }
  }

  private retire(entry: MonitorEntry): void {
    entry.retired = true
    this.breaker.release(entry)
    this.breaker.hostsChanged()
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
    if (this.pooled && ws.running >= MAX_WORKSPACE_CHECKS_IN_FLIGHT) return
    entry.running = true
    ws.running++
    this.track(
      this.check(entry, ws)
        .catch((err) =>
          log.error({ err, componentId: entry.assignment.componentId }, 'monitor check failed')
        )
        .finally(() => {
          entry.running = false
          ws.running--
        })
    )
  }

  /**
   * Buffer a check for the flush. A failure while the breaker is open may be
   * our own network's, so it is not counted.
   */
  private recordCheck(workspaceKey: string, entry: MonitorEntry, probed: Probed): void {
    if (probed.result.outcome === 'down' && this.breaker.isOpen()) return
    this.flusher.record(workspaceKey, checkRecord(entry.assignment.componentId, probed))
  }

  /** Keep `run` until it settles, so shutdown can wait for it. */
  track(run: Promise<void>): void {
    const tracked = run.finally(() => this.inFlight.delete(tracked))
    this.inFlight.add(tracked)
  }

  private async check(entry: MonitorEntry, ws: WorkspaceState): Promise<void> {
    const probed = await this.probeWithRetries(entry)
    if (!probed) return
    this.breaker.noteCheck({ host: entry.host, workspace: ws.key, result: probed.result })
    this.recordCheck(ws.key, entry, probed)
    await this.count(entry, ws, probed)
  }

  /** One check with its retries; counts for nothing until `count`. */
  probeWithRetries(entry: MonitorEntry): Promise<Probed | null> {
    return runCheck({
      componentId: entry.assignment.componentId,
      attempt: () => this.probe(entry.assignment.probe),
      wanted: () => !entry.retired && !this.stopping,
      clock: this.clock,
      lag: this.lag,
    })
  }

  /** Count one check against the thresholds and confirm a flip. */
  private async count(entry: MonitorEntry, ws: WorkspaceState, probed: Probed): Promise<void> {
    const passed = probed.result.outcome === 'up'
    if (passed) this.breaker.release(entry)
    const counted = applyCheck(entry.threshold, passed, probed.startedAt)
    entry.threshold = counted.state
    if (counted.flip) await this.confirm(entry, ws, counted.flip, probed)
  }

  private async confirm(
    entry: MonitorEntry,
    ws: WorkspaceState,
    verdict: 'up' | 'down',
    { result, startedMono, startedAt }: Probed
  ): Promise<void> {
    // Both re-checked at the last moment: a check with retries can outlast
    // the safe window, and a stall makes the failure our own.
    if (this.lag.stalledSince(startedMono)) return
    if (entry.retired || !this.isLive(ws.shard)) return
    if (verdict === 'down' && !this.breaker.isOpen()) this.breaker.evaluate()
    if (verdict === 'down' && this.breaker.isOpen()) {
      this.breaker.hold(entry, entry.assignment.componentId)
      return
    }
    const epoch = ws.epoch
    const outcome = await this.backend.recordSourceVerdict(
      ws.key,
      flipVerdict({
        componentId: entry.assignment.componentId,
        sourceId: this.backend.sourceId,
        verdict,
        epoch,
        configRevision: entry.assignment.configRevision,
        observedAt: this.clock.now(),
        firstFailedAt: entry.threshold.firstFailedAt ?? startedAt,
        result,
      })
    )
    if (outcome.written) {
      this.breaker.release(entry)
      if (!entry.retired) entry.threshold = commitVerdict(entry.threshold, verdict)
      return
    }
    if (outcome.reason === 'breaker_open') {
      // Opened elsewhere since our last read: hold it like our own.
      this.breaker.hold(entry, entry.assignment.componentId)
      void this.refreshBreaker()
      return
    }
    // Everything below acts only on what is still current: a reload or a new
    // claim may have replaced the entry or the shard while the write ran.
    if (outcome.reason === 'stale_epoch') {
      if (this.shards.epochOf(ws.shard) === epoch) {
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

  // ---- Circuit breaker ---------------------------------------------------

  private anyLive(): boolean {
    return !this.stopping && this.shards.anyLive()
  }

  private *loadedHosts(): Iterable<string> {
    for (const ws of this.workspaces.values()) {
      for (const entry of ws.monitors.values()) if (entry.host) yield entry.host
    }
  }

  /**
   * One fresh check of a monitor the breaker held, for when it closes
   * (`BreakerControl`). The monitor counts as running until it is counted.
   */
  private async recheck(entry: MonitorEntry): Promise<Recheck | null> {
    if (entry.retired || entry.running) return null
    entry.running = true
    const probed = await this.probeWithRetries(entry)
    const ws = this.workspaces.get(entry.workspaceKey)
    if (!probed || !ws) {
      entry.running = false
      return null
    }
    return {
      host: entry.host,
      workspace: ws.key,
      result: probed.result,
      count: async () => {
        try {
          if (entry.retired || !this.isLive(ws.shard)) return
          this.recordCheck(ws.key, entry, probed)
          await this.count(entry, ws, probed)
        } finally {
          entry.running = false
        }
      },
    }
  }
}
