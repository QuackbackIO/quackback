/**
 * When the prober writes its buffered check counts (`prober-rollups.ts`).
 *
 * - **Each workspace flushes every `intervalMs`** (15 minutes by default,
 *   `QUACKBACK_MONITOR_FLUSH_MINUTES`, 10 to 60), at its own point in the
 *   interval: the job scheduler's offset for the workspace
 *   (`scheduleOffsetMs`), so a fleet's flushes spread out like its sweeps
 *   and a single-workspace install flushes on the quarter hour.
 * - **At most `FLUSH_CONCURRENCY` workspaces at a time** per process; the
 *   rest wait their turn.
 * - **On demand**: before a workspace is let go (`flushNow`) and at shutdown
 *   (`flushAll`), best effort.
 *
 * A flush seals what is buffered into a batch with a fixed `through`. A batch
 * that fails to write is kept and sent again, unchanged, before the next one,
 * so a retry never counts twice (the write skips a batch `flushed_through`
 * already covers). A batch refused for a stale epoch is dropped: the
 * workspace has a new owner. A process that dies loses what it buffered, at
 * most one interval of counts; verdicts never wait on a flush.
 *
 *
 * **A lease that lapsed under this process.** A renew that commits too late
 * (a database stalled on its disk, say) loses the lease, and the runtime
 * claims the shard again at once. What its workspaces buffered are real
 * checks that nobody else made, so they are parked (`letGo`) instead of
 * dropped, and the next claim decides (`claimed`):
 *
 * - Every claim, by any process, takes the source's next epochs
 *   (`prober-lease.ts`, `prober-registry.ts`). A claim whose first epoch
 *   follows the highest this process was ever granted proves that nobody
 *   else claimed any shard of the source in between, so nobody else checked
 *   these monitors: the parked counts are re-stamped with the shard's new
 *   epoch, and the workspace resumes with them when it is loaded at that
 *   epoch (`track`). Each check is written once.
 * - Any gap, or a claim without the shard, means another owner may have
 *   held it, checked the same monitors and written its own counts for them.
 *   The parked counts are dropped, so no check slot is counted twice.
 *
 * The fence is unchanged: a re-stamped batch carries the epoch this process
 * now holds, the one stamped into the workspace's claim row, and a later
 * owner's stamp still refuses it. Re-stamped counts whose workspace is not
 * loaded again within one interval are dropped; at shutdown they are written
 * with the epoch they carry, like any other workspace's final flush.
 */
import { logger } from '@/lib/server/logger'
import { scheduleOffsetMs } from '@/lib/server/jobs/runner'
import { SINGLE_WORKSPACE_KEY } from '@/lib/server/workspaces/after-commit'
import type { FlushResult } from '../status.monitor-rollups'
import { e2eMonitorClock } from '@/lib/server/e2e-harness/monitors'
import type { ProberClock } from './prober-lag'
import type { LeaseGrant } from './prober-lease'
import { FlushBuffer, type CheckRecord, type FlushBatch } from './prober-rollups'
import { nextRunAt } from './prober-schedule'

const log = logger.child({ component: 'status-prober' })

export const DEFAULT_FLUSH_MINUTES = 15
export const MIN_FLUSH_MINUTES = 10
export const MAX_FLUSH_MINUTES = 60
export const FLUSH_CONCURRENCY = 3
/** Unwritten batches kept per workspace while writes fail; the oldest go first. */
const MAX_PENDING = 4

/**
 * `QUACKBACK_MONITOR_FLUSH_MINUTES`, kept between 10 and 60. The e2e harness
 * alone may flush in seconds (`e2e-harness/monitors.ts`).
 */
export function flushIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  const e2eSeconds = e2eMonitorClock('flushSeconds', env)
  if (e2eSeconds !== null) return e2eSeconds * 1000
  const minutes = Number(env.QUACKBACK_MONITOR_FLUSH_MINUTES?.trim() || DEFAULT_FLUSH_MINUTES)
  const usable = Number.isFinite(minutes) ? Math.round(minutes) : DEFAULT_FLUSH_MINUTES
  return Math.min(MAX_FLUSH_MINUTES, Math.max(MIN_FLUSH_MINUTES, usable)) * 60_000
}

/**
 * The workspace's point inside each flush interval: its hourly schedule
 * offset, folded into the interval.
 */
export function flushOffsetMs(workspaceKey: string, intervalMs: number): number {
  const spreadKey = workspaceKey === SINGLE_WORKSPACE_KEY ? null : workspaceKey
  return scheduleOffsetMs(spreadKey, '0 * * * *') % intervalMs
}

interface PendingBatch {
  batch: FlushBatch
  /** Whether it has been sent before (and so may have been written). */
  sent: boolean
}

