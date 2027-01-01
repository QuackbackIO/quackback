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
 * inside it. The next one starts after a rest of {@link VISIT_REST_FACTOR} times
 * the last visit, between {@link VISIT_REST_MIN_MS} and {@link VISIT_REST_MAX_MS},
 * so a slow database slows the lane down. A visit that runs longer than
 * {@link VISIT_LIMIT_MS} claims nothing more and the lane stops waiting for it, so
 * a job that hangs holds up no other workspace. Only then is a second visit in
 * flight, and never to the same workspace.
 *
 * Each parked workspace is visited once per reported month by each worker
 * process: the month is what makes a new report due, and the build, which
 * decides the upgrade work, is fixed for a process. A visit that fails, or that
 * leaves upkeep unfinished, is made again {@link VISIT_RETRY_MIN_MS} later at the
 * earliest, and the wait doubles each time up to {@link VISIT_RETRY_MAX_MS}.
 * Workspaces not yet visited go first, in random order so that two processes do
 * not follow each other through the fleet.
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
import {
  enqueueJob,
  findJobByDedupeKey,
  hasUnfinishedJobs,
  reapExpiredLeases,
  type ClaimedJob,
} from './job-queue'
import {
  awaitPool,
  closeJobPool,
  createJobPool,
  dispatchPass,
  isWaitingForTurn,
  runJob,
  type RunnerConfig,
} from './runner'

const log = logger.child({ component: 'parked-visits' })

/** A visit is followed by a rest this many times as long as it took, within the two bounds. */
export const VISIT_REST_FACTOR = 4
export const VISIT_REST_MIN_MS = 30_000
export const VISIT_REST_MAX_MS = 10 * 60_000
/** How long the lane waits for one visit, and how long that visit may claim. */
export const VISIT_LIMIT_MS = 10 * 60_000
/** How long a workspace waits after a visit that did not settle. Doubles each time in a row. */
export const VISIT_RETRY_MIN_MS = 60 * 60_000
export const VISIT_RETRY_MAX_MS = 24 * 60 * 60_000
/** How often a visit with no turn for scheduled work looks whether it was called. */
const TURN_POLL_MS = 100
/** The most claim rounds one visit makes. What is left waits for the next visit. */
export const VISIT_MAX_ROUNDS = 50

const BACKFILL_QUEUES = ['startup-backfill', 'ticket-frt-reconcile']
const INDEX_QUEUE = 'deferred-index-build'
const PARTITION_QUEUE = 'page-view-partitions'

/** The background work of an upgrade: backfills, their follow-ups, and indexes. */
const UPGRADE_QUEUES: readonly string[] = [...BACKFILL_QUEUES, INDEX_QUEUE]

/**
 * The queues a visit keeps up. A row left unfinished in one of these brings the
 * lane back; it does not wake the workspace.
 */
export const UPKEEP_QUEUES: readonly string[] = [
  USAGE_REPORT_QUEUE,
  ...UPGRADE_QUEUES,
  PARTITION_QUEUE,
]

export interface ParkedVisitLaneDeps {
  /** Workspaces that are parked. */
  parked: () => readonly string[]
  isParked: (workspaceKey: string) => boolean
  /**
   * Visit one workspace. True when its upkeep for `month` is settled.
   * `mayContinue` turns false when the visit must claim nothing more.
   */
  visit: (workspaceKey: string, month: string, mayContinue: () => boolean) => Promise<boolean>
}

export interface ParkedVisitLane {
  /** The set of parked workspaces may have changed. `served` is the whole fleet. */
  notify(served: ReadonlySet<string>): void
  /** Start no more visits, and wait for those in flight. */
  stop(): Promise<void>
}

interface Visited {
  month: string
  /** When to visit again, and the wait that led there. Absent once the month is settled. */
  retry?: { at: number; waitMs: number }
}

