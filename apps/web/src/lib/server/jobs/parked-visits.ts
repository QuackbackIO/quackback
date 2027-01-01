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
 * completion on a pool of its own, and leaves the workspace parked. It claims
 * from the upkeep queues only. The `concurrency` of a queue is counted per pool,
 * and a loop that starts during a visit has a pool of its own, so a queue that
 * depends on that count for its order is never run by a visit. The upkeep queues
 * do not: several worker processes may already run them for one workspace.
 *
 * ## The lane
 *
 * Visits happen one at a time per process, beside the refresh pass rather than
 * inside it. The next one starts after a rest of {@link VISIT_REST_FACTOR} times
 * the last visit, between {@link VISIT_REST_MIN_MS} and {@link VISIT_REST_MAX_MS},
 * so a slow database slows the lane down. A visit that runs longer than
 * {@link VISIT_LIMIT_MS} claims nothing more and the lane leaves it behind, so a
 * job that hangs does not hold up the other workspaces. With
 * {@link VISITS_LEFT_BEHIND_MAX} of them unfinished the lane waits until one ends.
 * No workspace has two visits at once.
 *
 * What a visit writes does not all ring the scheduler, so the lane asks for the
 * workspace's next clock-driven work when a visit is left behind and when it ends.
 *
 * Each parked workspace is visited once per reported month by each worker
 * process: the month is what makes a new report due, and the build, which
 * decides the upgrade work, is fixed for a process. A visit that fails, or that
 * leaves upkeep unfinished, is made again {@link VISIT_RETRY_MIN_MS} later at the
 * earliest, and the wait doubles each time up to {@link VISIT_RETRY_MAX_MS}. It is
 * made for the same month until that month is reported. Workspaces not yet visited
 * go first, in random order so that two processes do not follow each other through
 * the fleet.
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
/** How many visits may outlast the limit before the lane waits for one to end. */
export const VISITS_LEFT_BEHIND_MAX = 2
/** How often a visit with no turn for scheduled work looks whether it was called, or must stop. */
const TURN_POLL_MS = 100

const INDEX_QUEUE = 'deferred-index-build'
const PARTITION_QUEUE = 'page-view-partitions'

/** The background work of an upgrade: backfills, their follow-ups, and indexes. */
const UPGRADE_QUEUES: readonly string[] = ['startup-backfill', 'ticket-frt-reconcile', INDEX_QUEUE]

/**
 * The queues a visit keeps up, and the only ones it claims from. A row left
 * unfinished in one of these brings the lane back; it does not wake the workspace.
 */
export const UPKEEP_QUEUES: readonly string[] = [
  USAGE_REPORT_QUEUE,
  ...UPGRADE_QUEUES,
  PARTITION_QUEUE,
]

export interface VisitOutcome {
  /** The month's usage report is sent, or none is wanted. */
  reported: boolean
  /** That, and no other upkeep is left. */
  settled: boolean
}

export interface ParkedVisitLaneDeps {
  /** Workspaces that are parked. */
  parked: () => readonly string[]
  isParked: (workspaceKey: string) => boolean
  /** Visit one workspace. `mayContinue` turns false when the visit must claim nothing more. */
  visit: (workspaceKey: string, month: string, mayContinue: () => boolean) => Promise<VisitOutcome>
  /** Ask the workspace when its next clock-driven work is due, and see that it wakes for it. */
  recordClockWork: (workspaceKey: string) => Promise<void>
}

export interface ParkedVisitLane {
  /** The set of parked workspaces may have changed. `served` is the whole fleet. */
  notify(served: ReadonlySet<string>): void
  /** Start no more visits, and wait for those in flight. */
  stop(): Promise<void>
}

interface Visited {
  month: string
  reported: boolean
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

  const nextVisit = (now: number): { workspaceKey: string; month: string } | null => {
    const month = previousUtcMonth(new Date(now))
    const fresh: string[] = []
    let retry: { workspaceKey: string; month: string; at: number } | null = null
    for (const key of deps.parked()) {
      if (inFlight.has(key) || !deps.isParked(key)) continue
      const prior = visited.get(key)
      if (prior?.retry) {
        const { at } = prior.retry
        if (at > now || (retry && retry.at <= at)) continue
        // A month not reported yet is still owed after the next one begins.
        retry = { workspaceKey: key, month: prior.reported ? month : prior.month, at }
      } else if (prior?.month !== month) {
        fresh.push(key)
      }
    }
    const first = fresh[Math.floor(Math.random() * fresh.length)]
    return first === undefined ? retry : { workspaceKey: first, month }
  }

