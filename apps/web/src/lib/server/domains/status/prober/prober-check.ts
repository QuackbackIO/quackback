/**
 * One monitor check as the runtime runs it, and the verdict a flip writes.
 *
 * - `runCheck`: the probe with its retries (`probeWithRetries`). It counts
 *   for nothing when the client could not run it (`not_checked`), when the
 *   caller stopped wanting it, or when it overlapped an event loop stall: a
 *   stalled loop makes a healthy target look slow or timed out.
 * - `flipVerdict`: what `recordSourceVerdict` is sent for a flip.
 */
import type { StatusComponentId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import type { ProbeResult } from '../monitor/probe-client'
import type { ProberVerdict } from './prober-backend'
import type { LagGuard, ProberClock } from './prober-lag'
import { probeWithRetries } from './prober-thresholds'

const log = logger.child({ component: 'status-prober' })

/** A check that counts: its result and when it started. */
export interface Probed {
  result: ProbeResult
  startedMono: number
  startedAt: number
}

export async function runCheck(input: {
  componentId: StatusComponentId
  attempt: () => Promise<ProbeResult>
  wanted: () => boolean
  clock: ProberClock
  lag: LagGuard
}): Promise<Probed | null> {
  const startedMono = input.clock.monotonic()
  const startedAt = input.clock.now()
  const result = await probeWithRetries(input.attempt, input.wanted)
  if (!result || result.outcome === 'not_checked' || !input.wanted()) return null
  if (input.lag.stalledSince(startedMono)) {
    log.warn(
      { componentId: input.componentId },
      'check discarded: the event loop stalled while it ran'
    )
    return null
  }
  return { result, startedMono, startedAt }
}

export function flipVerdict(input: {
  componentId: StatusComponentId
  sourceId: string
  verdict: 'up' | 'down'
  epoch: number
  configRevision: number
  observedAt: number
  /** When the failing run's first check started (epoch ms). */
  firstFailedAt: number
  result: ProbeResult
}): ProberVerdict {
  const { verdict, result } = input
  const down = verdict === 'down'
  const cause = result.cause && result.detail ? `${result.cause}: ${result.detail}` : result.cause
  return {
    componentId: input.componentId,
    sourceId: input.sourceId,
    verdict,
    epoch: input.epoch,
    configRevision: input.configRevision,
    observedAt: new Date(input.observedAt),
    firstFailedAt: down ? new Date(input.firstFailedAt) : null,
    rootCause: down ? cause : null,
    sample: down ? result.sample : null,
    leaseLive: true,
  }
}
