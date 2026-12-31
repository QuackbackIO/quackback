/**
 * Event loop lag, as the prober sees it.
 *
 * A stalled loop makes a healthy target look slow or timed out: the socket's
 * events wait behind the stall and the probe's deadline fires first. So a
 * check that overlapped a stall over `LAG_LIMIT_MS` is discarded, and no
 * confirmation is written while the loop is stalled. A busy process then
 * never publishes Degraded or Down; the dedicated `prober` role removes the
 * usual cause.
 *
 * Measured with a timer: when it fires later than it was due, the loop was
 * blocked for the difference. While it is overdue, the loop is stalled now.
 */

export const LAG_LIMIT_MS = 500
const SAMPLE_MS = 200
/** How long a stall is remembered: longer than any check with its retries. */
const STALL_MEMORY_MS = 5 * 60_000

export interface MonotonicClock {
  /** Milliseconds on a clock that never goes backwards. */
  monotonic(): number
}

export interface ProberClock extends MonotonicClock {
  /** Wall clock, epoch ms: check slots and the times written with a verdict. */
  now(): number
}

export const systemClock: ProberClock = {
  now: () => Date.now(),
  monotonic: () => performance.now(),
}

/** What the runtime needs from a lag monitor. */
export interface LagGuard {
  start(): void
  stop(): void
  stalledSince(monotonicMs: number): boolean
}

export class LagMonitor {
  private timer: ReturnType<typeof setTimeout> | null = null
  private dueAt = 0
  /** Monotonic times at which a stall over the limit ended. */
  private stalls: number[] = []

  constructor(
    private readonly clock: MonotonicClock,
    private readonly sampleMs = SAMPLE_MS
  ) {}

  start(): void {
    if (this.timer) return
    this.arm()
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.stalls = []
  }

  /** Whether the loop stalled over the limit at any point since `since` (monotonic ms), or is stalled now. */
  stalledSince(since: number): boolean {
    if (!this.timer) return false
    const now = this.clock.monotonic()
    if (now - this.dueAt > LAG_LIMIT_MS) return true
    return this.stalls.some((end) => end >= since)
  }

  private arm(): void {
    this.dueAt = this.clock.monotonic() + this.sampleMs
    this.timer = setTimeout(() => this.sample(), this.sampleMs)
    this.timer.unref?.()
  }

  private sample(): void {
    const now = this.clock.monotonic()
    if (now - this.dueAt > LAG_LIMIT_MS) this.stalls.push(now)
    this.stalls = this.stalls.filter((end) => now - end <= STALL_MEMORY_MS)
    this.arm()
  }
}

/** `promise`, or a rejection once `ms` pass. */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms)
    timer.unref?.()
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err: unknown) => {
        clearTimeout(timer)
        reject(err)
      }
    )
  })
}