  const record = (workspaceKey: string, month: string, outcome: VisitOutcome): void => {
    const { reported } = outcome
    if (outcome.settled) {
      visited.set(workspaceKey, { month, reported })
      return
    }
    const last = visited.get(workspaceKey)?.retry?.waitMs
    const waitMs = last ? Math.min(2 * last, VISIT_RETRY_MAX_MS) : VISIT_RETRY_MIN_MS
    visited.set(workspaceKey, { month, reported, retry: { at: Date.now() + waitMs, waitMs } })
  }

  /**
   * Look for a visit to make once the rest is over. With none to make the lane is
   * idle until the refresh pass notifies it, every minute.
   */
  const arm = (): void => {
    if (stopped || waiting || timer) return
    // The lane waits for no visit here, so those in flight were all left behind.
    if (inFlight.size >= VISITS_LEFT_BEHIND_MAX) return
    timer = setTimeout(start, Math.max(0, restUntil - Date.now()))
    timer.unref?.()
  }

  const start = (): void => {
    timer = null
    if (stopped) return
    const startedAt = Date.now()
    const next = nextVisit(startedAt)
    if (!next) return
    const { workspaceKey, month } = next

    let mine = true
    waiting = true
    let askedAtLimit: Promise<void> | undefined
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
        'a visit to a parked workspace is taking too long; leaving it behind'
      )
      if (inFlight.size >= VISITS_LEFT_BEHIND_MAX) {
        log.warn(
          { left_behind: inFlight.size },
          'too many visits to parked workspaces are unfinished; visiting no others until one ends'
        )
      }
      moveOn()
      // The visit may never end, and what it has committed must not wait for that.
      askedAtLimit = deps.recordClockWork(workspaceKey).catch((err: unknown) => {
        log.warn({ err, workspace_key: workspaceKey }, 'could not record when a workspace is due')
      })
    }, VISIT_LIMIT_MS)
    limit.unref?.()

    const visit = async (): Promise<void> => {
      let outcome: VisitOutcome = { reported: false, settled: false }
      try {
        outcome = await deps.visit(workspaceKey, month, () => mine && !stopped)
        // In this order, so the later answer is the one that is kept.
        await askedAtLimit
        await deps.recordClockWork(workspaceKey)
      } catch (err) {
        log.warn(
          { err, workspace_key: workspaceKey, month },
          'a visit to a parked workspace failed; trying again later'
        )
      }
      record(workspaceKey, month, outcome)
      inFlight.delete(workspaceKey)
      moveOn()
    }
    inFlight.set(workspaceKey, visit())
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
export async function visitParkedWorkspace(visit: ParkedVisit): Promise<VisitOutcome> {
  // Loaded before a workspace scope is open, so no module runs its top level in one.
  const { enqueueUpgradeWork } = await import('@/lib/server/backfills/upgrade-done')
  const { unfinishedBackfillQueues } = await import('@/lib/server/backfills/batched')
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
    if (!mayContinue()) return { reported: false, settled: false }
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
    let reported = false
    let settled = false
    try {
      while (mayContinue()) {
        called = false
        const pass = await dispatchPass({ pool, config, run, queues: UPKEEP_QUEUES })
        claimed += pass.claimed
        await awaitPool(pool)
        if (pass.claimed > 0) continue
        // Nothing is due, unless other workspaces have every turn for scheduled work.
        if (!called && !isWaitingForTurn(pool)) break
        while (!called && mayContinue()) {
          await new Promise((resolve) => setTimeout(resolve, TURN_POLL_MS))
        }
      }
      reported = await usageReportSettled(month)
      // The upgrade work is asked about itself, not only its rows: a backfill whose
      // migration is missing has no row, and one that failed for good has a spent one.
      settled =
        queuedAll &&
        reported &&
        !(await hasUnfinishedJobs(UPKEEP_QUEUES)) &&
        !(await unfinishedBackfillQueues()).some(isRunnable) &&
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
        reported,
        settled,
        duration_ms: Date.now() - startedAt,
      },
      'parked workspace visited'
    )
    return { reported, settled }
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
 * beside it would write nothing and the month would never be reported. The
 * database decides whether it failed, as another worker may have replaced it and
 * sent the report since anyone last looked.
 */
async function queueUsageReport(month: string): Promise<void> {
  if (!reportsUsage()) return
  await enqueueUsageReport({ month, replace: 'failed' })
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
