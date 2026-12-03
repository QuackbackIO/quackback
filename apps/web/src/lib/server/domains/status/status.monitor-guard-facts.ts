/**
 * What the unattended post guard (status.monitor-guard.ts) reads from
 * outside the monitor's own rows, before the escalation sweep takes its
 * locks: whether each confirming source can be trusted now, ingest liveness
 * for the push sources (heartbeat pings, inbound alerts), and a probed monitor's fresh check, run by
 * the prober (`prober/prober-fresh-check.ts`). Each
 * fails closed: anything that can't be read holds the post back.
 */
import { logger } from '@/lib/server/logger'
import { isPooledTenancy } from '@/lib/server/workspaces/mode'
import { SINGLE_WORKSPACE_KEY } from '@/lib/server/workspaces/after-commit'
import { getCurrentWorkspace } from '@/lib/server/workspaces/workspace-context'
import type { FreshCheckOutcome } from './status.monitor-guard'
import type { ComponentRow } from './status.monitor-locks'
import { ingestLiveness, type IngestLivenessStore } from './status.ingest-liveness'
import {
  isBreakerClosed,
  isPushSourceId,
  monitorSourceRegistry,
  type MonitorSourceRegistry,
} from './status.monitor-sources'
import { PROBED_CHECK_TYPES } from './prober/prober-assignments'
import { askProber, type FreshCheckDeps } from './prober/prober-fresh-check'
import { verifyInProcess } from './prober'
import { createDatabaseLeaseStore } from './prober/prober-lease'
import { createRegistryLeaseStore } from './prober/prober-registry'

const log = logger.child({ component: 'status-escalation' })

/** Seams for what lives outside this database. */
export interface GuardFactDeps {
  registry?: MonitorSourceRegistry
  /** Probe sources holding a live lease now. */
  liveSourceIds?: () => Promise<Set<string>>
  /** Whether pings and alerts are being accepted (the push sources' availability). */
  ingestLiveness?: IngestLivenessStore
  /** One fresh check of a probed monitor. A push-checked one's reads its state row instead. */
  freshCheck?: (monitor: ComponentRow) => Promise<FreshCheckOutcome>
  /** How the prober is asked for the fresh check: timings and the in-process seam. */
  prober?: FreshCheckDeps
  /**
   * Sources whose prober did not answer in time during this sweep tick; the
   * rest of the tick reads `not_checked` for them at once.
   */
  timedOutSources?: Set<string>
}

/**
 * Whether each confirming source is available now: a probe source that is
 * enabled, holds a live lease and has its breaker closed; a push source as
 * the caller found it (`pushAvailable`: ingest covers the Down). A
 * registry that can't be read makes every probe source unavailable: the post
 * waits, and the team is told.
 */
export async function readSourceAvailability(
  sourceIds: readonly string[],
  now: Date,
  deps: GuardFactDeps,
  pushAvailable: boolean
): Promise<Record<string, boolean>> {
  const out: Record<string, boolean> = {}
  const probeIds = sourceIds.filter((id) => !isPushSourceId(id))
  for (const id of sourceIds) if (isPushSourceId(id)) out[id] = pushAvailable
  if (probeIds.length === 0) return out
  try {
    const sources = await (deps.registry ?? monitorSourceRegistry()).listSources()
    const live = await (deps.liveSourceIds ?? defaultLiveSourceIds)()
    for (const id of probeIds) {
      const source = sources.find((s) => s.id === id)
      out[id] =
        !!source &&
        source.enabled &&
        source.kind === 'probe' &&
        isBreakerClosed(source, now) &&
        live.has(id)
    }
  } catch (err) {
    log.warn({ err }, 'could not read monitor sources; holding unattended posts')
  }
  return out
}

/** When ingest's current run began, or null when it is not alive or can't be read (fails closed). */
export async function readIngestAliveSince(now: Date, deps: GuardFactDeps): Promise<Date | null> {
  try {
    return await (deps.ingestLiveness ?? ingestLiveness()).aliveSince(now)
  } catch (err) {
    log.warn({ err }, 'could not read ingest liveness; holding unattended push monitor posts')
    return null
  }
}

/** Sources with a live lease, from wherever this deployment keeps leases. */
function defaultLiveSourceIds(): Promise<Set<string>> {
  return (
    isPooledTenancy() ? createRegistryLeaseStore() : createDatabaseLeaseStore()
  ).liveSourceIds()
}

/**
 * One fresh check of a probed monitor by the prober of each confirming
 * source (`prober/prober-fresh-check.ts`): from the prober's own addresses,
 * the ones a target's firewall lets through. Down while the quorum still
 * holds: at least `required` sources (the Down votes the monitor needs, as
 * when it was confirmed) still fail, or every source when that is unknown.
 * Otherwise Up when any passes. A check type with no probe reads
 * `not_verifiable`; no confirming probe source, a prober that does not
 * answer in time, or anything else that stops it reads `not_checked`. Both
 * hold the post back.
 */
export async function runFreshCheck(
  monitor: ComponentRow,
  sourceIds: readonly string[],
  deps: GuardFactDeps,
  required: number | null = null
): Promise<FreshCheckOutcome> {
  if (deps.freshCheck) return deps.freshCheck(monitor)
  if (!(PROBED_CHECK_TYPES as readonly string[]).includes(monitor.checkType)) {
    return 'not_verifiable'
  }
  const probes = sourceIds.filter((id) => !isPushSourceId(id))
  if (probes.length === 0) return 'not_checked'
  const workspaceKey = getCurrentWorkspace()?.workspaceKey ?? SINGLE_WORKSPACE_KEY
  try {
    const answers = await Promise.all(
      probes.map(async (sourceId) => {
        if (deps.timedOutSources?.has(sourceId)) return 'not_checked'
        const answer = await askProber(
          {
            workspaceKey,
            componentId: monitor.id,
            configRevision: monitor.configRevision,
            sourceId,
            checkTimeoutMs: checkTimeoutOf(monitor),
          },
          { inProcess: verifyInProcess, ...deps.prober }
        )
        if (answer !== 'timed_out') return answer
        deps.timedOutSources?.add(sourceId)
        return 'not_checked'
      })
    )
    const needed = required && required > 0 ? Math.min(required, answers.length) : answers.length
    if (answers.filter((a) => a === 'down').length >= needed) return 'down'
    return answers.includes('up') ? 'up' : 'not_checked'
  } catch (err) {
    log.warn(
      { err, componentId: monitor.id },
      'fresh check before an unattended post failed to run'
    )
    return 'not_checked'
  }
}

/** The monitor's own check timeout, when its stored config sets one. */
function checkTimeoutOf(monitor: ComponentRow): number | undefined {
  const timeoutMs = (monitor.checkConfig as { timeoutMs?: unknown } | null)?.timeoutMs
  return typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : undefined
}
