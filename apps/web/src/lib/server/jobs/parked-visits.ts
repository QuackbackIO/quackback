/**
 * Visits: the upkeep of workspaces the worker has parked.
 *
 * A parked workspace (`workspaces/activity.ts`) has no job loop, so nothing
 * ticks its schedules. Some upkeep is owed whether or not anyone visits: last
 * month's usage report, the background work of an upgrade, and the page-view
 * partition window. Starting the loop for it would start every schedule the
 * workspace has, and the upkeep falls due for every parked workspace at the
 * same moment (a month boundary, a new build).
 *
 * So the worker visits instead. A visit queues the upkeep, runs what is due to
 * completion on a pool of its own, and leaves the workspace parked. It claims,
 * leases and runs jobs the way a loop does, under the same caps across the
 * fleet, so a visit racing a loop or another worker is safe.
 *
 * ## The lane
 *
 * Visits happen one at a time per process, beside the refresh pass rather than
 * inside it. The next one starts after a rest of {@link VISIT_REST_MIN_MS} or
 * {@link VISIT_REST_FACTOR} times the last visit, whichever is longer, so a
 * slow database slows the lane down.
 *
 * Each parked workspace is visited once per reported month by each worker
 * process: the month is what makes a new report due, and the build, which
 * decides the upgrade work, is fixed for a process. A visit that fails, or that
 * leaves upkeep unfinished, is made again {@link VISIT_RETRY_MS} later at the
 * earliest. Workspaces not yet visited go first, so retries never hold them up.
 */
import {
  enqueueUsageReport,
  isHostedBillingConfigured,
  previousUtcMonth,
  USAGE_REPORT_QUEUE,
  usageReportDedupeKey,
} from '@/lib/server/domains/billing/usage-report'
import { logger } from '@/lib/server/logger'
import { runWithLogContext } from '@/lib/server/log-context'
import { withWorkSignalHeld } from '@/lib/server/workspaces/after-commit'
import { withWorkspaceScopeById } from '@/lib/server/workspaces/fleet'
import { latestSlotAtOrBefore, parseCron, slotKey } from './cron'
import { maxAttemptsFor, runnableJobDefinitions } from './definitions'
import { enqueueJob, findJobByDedupeKey, hasUnfinishedJobs, reapExpiredLeases } from './job-queue'
import { awaitPool, createJobPool, dispatchPass, runJob, type RunnerConfig } from './runner'

const log = logger.child({ component: 'parked-visits' })

/** The shortest rest between two visits. */
export const VISIT_REST_MIN_MS = 30_000
/** A visit is followed by a rest at least this many times as long as it took. */
export const VISIT_REST_FACTOR = 4
/** How long a workspace whose visit did not settle waits for the next one. */
export const VISIT_RETRY_MS = 60 * 60_000
/** The most claim rounds one visit makes. What is left waits for the next visit. */
export const VISIT_MAX_ROUNDS = 50

const PARTITION_QUEUE = 'page-view-partitions'

/**
 * The queues a visit enqueues into. A row left unfinished in one of these
 * brings the lane back; it does not wake the workspace.
 */
export const UPKEEP_QUEUES: readonly string[] = [
  USAGE_REPORT_QUEUE,
  'startup-backfill',
  'deferred-index-build',
  PARTITION_QUEUE,
]

export interface ParkedVisitLaneDeps {
  /** Workspaces that are parked. */
  parked: () => readonly string[]
  isParked: (workspaceKey: string) => boolean
  /** Visit one workspace. True when its upkeep for `month` is settled. */
  visit: (workspaceKey: string, month: string) => Promise<boolean>
}

export interface ParkedVisitLane {
  /** The set of parked workspaces may have changed. `served` is the whole fleet. */
  notify(served: ReadonlySet<string>): void
  /** Start no more visits, and wait for the one in flight. */
  stop(): Promise<void>
}

interface Visited {
  month: string
  /** When to visit again. Absent once the month is settled. */
  retryAt?: number
}

export function createParkedVisitLane(deps: ParkedVisitLaneDeps): ParkedVisitLane {
  const visited = new Map<string, Visited>()
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let inFlight: Promise<void> | null = null
  let restUntil = 0

  const nextWorkspace = (now: number, month: string): string | null => {
    let retry: { key: string; at: number } | null = null
    for (const key of deps.parked()) {
      if (!deps.isParked(key)) continue
      const prior = visited.get(key)
      if (prior?.retryAt !== undefined) {
        if (prior.retryAt <= now && (!retry || prior.retryAt < retry.at)) {
          retry = { key, at: prior.retryAt }
        }
      } else if (prior?.month !== month) {
        return key
      }
    }
    return retry?.key ?? null
  }

  const visitOne = async (workspaceKey: string, month: string): Promise<void> => {
    const startedAt = Date.now()
    let settled = false
    try {
      settled = await deps.visit(workspaceKey, month)
    } catch (err) {
      log.warn(
        { err, workspace_key: workspaceKey, month },
        'a visit to a parked workspace failed; trying again later'
      )
    }
    const endedAt = Date.now()
    visited.set(workspaceKey, settled ? { month } : { month, retryAt: endedAt + VISIT_RETRY_MS })
    restUntil = endedAt + Math.max(VISIT_REST_MIN_MS, VISIT_REST_FACTOR * (endedAt - startedAt))
  }

  /**
   * Arm the next visit, if there is one to make. A retry not yet due arms
   * nothing: the refresh pass notifies every minute, which is soon enough.
   */
  const arm = (): void => {
    if (stopped || inFlight || timer) return
    const now = Date.now()
    if (nextWorkspace(now, previousUtcMonth(new Date(now))) === null) return
    timer = setTimeout(start, Math.max(0, restUntil - now))
    timer.unref?.()
  }

  const start = (): void => {
    timer = null
    if (stopped) return
    // Chosen here and not when armed: the workspace may have woken meanwhile.
    const now = Date.now()
    const month = previousUtcMonth(new Date(now))
    const workspaceKey = nextWorkspace(now, month)
    if (workspaceKey === null) return
    inFlight = visitOne(workspaceKey, month).finally(() => {
      inFlight = null
      arm()
    })
  }

  return {
    notify(served) {
      for (const key of visited.keys()) if (!served.has(key)) visited.delete(key)
      arm()
    },
    async stop() {
      stopped = true
      if (timer) clearTimeout(timer)
      timer = null
      await inFlight
    },
  }
}

