/**
 * What the unattended post guard (status.monitor-guard.ts) reads from
 * outside the monitor's own rows, before the escalation sweep takes its
 * locks: whether each confirming source can be trusted now, ingest liveness
 * for the heartbeat push source, and a probed monitor's fresh check. Each
 * fails closed: anything that can't be read holds the post back.
 */
import { logger } from '@/lib/server/logger'
import { isPooledTenancy } from '@/lib/server/workspaces/mode'
import { probeHttp } from './monitor/probe-client'
import type { FreshCheckOutcome } from './status.monitor-guard'
import type { ComponentRow } from './status.monitor-post'
import { ingestLiveness, type IngestLivenessStore } from './status.ingest-liveness'
import {
  HEARTBEAT_SOURCE_ID,
  isBreakerClosed,
  monitorSourceRegistry,
  type MonitorSourceRegistry,
} from './status.monitor-sources'
import {
  PROBED_CHECK_TYPES,
  buildProbeRequest,
  decodeCheckSecrets,
  type CheckSecrets,
} from './prober/prober-assignments'
import { createDatabaseLeaseStore } from './prober/prober-lease'
import { createRegistryLeaseStore } from './prober/prober-registry'
import { probeWithRetries } from './prober/prober-thresholds'

const log = logger.child({ component: 'status-escalation' })

/** Seams for what lives outside this database. */
export interface GuardFactDeps {
  registry?: MonitorSourceRegistry
  /** Probe sources holding a live lease now. */
  liveSourceIds?: () => Promise<Set<string>>
  /** Whether heartbeat pings are being accepted (the push source's availability). */
  ingestLiveness?: IngestLivenessStore
  /** One fresh check of a probed monitor. A heartbeat's reads its state row instead. */
  freshCheck?: (monitor: ComponentRow) => Promise<FreshCheckOutcome>
}

/**
 * Whether each confirming source is available now: a probe source that is
 * enabled, holds a live lease and has its breaker closed; the heartbeat push
 * source as the caller found it (`pushAvailable`: ingest covers the Down). A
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
  const probeIds = sourceIds.filter((id) => id !== HEARTBEAT_SOURCE_ID)
  if (probeIds.length < sourceIds.length) out[HEARTBEAT_SOURCE_ID] = pushAvailable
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
    log.warn({ err }, 'could not read ingest liveness; holding unattended heartbeat posts')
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
 * One fresh check of a probed monitor from this process, with the prober's
 * retries, its stored secrets opened as the prober opens them. Anything that
 * stops it running reads `not_checked`; a check type with no probe reads
 * `not_verifiable`. Both hold the post back.
 */
export async function runFreshCheck(
  monitor: ComponentRow,
  deps: GuardFactDeps
): Promise<FreshCheckOutcome> {
  if (deps.freshCheck) return deps.freshCheck(monitor)
  if (!(PROBED_CHECK_TYPES as readonly string[]).includes(monitor.checkType)) {
    return 'not_verifiable'
  }
  try {
    let secrets: CheckSecrets | null = null
    if (monitor.checkSecretsEnc) secrets = decodeCheckSecrets(monitor.checkSecretsEnc)
    const request = buildProbeRequest(monitor.checkType, monitor.checkConfig, secrets)
    if (!request) return 'not_checked'
    const result = await probeWithRetries(() => probeHttp(request))
    return result?.outcome ?? 'not_checked'
  } catch (err) {
    log.warn(
      { err, componentId: monitor.id },
      'fresh check before an unattended post failed to run'
    )
    return 'not_checked'
  }
}
