/**
 * The prober runtime's options and the state it keeps per loaded workspace
 * and per monitor (`prober-runtime.ts`).
 */
import type { Logger } from 'pino'
import type { ProbeResult } from '../monitor/probe-client'
import { monitorProbeHost, type MonitorProbe } from '../monitor/probe-monitor'
import type { MonitorAssignment } from './prober-assignments'
import type { ProberBackend, WorkspaceAssignments } from './prober-backend'
import { breakerHostKey } from './prober-breaker'
import type { BreakerControlOptions } from './prober-breaker-control'
import type { LagGuard, ProberClock } from './prober-lag'
import { checkOffsetMs } from './prober-schedule'
import { initialThresholdState, type SourceThresholdState } from './prober-thresholds'

/**
 * Pooled mode: the most checks one workspace has running at once. A check due
 * while its workspace is at the cap is skipped, like one whose previous check
 * still runs, so a workspace of slow targets slows only its own checks.
 */
export const MAX_WORKSPACE_CHECKS_IN_FLIGHT = 20

export interface ProberRuntimeOptions {
  backend: ProberBackend
  clock?: ProberClock
  probe?: (probe: MonitorProbe) => Promise<ProbeResult>
  lag?: LagGuard
  renewMs?: number
  /** How long one read of the stored breaker may take before it is abandoned; for tests. */
  breakerReadTimeoutMs?: number
  ttlMs?: number
  safetyMs?: number
  reloadMs?: number
  /** Canaries (none by default) and timings for the circuit breaker. */
  breaker?: Pick<BreakerControlOptions<MonitorEntry>, 'canaries' | 'holdMs' | 'renewMs'>
  /** Whether many workspaces share this source. Default: the tenancy mode. */
  pooled?: boolean
  flushIntervalMs?: number
}

export interface MonitorEntry {
  workspaceKey: string
  assignment: MonitorAssignment
  /** The target's host as the breaker's hosts leg counts it. */
  host: string | null
  offsetMs: number
  timer: ReturnType<typeof setTimeout> | null
  running: boolean
  retired: boolean
  threshold: SourceThresholdState
}

export interface WorkspaceState {
  key: string
  shard: number
  epoch: number
  monitors: Map<string, MonitorEntry>
  /** Checks of this workspace running now (`MAX_WORKSPACE_CHECKS_IN_FLIGHT`). */
  running: number
}

/**
 * A target's host as the breaker's hosts leg counts it. Pooled: by
 * registrable name (`breakerHostKey`).
 */
export function breakerHostFor(probe: MonitorProbe, pooled: boolean): string | null {
  const host = monitorProbeHost(probe)
  return host && pooled ? breakerHostKey(host) : host
}

/** A workspace just loaded, with no monitors yet. */
export function newWorkspaceState(result: WorkspaceAssignments): WorkspaceState {
  return {
    key: result.workspaceKey,
    shard: result.shard,
    epoch: result.epoch,
    monitors: new Map(),
    running: 0,
  }
}

/** A monitor just loaded: not scheduled yet, with fresh thresholds. */
export function newMonitorEntry(
  workspaceKey: string,
  assignment: MonitorAssignment,
  host: string | null,
  sourceId: string
): MonitorEntry {
  return {
    workspaceKey,
    assignment,
    host,
    offsetMs: checkOffsetMs(sourceId, assignment.componentId, assignment.intervalMs),
    timer: null,
    running: false,
    retired: false,
    threshold: initialThresholdState(),
  }
}

/** Log once if the returned stop function is not called within `ms`. Never keeps the process alive. */
export function warnWhenBreakerReadSlow(
  log: Pick<Logger, 'warn'>,
  sourceId: string,
  ms: number
): () => void {
  const timer = setTimeout(
    () =>
      log.warn(
        { sourceId, timeoutMs: ms },
        'read of the stored breaker is still pending; no new read until it answers'
      ),
    ms
  )
  timer.unref?.()
  return () => clearTimeout(timer)
}
