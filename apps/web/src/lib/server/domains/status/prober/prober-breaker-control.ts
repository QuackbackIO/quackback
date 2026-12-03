/**
 * One probe source's circuit breaker as the runtime drives it: the legs from
 * `prober-breaker.ts`, the canary timer, the stored `breaker_open_until`,
 * and the monitors whose Down it holds.
 *
 * - **Open** when a leg trips: held in memory for `holdMs` from the last
 *   moment the condition held, and written to the source row (at most once
 *   per `renewMs`), so every process and the sweeps see it.
 * - **Stored**: read back on every lease tick (`refresh`), so a breaker
 *   another process opened holds this one too.
 * - **Close** once neither leg holds and both the memory and the stored hold
 *   have run out. Each held monitor gets one fresh check (`recheck`). All of
 *   them run first and feed the hosts leg as new failures, then the breaker
 *   is evaluated, and only then is each counted, so a network that is still
 *   broken opens the breaker again before anything is written.
 *
 * Opening logs at error level, once per opening. Customers see nothing: an
 * open breaker only holds Down confirmations.
 */
import { logger } from '@/lib/server/logger'
import type { ProbeResult } from '../monitor/probe-client'
import type { MonitorProbe } from '../monitor/probe-monitor'
import type { LagGuard, ProberClock } from './prober-lag'
import {
  BREAKER_HOLD_MS,
  BREAKER_RENEW_MS,
  BREAKER_WINDOW_MS,
  HostFailureTracker,
  canaryMajorityFailed,
  breakerReading,
  canaryRequest,
  hostsLegTripped,
  type CanaryConfig,
} from './prober-breaker'
import { probeWithRetries } from './prober-thresholds'

const log = logger.child({ component: 'status-prober' })

/**
 * A failed check re-evaluates the breaker at most this often: each
 * evaluation walks every host. A Down is never confirmed on a stale reading
 * (`evaluate` runs before each one).
 */
const EVALUATE_GAP_MS = 1_000

export interface BreakerStore {
  /** Open the source's breaker for at least `holdMs`; the stored time. */
  open(holdMs: number): Promise<Date | null>
  /** Until when the source's breaker is open, as stored; null when closed. */
  openUntil(): Promise<Date | null>
}

/** One check as the hosts leg sees it: the target's host, its workspace and its result. */
export interface BreakerCheck {
  host: string | null
  workspace: string
  result: Pick<ProbeResult, 'outcome' | 'cause'>
}

/** A held monitor's fresh check: what the hosts leg needs, and how to count it afterwards. */
export interface Recheck extends BreakerCheck {
  count: () => Promise<void>
}

export interface BreakerControlOptions<T> {
  sourceId: string
  clock: ProberClock
  store: BreakerStore
  probe: (probe: MonitorProbe) => Promise<ProbeResult>
  lag: LagGuard
  canaries: CanaryConfig | null
  /** Pooled mode: the hosts leg's pooled rules (`prober-breaker.ts`). */
  pooled?: boolean
  /** Whether the runtime holds a live shard and is not stopping. */
  active: () => boolean
  /** The hosts of the monitors loaded now. */
  hosts: () => Iterable<string>
  /** One fresh check of a held monitor; null when it cannot run now. */
  recheck: (item: T) => Promise<Recheck | null>
  /** Keep a background run, so shutdown waits for it. */
  track: (run: Promise<void>) => void
  holdMs?: number
  renewMs?: number
}

export class BreakerControl<T> {
  private readonly tracker: HostFailureTracker
  private readonly heldItems = new Set<T>()
  private hostsStale = true
  private trippedAt: number | null = null
  /** Wall ms until which this process holds the breaker open. */
  private localUntil = 0
  /** Wall ms of the stored `breaker_open_until`, as last read or written. */
  private storedUntil = 0
  private lastWrite: number | null = null
  private lastEvaluated: number | null = null
  private latched = false
  private canaryFailing = false
  private canaryTimer: ReturnType<typeof setInterval> | null = null
  private canaryRunning = false
  private readonly holdMs: number
  private readonly renewMs: number

  constructor(private readonly o: BreakerControlOptions<T>) {
    this.holdMs = o.holdMs ?? BREAKER_HOLD_MS
    this.renewMs = o.renewMs ?? BREAKER_RENEW_MS
    this.tracker = new HostFailureTracker({ pooled: o.pooled })
  }

  start(): void {
    if (this.o.pooled && !this.o.canaries) {
      log.warn(
        { sourceId: this.o.sourceId },
        'pooled monitor checks run without canaries: set QUACKBACK_MONITOR_CANARY_URLS, so the ' +
          'circuit breaker notices our own network failing without waiting on many workspaces'
      )
    }
    if (!this.o.canaries || this.canaryTimer) return
    this.canaryTimer = setInterval(() => void this.runCanaries(), this.o.canaries.intervalMs)
    this.canaryTimer.unref?.()
  }

  stop(): void {
    if (this.canaryTimer) clearInterval(this.canaryTimer)
    this.canaryTimer = null
    this.heldItems.clear()
  }

  /** Whether the breaker is open, by this process or as stored. */
  isOpen(): boolean {
    const now = this.o.clock.now()
    return now < this.localUntil || now < this.storedUntil
  }

  held(): T[] {
    return [...this.heldItems]
  }

