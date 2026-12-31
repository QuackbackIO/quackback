/**
 * How the prober talks to the rest of the app: six methods.
 *
 * - `lease`: claim, renew and release this source's shards.
 * - `assignments`: the checked monitors, with decrypted check config, for the
 *   workspaces on the shards this prober holds. Stamps the shard's epoch into
 *   each workspace's fence before returning its monitors.
 * - `recordSourceVerdict`: write a flip of this source's verdict on one
 *   monitor (status.monitor.ts), fenced by epoch. A Down is refused while
 *   the source's breaker is open.
 * - `breaker`: open the source's circuit breaker (or keep it open), and read
 *   until when it is open (`prober-breaker.ts`).
 * - `flush`: write one sealed batch of a workspace's check counts
 *   (`status.monitor-rollups.ts`), fenced by epoch and `flushed_through`.
 * - `freshChecks`: read this source's open fresh check requests in a
 *   workspace, and answer one (`prober-fresh-check.ts`).
 *
 * This file holds the in-process implementation, which runs everything
 * against the app's own databases. A prober in another place implements the
 * same interface over HTTP, so the runtime (`prober-runtime.ts`) does not
 * change.
 *
 * Every write goes through `db.transaction`, so a transition's outbox event
 * leaves through the after-commit wake path, which reaches the worker even
 * from a process that runs no job loop.
 */
import { logger } from '@/lib/server/logger'
import { SINGLE_WORKSPACE_KEY } from '@/lib/server/workspaces/after-commit'
import { db } from '@/lib/server/db'
import {
  recordSourceVerdict,
  type RecordSourceVerdictInput,
  type RecordSourceVerdictResult,
} from '../status.monitor'
import {
  isBreakerClosed,
  monitorSourceRegistry,
  type MonitorSource,
  type MonitorSourceRegistry,
  type SourceAvailability,
} from '../status.monitor-sources'
import { writeFlushBatch, type FlushResult } from '../status.monitor-rollups'
import { loadCheckedMonitors, type MonitorAssignment } from './prober-assignments'
import type { FlushBatch } from './prober-rollups'
import {
  answerFreshCheck,
  pendingFreshChecks,
  type FreshCheckAnswer,
  type FreshCheckRequest,
} from './prober-fresh-check'
import type { ProberDiscovery } from './prober-discovery'
import {
  stampProberClaim,
  type ClaimResult,
  type LeaseGrant,
  type ProberLeaseStore,
} from './prober-lease'
import { shardForWorkspace } from './prober-schedule'

const log = logger.child({ component: 'status-prober' })

export interface WorkspaceAssignments {
  workspaceKey: string
  shard: number
  /** The epoch stamped into this workspace's fence. */
  epoch: number
  /**
   * - `ok`: stamped and loaded.
   * - `fenced`: a later owner has stamped this workspace; this prober must not probe it.
   * - `error`: could not be loaded this time; keep what was loaded before.
   */
  status: 'ok' | 'fenced' | 'error'
  monitors: MonitorAssignment[]
}

/**
 * What a verdict write returned. `breaker_open`: a Down was refused because
 * this source's breaker is open; the runtime holds it until the breaker
 * closes.
 */
export type ProberVerdictResult =
  RecordSourceVerdictResult | { written: false; reason: 'breaker_open' }

/** A verdict flip, as the runtime hands it over. */
export type ProberVerdict = Omit<RecordSourceVerdictInput, 'workspace' | 'availability'> & {
  /** Whether this prober's lease was live when it decided to write. */
  leaseLive: boolean
}

export interface ProberBackend {
  readonly sourceId: string
  lease: {
    claim(): Promise<ClaimResult>
    renew(grants: readonly LeaseGrant[]): Promise<LeaseGrant[]>
    release(grants: readonly LeaseGrant[]): Promise<void>
  }
  /** The leased workspaces' monitors, or just `workspaceKey`'s when given. */
  assignments(input: {
    shardCount: number
    grants: readonly LeaseGrant[]
    workspaceKey?: string
  }): Promise<WorkspaceAssignments[]>
  recordSourceVerdict(workspaceKey: string, verdict: ProberVerdict): Promise<ProberVerdictResult>
  breaker: {
    /** Open this source's breaker for at least `holdMs`; the stored time. */
    open(holdMs: number): Promise<Date | null>
    /** Until when this source's breaker is open, as stored; null when closed. */
    openUntil(): Promise<Date | null>
  }
  /** Write one sealed batch of the workspace's check counts; `retry` when it was sent before. */
  flush(workspaceKey: string, batch: FlushBatch, retry: boolean): Promise<FlushResult>
  freshChecks: {
    /** This source's fresh check requests in the workspace that wait for an answer. */
    pending(workspaceKey: string): Promise<FreshCheckRequest[]>
    answer(
      workspaceKey: string,
      request: FreshCheckRequest,
      outcome: FreshCheckAnswer
    ): Promise<void>
  }
}

/**
 * Whether a probe source's circuit breaker is closed: its stored
 * `breaker_open_until` is unset or past. This is the one place that decides
 * it for a verdict.
 */