export function createParkedVisitLane(deps: ParkedVisitLaneDeps): ParkedVisitLane {
  const visited = new Map<string, Visited>()
  /** Visits not finished, including any the lane stopped waiting for. */
  const inFlight = new Map<string, Promise<void>>()
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let waiting = false
  let restUntil = 0

  const nextWorkspace = (now: number, month: string): string | null => {
    const fresh: string[] = []
    let retry: { key: string; at: number } | null = null
    for (const key of deps.parked()) {
      if (inFlight.has(key) || !deps.isParked(key)) continue
      const prior = visited.get(key)
      if (prior?.retry) {
        const { at } = prior.retry
        if (at <= now && (!retry || at < retry.at)) retry = { key, at }
      } else if (prior?.month !== month) {
        fresh.push(key)
      }
    }
    return fresh[Math.floor(Math.random() * fresh.length)] ?? retry?.key ?? null
  }

  const record = (workspaceKey: string, month: string, settled: boolean): void => {
    if (settled) {
      visited.set(workspaceKey, { month })
      return
    }
    const last = visited.get(workspaceKey)?.retry?.waitMs
    const waitMs = last ? Math.min(2 * last, VISIT_RETRY_MAX_MS) : VISIT_RETRY_MIN_MS
    visited.set(workspaceKey, { month, retry: { at: Date.now() + waitMs, waitMs } })
  }

  /**
   * Arm the next visit, if there is one to make. A retry not yet due arms
   * nothing: the refresh pass notifies every minute, which is soon enough.
   */
  const arm = (): void => {
    if (stopped || waiting || timer) return
    const now = Date.now()
    if (nextWorkspace(now, previousUtcMonth(new Date(now))) === null) return
    timer = setTimeout(start, Math.max(0, restUntil - now))
    timer.unref?.()
  }

  const start = (): void => {
    timer = null
    if (stopped) return
    // Chosen here and not when armed: the workspace may have woken meanwhile.
    const startedAt = Date.now()
    const month = previousUtcMonth(new Date(startedAt))
    const workspaceKey = nextWorkspace(startedAt, month)
    if (workspaceKey === null) return

    let mine = true
    waiting = true
    /** The lane stops waiting for this visit, because it ended or ran too long. */
    const moveOn = (): void => {
      if (!mine) return
      mine = false
      waiting = false
      clearTimeout(limit)
      const now = Date.now()
      const rest = Math.max(VISIT_REST_MIN_MS, VISIT_REST_FACTOR * (now - startedAt))
      restUntil = now + Math.min(rest, VISIT_REST_MAX_MS)
      arm()
    }
    const limit = setTimeout(() => {
      log.warn(
        { workspace_key: workspaceKey, month, limit_ms: VISIT_LIMIT_MS },
        'a visit to a parked workspace is taking too long; visiting others meanwhile'
      )
      moveOn()
    }, VISIT_LIMIT_MS)
    limit.unref?.()

    const visit = deps
      .visit(workspaceKey, month, () => mine && !stopped)
      .catch((err: unknown) => {
        log.warn(
          { err, workspace_key: workspaceKey, month },
          'a visit to a parked workspace failed; trying again later'
        )
        return false
      })
      .then((settled) => {
        record(workspaceKey, month, settled)
        inFlight.delete(workspaceKey)
        moveOn()
      })
    inFlight.set(workspaceKey, visit)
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
      await Promise.all(inFlight.values())
    },
  }
}

export interface ParkedVisit {
  workspaceKey: string
  /** The month whose usage report is due. */
  month: string
  config: RunnerConfig
  /** False once the workspace has a loop, the visit ran too long, or the worker is stopping. */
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
  const { backfillWorkDone } = await import('@/lib/server/backfills/batched')
  const { pendingDeferredIndexes } = await import('@/lib/server/backfills/deferred-indexes')
  const { workspaceKey, month, config, mayContinue } = visit
  // As in a loop, the visit and each job in it get a request scope of their own,
  // so no job reads a setting another one memoized.
  const inOwnScope = <T>(route: string, body: () => Promise<T>): Promise<T> =>
    runWithLogContext({ request_id: crypto.randomUUID(), route, workspace_key: workspaceKey }, () =>
      withWorkspaceScopeById(workspaceKey, 'queue', body)
    )

  // An upgrade job enqueues its follow-up, which the lane comes back for, so it
  // does not ring the scheduler either. Any other row it writes is found by the
  // caller, which asks what the workspace has pending once the visit ends.
  const run = (job: ClaimedJob) => {
    const runInOwnScope = () => inOwnScope(`jobs:${job.queue}`, () => runJob(job))
    return UPGRADE_QUEUES.includes(job.queue) ? withWorkSignalHeld(runInOwnScope) : runInOwnScope()
  }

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

    let called = false
    const pool = createJobPool({ onTurn: () => void (called = true) })
    let claimed = 0
    let settled = false
    try {
      for (let round = 0; round < VISIT_MAX_ROUNDS && mayContinue(); round++) {
        called = false
        const pass = await dispatchPass({ pool, config, run })
        claimed += pass.claimed
        await awaitPool(pool)
        if (pass.claimed > 0) continue
        // Nothing is due, unless other workspaces have every turn for scheduled work.
        if (!called && !isWaitingForTurn(pool)) break
        while (!called && mayContinue()) {
          await new Promise((resolve) => setTimeout(resolve, TURN_POLL_MS))
        }
      }
      // The upgrade work is asked about itself, not only its rows: a backfill whose
      // migration is missing has no row, and one that failed for good has a spent one.
      settled =
        queuedAll &&
        (await usageReportSettled(month)) &&
        !(await hasUnfinishedJobs(UPKEEP_QUEUES)) &&
        (!BACKFILL_QUEUES.every(isRunnable) || (await backfillWorkDone())) &&
        (!isRunnable(INDEX_QUEUE) || (await pendingDeferredIndexes()).length === 0)
    } catch (err) {
      // Once jobs have run, the caller still has to ask what they left behind.
      if (claimed === 0) throw err
      log.warn({ err, month }, 'a visit to a parked workspace stopped early; trying again later')
    } finally {
      closeJobPool(pool)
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
    skipWhileSlotWaits: true,
  })
}