  hold(item: T, componentId: string): void {
    if (this.heldItems.has(item)) return
    this.heldItems.add(item)
    log.warn(
      { sourceId: this.o.sourceId, componentId },
      'Down not confirmed: the circuit breaker is open'
    )
  }

  release(item: T): void {
    this.heldItems.delete(item)
  }

  /** The loaded monitors changed; their hosts are read again on the next evaluation. */
  hostsChanged(): void {
    this.hostsStale = true
  }

  /**
   * One counted check, read by `breakerReading`; a check that says nothing
   * about our network is left out. A failure re-evaluates the breaker (at
   * most once per `EVALUATE_GAP_MS`); a pass cannot open it, and closing
   * waits for the lease tick. `fresh` starts the host's failing run over
   * (`HostFailureTracker`).
   */
  noteCheck(check: BreakerCheck, fresh = false): void {
    const reading = breakerReading(check.result)
    if (!reading) return
    const failed = reading !== 'pass'
    if (check.host) {
      this.tracker.record(check.host, failed, this.o.clock.now(), {
        fresh,
        workspace: check.workspace,
        dns: reading === 'fail_dns',
      })
    }
    if (!failed || fresh) return
    const since = this.lastEvaluated === null ? null : this.o.clock.monotonic() - this.lastEvaluated
    if (since === null || since >= EVALUATE_GAP_MS) this.evaluate()
  }

  /**
   * Open (or keep open) the breaker while either leg holds; close it once
   * neither does and the hold has run out, here and as stored.
   */
  evaluate(): void {
    if (!this.o.active()) return
    this.lastEvaluated = this.o.clock.monotonic()
    if (this.hostsStale) {
      this.tracker.retain(new Set(this.o.hosts()))
      this.hostsStale = false
    }
    const now = this.o.clock.now()
    const counts = this.tracker.count((this.trippedAt ?? now) - BREAKER_WINDOW_MS)
    if (hostsLegTripped(counts) || this.canaryFailing) {
      this.trippedAt ??= now
      this.localUntil = now + this.holdMs
      if (!this.latched) {
        this.latched = true
        log.error(
          {
            sourceId: this.o.sourceId,
            hostsFailing: counts.failing,
            hostsChecked: counts.checked,
            canariesFailing: this.canaryFailing,
          },
          'monitor circuit breaker opened: many targets fail at once, so our own network is ' +
            'suspected; no new Down is confirmed from this location until it closes'
        )
      }
      this.persist()
      return
    }
    if (this.latched && !this.isOpen()) this.close()
  }

  /** Read the stored breaker, so one opened by another process holds this one. */
  async refresh(): Promise<void> {
    if (!this.o.active()) return
    let until: Date | null
    try {
      until = await this.o.store.openUntil()
    } catch (err) {
      log.warn({ err }, 'could not read the monitor circuit breaker')
      return
    }
    this.storedUntil = until?.getTime() ?? 0
    if (this.isOpen() && !this.latched) {
      this.latched = true
      log.error(
        { sourceId: this.o.sourceId, until },
        'monitor circuit breaker is open for this location; no new Down is confirmed until it closes'
      )
    }
    this.evaluate()
  }

  private persist(): void {
    const at = this.o.clock.monotonic()
    if (this.lastWrite !== null && at - this.lastWrite < this.renewMs) return
    this.lastWrite = at
    this.o.store
      .open(this.holdMs)
      .then((until) => {
        if (until) this.storedUntil = Math.max(this.storedUntil, until.getTime())
      })
      .catch((err) => {
        // Held in memory all the same; the next evaluation writes again.
        this.lastWrite = null
        log.warn({ err }, 'could not store the open monitor circuit breaker')
      })
  }

  private close(): void {
    this.latched = false
    this.trippedAt = null
    this.lastWrite = null
    const held = this.held()
    this.heldItems.clear()
    log.info(
      { sourceId: this.o.sourceId, held: held.length },
      'monitor circuit breaker closed; re-checking the monitors it held'
    )
    if (held.length > 0) this.o.track(this.recheckAll(held))
  }

  private async recheckAll(held: T[]): Promise<void> {
    try {
      const checks = await Promise.all(held.map((item) => this.o.recheck(item)))
      for (const check of checks) if (check) this.noteCheck(check, true)
      this.evaluate()
      await Promise.all(checks.map((check) => check?.count()))
    } catch (err) {
      log.error({ err }, 'could not re-check the held monitors')
    }
  }

  /** One canary round, with retries like a check. A round that overlapped a stall counts for nothing. */
  private async runCanaries(): Promise<void> {
    const canaries = this.o.canaries
    if (!canaries || this.canaryRunning || !this.o.active()) return
    this.canaryRunning = true
    try {
      const startedMono = this.o.clock.monotonic()
      const results = await Promise.all(
        canaries.urls.map((url) =>
          probeWithRetries(() => this.o.probe({ type: 'http', request: canaryRequest(url) }))
        )
      )
      if (!this.o.active() || this.o.lag.stalledSince(startedMono)) return
      const failed = results.map((r) =>
        !r || r.outcome === 'not_checked' ? null : r.outcome === 'down'
      )
      this.canaryFailing = canaryMajorityFailed(failed, canaries.urls.length)
      this.evaluate()
    } catch (err) {
      log.error({ err }, 'canary check failed')
    } finally {
      this.canaryRunning = false
    }
  }
}