interface WorkspaceFlush {
  buffer: FlushBuffer
  pending: PendingBatch[]
  timer: ReturnType<typeof setTimeout> | null
  flushing: Promise<void> | null
  /** The last batch's `through`; the next one is always later. */
  lastThrough: number
}

/** A workspace of a lapsed shard, with the epoch its counts carry. */
interface Parked {
  state: WorkspaceFlush
  shard: number
  epoch: number
}

export interface FlushSchedulerOptions {
  write: (workspaceKey: string, batch: FlushBatch, retry: boolean) => Promise<FlushResult>
  clock: ProberClock
  /** The workspace's epoch while this prober may write to it, else null. */
  epochOf: (workspaceKey: string) => number | null
  intervalMs?: number
  concurrency?: number
}

export class FlushScheduler {
  private readonly states = new Map<string, WorkspaceFlush>()
  private readonly parked = new Map<string, Parked>()
  /** The highest epoch this process has been granted. */
  private highestEpoch = 0
  private readonly queue: string[] = []
  private running = 0
  private readonly intervalMs: number
  private readonly concurrency: number

  constructor(private readonly o: FlushSchedulerOptions) {
    this.intervalMs = o.intervalMs ?? flushIntervalMs()
    this.concurrency = o.concurrency ?? FLUSH_CONCURRENCY
  }

  /**
   * Start flushing a workspace, loaded at `epoch`, on its schedule.
   * Idempotent. A parked workspace resumes with what it buffered when its
   * counts were re-stamped with that epoch; otherwise they are dropped.
   */
  track(workspaceKey: string, epoch: number): void {
    if (this.states.has(workspaceKey)) return
    const parked = this.parked.get(workspaceKey)
    if (parked?.state.timer) clearTimeout(parked.state.timer)
    this.parked.delete(workspaceKey)
    const state: WorkspaceFlush =
      parked?.epoch === epoch
        ? parked.state
        : { buffer: new FlushBuffer(), pending: [], timer: null, flushing: null, lastThrough: 0 }
    this.states.set(workspaceKey, state)
    this.arm(workspaceKey, state)
  }

  /**
   * Stop flushing a workspace whose shard this process lost. With `lapsed`
   * (the lease ran out; nobody fenced this process) its counts are parked
   * for the next claim; otherwise they are dropped.
   */
  letGo(workspaceKey: string, lapsed: { shard: number; epoch: number } | null): void {
    const state = this.states.get(workspaceKey)
    if (!state || !lapsed) {
      this.forget(workspaceKey)
      return
    }
    if (state.timer) clearTimeout(state.timer)
    state.timer = null
    this.states.delete(workspaceKey)
    this.parked.set(workspaceKey, { state, ...lapsed })
  }

  /**
   * A claim came back with `claimed`; `held` is every shard held now. Parked
   * counts carry over only when this claim's first epoch follows the
   * highest this process was ever granted.
   */
  claimed(claimed: readonly LeaseGrant[], held: readonly LeaseGrant[]): void {
    const first = claimed.length > 0 ? Math.min(...claimed.map((g) => g.epoch)) : null
    const unbroken = first === this.highestEpoch + 1
    for (const g of claimed) this.highestEpoch = Math.max(this.highestEpoch, g.epoch)
    for (const [key, parked] of this.parked) {
      // Carried over at an earlier claim to the epoch held now: it waits for its load.
      if (held.some((g) => g.shard === parked.shard && g.epoch === parked.epoch)) continue
      const grant = unbroken ? claimed.find((g) => g.shard === parked.shard) : undefined
      if (!grant) {
        this.forget(key)
        continue
      }
      // Sealed with the new epoch when flushed; the unwritten batches are sent with it.
      for (const pending of parked.state.pending) {
        pending.batch = { ...pending.batch, epoch: grant.epoch }
      }
      parked.epoch = grant.epoch
      if (parked.state.timer) clearTimeout(parked.state.timer)
      parked.state.timer = setTimeout(() => {
        if (this.parked.get(key) === parked) this.parked.delete(key)
      }, this.intervalMs)
      parked.state.timer.unref?.()
    }
  }

  record(workspaceKey: string, check: CheckRecord): void {
    this.states.get(workspaceKey)?.buffer.record(check)
  }

  /** Drop a workspace and what it buffered, for one this prober may no longer write to. */
  forget(workspaceKey: string): void {
    const state = this.states.get(workspaceKey) ?? this.parked.get(workspaceKey)?.state
    if (state?.timer) clearTimeout(state.timer)
    this.states.delete(workspaceKey)
    this.parked.delete(workspaceKey)
  }