export interface ParkedVisit {
  workspaceKey: string
  /** The month whose usage report is due. */
  month: string
  config: RunnerConfig
  /** False once the workspace has a loop, or the worker is stopping. */
  mayContinue: () => boolean
}

/**
 * Visit one parked workspace: queue its upkeep, run what is due, and say
 * whether the upkeep is settled. Throws when the workspace cannot be opened or
 * its queue cannot be read, and no job has run.
 *
 * Once the workspace wakes, the visit claims nothing more and finishes what it
 * is running. The rest is in the queue, where the loop finds it.
 */
export async function visitParkedWorkspace(visit: ParkedVisit): Promise<{ settled: boolean }> {
  // Loaded before a workspace scope is open, so no module runs its top level in one.
  const { enqueueUpgradeWork } = await import('@/lib/server/backfills/upgrade-done')
  const { workspaceKey, month, config, mayContinue } = visit
  // As in a loop, the visit and each job in it get a request scope of their own,
  // so no job reads a setting another one memoized.
  const inOwnScope = <T>(route: string, body: () => Promise<T>): Promise<T> =>
    runWithLogContext({ request_id: crypto.randomUUID(), route, workspace_key: workspaceKey }, () =>
      withWorkspaceScopeById(workspaceKey, 'queue', body)
    )

  return inOwnScope('jobs:parked-visit', async () => {
    if (!mayContinue()) return { settled: false }
    const startedAt = Date.now()
    // No loop reaps here, so a row whose worker died is reclaimed by the visit.
    await reapExpiredLeases()

    let queuedAll = true
    await withWorkSignalHeld(async () => {
      const steps = [() => queueUsageReport(month), enqueueUpgradeWork, queuePartitionUpkeep]
      for (const step of steps) {
        try {
          await step()
        } catch (err) {
          // One kind of upkeep that cannot be queued must not hold up the others.
          queuedAll = false
          log.warn({ err, month }, 'could not queue some upkeep for a parked workspace')
        }
      }
    })

    const pool = createJobPool()
    let claimed = 0
    let settled = false
    try {
      for (let round = 0; round < VISIT_MAX_ROUNDS && mayContinue(); round++) {
        const pass = await dispatchPass({
          pool,
          config,
          run: (job) => inOwnScope(`jobs:${job.queue}`, () => runJob(job)),
        })
        if (pass.claimed === 0) break
        claimed += pass.claimed
        await awaitPool(pool)
      }
      settled =
        queuedAll && (await usageReportSettled(month)) && !(await hasUnfinishedJobs(UPKEEP_QUEUES))
    } catch (err) {
      // Once jobs have run, the caller still has to ask what they left behind.
      if (claimed === 0) throw err
      log.warn({ err, month }, 'a visit to a parked workspace stopped early; trying again later')
    }
    log.info(
      {
        event: 'workspace.visited',
        month,
        claimed,
        settled,
        duration_ms: Date.now() - startedAt,
      },
      'parked workspace visited'
    )
    return { settled }
  })
}

function isRunnable(queue: string): boolean {
  return runnableJobDefinitions().some((def) => def.name === queue)
}

/** Hosted billing wants the report, and the operator has not paused it. */
function reportsUsage(): boolean {
  return isHostedBillingConfigured() && isRunnable(USAGE_REPORT_QUEUE)
}

/**
 * Queue the month's report under its own key, which a finished report still
 * holds. One that failed for good holds the key too, so it is replaced: queueing
 * beside it would write nothing and the month would never be reported.
 */
async function queueUsageReport(month: string): Promise<void> {
  if (!reportsUsage()) return
  const row = await findJobByDedupeKey(USAGE_REPORT_QUEUE, usageReportDedupeKey(month))
  await enqueueUsageReport({ month, replace: row?.status === 'failed' })
}

async function usageReportSettled(month: string): Promise<boolean> {
  if (!reportsUsage()) return true
  const row = await findJobByDedupeKey(USAGE_REPORT_QUEUE, usageReportDedupeKey(month))
  return row?.status === 'succeeded'
}

/**
 * Queue the partition job for its current slot, under the slot's own key, so a
 * slot that a loop already ran is not run again.
 */
async function queuePartitionUpkeep(): Promise<void> {
  const def = runnableJobDefinitions().find((d) => d.name === PARTITION_QUEUE)
  const slot = def?.cron ? latestSlotAtOrBefore(parseCron(def.cron), new Date()) : null
  if (!def || !slot) return
  await enqueueJob({
    queue: def.name,
    dedupeKey: slotKey(def.name, slot),
    payload: { scheduledFor: slot.toISOString() },
    maxAttempts: maxAttemptsFor(def),
  })
}