export function proberBreakerClosed(source: MonitorSource, now: Date = new Date()): boolean {
  return isBreakerClosed(source, now)
}

/**
 * Every source's availability for a verdict this prober writes. This source
 * is available while its lease is live and its breaker closed; another probe
 * source while it holds a live lease. Push sources are left out, which reads
 * as unavailable: a probe verdict never speaks for a heartbeat.
 */
export async function probeAvailability(input: {
  sourceId: string
  leaseLive: boolean
  sources: readonly MonitorSource[]
  liveSourceIds: () => Promise<Set<string>>
}): Promise<Record<string, SourceAvailability>> {
  const probes = input.sources.filter((s) => s.enabled && s.kind === 'probe')
  const others = probes.filter((s) => s.id !== input.sourceId)
  const live = others.length > 0 ? await input.liveSourceIds() : new Set<string>()
  const out: Record<string, SourceAvailability> = {}
  for (const source of probes) {
    out[source.id] = {
      kind: 'probe',
      leaseLive: source.id === input.sourceId ? input.leaseLive : live.has(source.id),
      breakerClosed: proberBreakerClosed(source),
    }
  }
  return out
}

export interface InProcessBackendDeps {
  sourceId: string
  owner: string
  leaseStore: ProberLeaseStore
  discovery: ProberDiscovery
  /** Run `fn` inside the workspace's scope. */
  scoped: <T>(workspaceKey: string, fn: () => Promise<T>) => Promise<T>
  registry?: MonitorSourceRegistry
  loadMonitors?: (sourceId: string) => Promise<MonitorAssignment[]>
}

export function createInProcessBackend(deps: InProcessBackendDeps): ProberBackend {
  const { sourceId, owner, leaseStore, discovery, scoped } = deps
  const registry = deps.registry ?? monitorSourceRegistry()
  const loadMonitors = deps.loadMonitors ?? ((id: string) => loadCheckedMonitors(id, { registry }))

  return {
    sourceId,
    lease: {
      // Holding a lease costs a write every 10 s, so an install with no
      // checked monitor claims nothing; a read answers whether there is one.
      claim: async () =>
        (await discovery.hasMonitors())
          ? leaseStore.claim(sourceId, owner)
          : { shardCount: 0, grants: [] },
      renew: (grants) => leaseStore.renew(sourceId, owner, grants),
      release: (grants) => leaseStore.release(sourceId, owner, grants),
    },

    async assignments({ shardCount, grants, workspaceKey }) {
      const keys = workspaceKey !== undefined ? [workspaceKey] : await discovery.workspaces()
      const out: WorkspaceAssignments[] = []
      for (const key of keys) {
        const shard = shardForWorkspace(key, shardCount)
        const grant = grants.find((g) => g.shard === shard)
        if (!grant) continue
        try {
          const loaded = await scoped(key, async () => {
            const stamp = await db.transaction((tx) => stampProberClaim(tx, sourceId, grant.epoch))
            if (stamp === 'newer_owner') return null
            return loadMonitors(sourceId)
          })
          if (!loaded) {
            out.push({
              workspaceKey: key,
              shard,
              epoch: grant.epoch,
              status: 'fenced',
              monitors: [],
            })
            continue
          }
          out.push({ workspaceKey: key, shard, epoch: grant.epoch, status: 'ok', monitors: loaded })
        } catch (err) {
          log.error({ err, workspaceKey: key }, 'could not load a workspace for checks')
          discovery.noteLoadFailed?.(key)
          out.push({ workspaceKey: key, shard, epoch: grant.epoch, status: 'error', monitors: [] })
        }
      }
      return out
    },

    async recordSourceVerdict(workspaceKey, { leaseLive, ...verdict }) {
      // Sources are read outside the workspace scope: on a pooled deployment
      // they live in the registry database.
      const sources = await registry.listSources()
      const own = sources.find((s) => s.id === sourceId)
      if (verdict.verdict === 'down' && own && !proberBreakerClosed(own)) {
        return { written: false, reason: 'breaker_open' }
      }
      return scoped(workspaceKey, async () => {
        const availability = await probeAvailability({
          sourceId,
          leaseLive,
          sources,
          liveSourceIds: () => leaseStore.liveSourceIds(),
        })
        return recordSourceVerdict(
          {
            ...verdict,
            workspace: workspaceKey === SINGLE_WORKSPACE_KEY ? null : workspaceKey,
            availability,
          },
          registry
        )
      })
    },

    breaker: {
      open: (holdMs) => registry.openBreaker(sourceId, holdMs),
      openUntil: async () => {
        const own = (await registry.listSources()).find((s) => s.id === sourceId)
        return own && !proberBreakerClosed(own) ? own.breakerOpenUntil : null
      },
    },

    flush: (workspaceKey, batch, retry) =>
      scoped(workspaceKey, () => writeFlushBatch(sourceId, batch, { retry })),

    freshChecks: {
      pending: (workspaceKey) => scoped(workspaceKey, () => pendingFreshChecks(sourceId)),
      answer: (workspaceKey, request, outcome) =>
        scoped(workspaceKey, () => answerFreshCheck(sourceId, request, outcome)),
    },
  }
}
