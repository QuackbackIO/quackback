/**
 * Concurrency caps for outbound probes, so this process is never a load source
 * against one target: at most `perProcess` probes in flight, and at most
 * `perHost` / `perAddress` at one target host name or resolved address.
 * System host name lookups are capped too (`lookups`): each holds a thread of
 * the runtime's small shared pool until it returns, and cannot be cancelled.
 *
 * A slot is handed straight to the oldest waiter on release. A wait ends when
 * the caller's signal aborts, which is how the probe deadline bounds it.
 */
import { DEFAULT_MAX_LOOKUPS, monitorConcurrency, type MonitorConcurrency } from './probe-config'

export type ProbeSlotKind = 'process' | 'host' | 'address' | 'lookup'

interface Waiter {
  grant: () => void
}

export class ProbeLimiter {
  private readonly counts = new Map<string, number>()
  private readonly queues = new Map<string, Waiter[]>()

  constructor(private readonly caps: MonitorConcurrency) {}

  private capFor(kind: ProbeSlotKind): number {
    if (kind === 'process') return this.caps.perProcess
    if (kind === 'lookup') return this.caps.lookups ?? DEFAULT_MAX_LOOKUPS
    return kind === 'host' ? this.caps.perHost : this.caps.perAddress
  }

  inFlight(kind: ProbeSlotKind, value: string): number {
    return this.counts.get(`${kind}:${value}`) ?? 0
  }

  /** Take a slot, waiting while the cap is reached. Resolves to its release. */
  acquire(kind: ProbeSlotKind, value: string, signal: AbortSignal): Promise<() => void> {
    const key = `${kind}:${value}`
    if (signal.aborted) return Promise.reject(signal.reason)

    const makeRelease = () => {
      let released = false
      return () => {
        if (released) return
        released = true
        this.release(key)
      }
    }

    const count = this.counts.get(key) ?? 0
    if (count < this.capFor(kind)) {
      this.counts.set(key, count + 1)
      return Promise.resolve(makeRelease())
    }

    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        grant: () => {
          signal.removeEventListener('abort', onAbort)
          resolve(makeRelease())
        },
      }
      const onAbort = () => {
        const queue = this.queues.get(key)
        const index = queue?.indexOf(waiter) ?? -1
        if (queue && index !== -1) queue.splice(index, 1)
        if (queue?.length === 0) this.queues.delete(key)
        reject(signal.reason)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      const queue = this.queues.get(key) ?? []
      queue.push(waiter)
      this.queues.set(key, queue)
    })
  }

  private release(key: string): void {
    const queue = this.queues.get(key)
    const next = queue?.shift()
    if (queue?.length === 0) this.queues.delete(key)
    // Hand the slot to the next waiter: the count stays the same.
    if (next) {
      next.grant()
      return
    }
    const count = (this.counts.get(key) ?? 1) - 1
    if (count <= 0) this.counts.delete(key)
    else this.counts.set(key, count)
  }
}

let shared: ProbeLimiter | null = null

/** The process-wide limiter, sized from the environment on first use. */
export function getProbeLimiter(): ProbeLimiter {
  shared ??= new ProbeLimiter(monitorConcurrency())
  return shared
}
