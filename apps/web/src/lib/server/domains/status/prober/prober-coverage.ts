/**
 * Says so in the logs when this deployment's own location has checked
 * monitors and no process checks them.
 *
 * A `worker` on `QUACKBACK_PROBER=auto` runs no checks, so a web + worker
 * split with no `prober` replica leaves every HTTP, Keyword, Port and DNS
 * monitor Pending, with no error anywhere. Such a worker
 * (`shouldWatchProberCoverage`) runs this watch: every few minutes it reads
 * whether a probed monitor is checked from the local source (`builtin`, or
 * `QUACKBACK_PROBER_SOURCE`) and whether any process holds that source's
 * lease, and warns when the answer is "monitors, no prober" on two reads in a
 * row. One read is not enough: a lease changes hands within 30 seconds, and a
 * prober claims one a little after the first monitor is saved.
 *
 * A remote location's prober holds its own source's lease, so it never covers
 * the local one; a monitor checked only from remote locations is not counted.
 * Heartbeat and manual monitors need no prober, so they never count either.
 */
import { logger } from '@/lib/server/logger'
import { hasMonitorsCheckedFrom, type LoadAssignmentsDeps } from './prober-assignments'
import { proberSourceId } from './index'
import { createDatabaseLeaseStore, type ProberLeaseStore } from './prober-lease'

const log = logger.child({ component: 'status-prober' })

/** How often the watch reads. */
export const COVERAGE_CHECK_MS = 5 * 60_000
/** The first read, after the process has settled. */
const FIRST_CHECK_MS = 60_000
/** While the gap lasts, warn again every this many reads (about an hour). */
const REPEAT_EVERY = 12

export interface ProberCoverageFacts {
  /**
   * A live, unpaused HTTP, Keyword, Port or DNS monitor is checked from the
   * local source, and the plan allows them.
   */
  probedMonitors: boolean
  /** Some process holds a live lease for the local source. */
  liveLease: boolean
}

export interface ProberCoverageWatchDeps {
  readFacts: () => Promise<ProberCoverageFacts>
  warn: () => void
}

export function createProberCoverageWatch(deps: ProberCoverageWatchDeps): {
  tick(): Promise<void>
} {
  // Reads in a row that found monitors and no prober.
  let streak = 0
  return {
    async tick() {
      let facts: ProberCoverageFacts
      try {
        facts = await deps.readFacts()
      } catch (err) {
        log.warn({ err }, 'could not read whether any process checks monitors')
        return
      }
      if (!facts.probedMonitors || facts.liveLease) {
        streak = 0
        return
      }
      streak += 1
      if (streak >= 2 && (streak - 2) % REPEAT_EVERY === 0) deps.warn()
    },
  }
}

export interface ReadProberCoverageDeps extends LoadAssignmentsDeps {
  /** The local source; `QUACKBACK_PROBER_SOURCE` or `builtin` by default. */
  sourceId?: string
  leases?: Pick<ProberLeaseStore, 'liveSourceIds'>
}

export async function readProberCoverageFacts(
  deps: ReadProberCoverageDeps = {}
): Promise<ProberCoverageFacts> {
  const sourceId = deps.sourceId ?? proberSourceId()
  const [probedMonitors, live] = await Promise.all([
    hasMonitorsCheckedFrom(sourceId, { registry: deps.registry, limits: deps.limits }),
    (deps.leases ?? createDatabaseLeaseStore()).liveSourceIds(),
  ])
  return { probedMonitors, liveLease: live.has(sourceId) }
}

let watchTimers: Array<ReturnType<typeof setTimeout>> = []

/** Start the watch in this process. Single-database deployments only; a second call does nothing. */
export function startProberCoverageWatch(): void {
  if (watchTimers.length > 0) return
  const sourceId = proberSourceId()
  const watch = createProberCoverageWatch({
    readFacts: () => readProberCoverageFacts({ sourceId }),
    warn: () =>
      log.warn(
        { sourceId },
        'status monitors are not being checked: no process runs uptime checks for this ' +
          'location. This worker has QUACKBACK_PROBER=auto, which runs none. Set ' +
          'QUACKBACK_PROBER=on on one worker, or run a QUACKBACK_ROLE=prober replica.'
      ),
  })
  const first = setTimeout(() => void watch.tick(), FIRST_CHECK_MS)
  const every = setInterval(() => void watch.tick(), COVERAGE_CHECK_MS)
  first.unref?.()
  every.unref?.()
  watchTimers = [first, every]
}

/** Stop the watch, at shutdown. */
export function stopProberCoverageWatch(): void {
  for (const timer of watchTimers) clearTimeout(timer)
  watchTimers = []
}