  /**
   * Let the workspace go, then flush what it buffered with `epoch`. It is
   * untracked at once, so a workspace tracked again meanwhile starts afresh.
   */
  async release(workspaceKey: string, epoch: number): Promise<void> {
    const state = this.states.get(workspaceKey)
    if (!state) return
    if (state.timer) clearTimeout(state.timer)
    state.timer = null
    this.states.delete(workspaceKey)
    await this.flushState(workspaceKey, state, epoch)
  }

  /**
   * Every workspace's final flush, with the epoch each held, then stop.
   * Parked counts already carried over to an epoch in `held` (the shards
   * held until shutdown) are written with it too; the rest are dropped.
   */
  async flushAll(
    epochs: ReadonlyArray<{ key: string; epoch: number }>,
    held: readonly LeaseGrant[] = []
  ): Promise<void> {
    for (const state of this.states.values()) if (state.timer) clearTimeout(state.timer)
    const carried: Promise<void>[] = []
    for (const [key, parked] of [...this.parked]) {
      if (parked.state.timer) clearTimeout(parked.state.timer)
      this.parked.delete(key)
      if (held.some((g) => g.shard === parked.shard && g.epoch === parked.epoch)) {
        carried.push(this.flushState(key, parked.state, parked.epoch))
      }
    }
    await Promise.all([...epochs.map(({ key, epoch }) => this.release(key, epoch)), ...carried])
    this.states.clear()
  }

  /** Seal what is buffered and write it, after any batch still unwritten. */
  flushNow(workspaceKey: string, epoch: number): Promise<void> {
    const state = this.states.get(workspaceKey)
    return state ? this.flushState(workspaceKey, state, epoch) : Promise.resolve()
  }

  private flushState(workspaceKey: string, state: WorkspaceFlush, epoch: number): Promise<void> {
    // One flush per workspace at a time: a second waits for the first.
    const next = (state.flushing ?? Promise.resolve()).then(() =>
      this.drain(workspaceKey, state, epoch)
    )
    state.flushing = next
    void next.finally(() => {
      if (state.flushing === next) state.flushing = null
    })
    return next
  }

  private async drain(workspaceKey: string, state: WorkspaceFlush, epoch: number): Promise<void> {
    // Never at or before the last batch, whatever the clock did.
    const through = Math.max(this.o.clock.now(), state.lastThrough + 1)
    const sealed = state.buffer.seal(epoch, new Date(through))
    if (sealed) {
      state.lastThrough = through
      state.pending.push({ batch: sealed, sent: false })
    }
    if (state.pending.length > MAX_PENDING) {
      const dropped = state.pending.splice(0, state.pending.length - MAX_PENDING)
      log.warn({ workspaceKey, dropped: dropped.length }, 'dropped unwritten monitor counts')
    }
    while (state.pending.length > 0) {
      const next = state.pending[0]
      let result: FlushResult
      const retry = next.sent
      const sentEpoch = next.batch.epoch
      try {
        next.sent = true
        result = await this.o.write(workspaceKey, next.batch, retry)
      } catch (err) {
        // Kept as sealed: the next flush sends the same batch again.
        log.warn({ err, workspaceKey }, 'monitor counts flush failed; retrying next time')
        return
      }
      if (result === 'stale_epoch') {
        if (next.batch.epoch !== sentEpoch) {
          // Re-stamped for this process's own re-claim while the write ran:
          // that write was refused, so the batch goes again with the new epoch.
          next.sent = retry
          return
        }
        state.pending = state.pending.filter((p) => p.batch.epoch > sentEpoch)
        log.info({ workspaceKey }, 'monitor counts not written: another prober owns the workspace')
        return
      }
      state.pending.shift()
    }
  }

  private arm(workspaceKey: string, state: WorkspaceFlush): void {
    const now = this.o.clock.now()
    const at = nextRunAt(now, this.intervalMs, flushOffsetMs(workspaceKey, this.intervalMs))
    state.timer = setTimeout(() => {
      state.timer = null
      if (this.states.get(workspaceKey) !== state) return
      this.arm(workspaceKey, state)
      this.enqueue(workspaceKey)
    }, at - now)
    state.timer.unref?.()
  }

  private enqueue(workspaceKey: string): void {
    if (!this.queue.includes(workspaceKey)) this.queue.push(workspaceKey)
    this.pump()
  }

  private pump(): void {
    while (this.running < this.concurrency && this.queue.length > 0) {
      const key = this.queue.shift()!
      const epoch = this.o.epochOf(key)
      if (epoch === null || !this.states.has(key)) continue
      this.running++
      void this.flushNow(key, epoch).finally(() => {
        this.running--
        this.pump()
      })
    }
  }
}
