/**
 * Says so in the logs when checked monitors exist and no process checks them.
 *
 * A `worker` on `QUACKBACK_PROBER=auto` runs no checks, so a web + worker
 * split with no `prober` replica leaves every HTTP, Keyword, Port and DNS
 * monitor Pending, with no error anywhere. Such a worker
 * (`shouldWatchProberCoverage`) runs this watch: every few minutes it reads
 * whether a checked monitor exists and whether any prober holds a live lease,
 * and warns when the answer is "monitors, no prober" on two reads in a row.
 * One read is not enough: a lease changes hands within 30 seconds, and a
 * prober claims one a little after the first monitor is saved.
 *
 * Heartbeat and manual monitors need no prober, so they never count.
 */
import { logger } from '@/lib/server/logger'
import { canUseCheckedMonitors } from '@/lib/server/domains/settings/tier-enforce'
import { hasProbedMonitors } from './prober-assignments'
import { createDatabaseLeaseStore } from './prober-lease'

const log = logger.child({ component: 'status-prober' })

/** How often the watch reads. */
export const COVERAGE_CHECK_MS = 5 * 60_000
/** The first read, after the process has settled. */
const FIRST_CHECK_MS = 60_000
/** While the gap lasts, warn again every this many reads (about an hour). */
const REPEAT_EVERY = 12

export interface ProberCoverageFacts {
  /** A live, unpaused HTTP, Keyword, Port or DNS monitor exists, and the plan allows them. */
  probedMonitors: boolean
  /** Some prober holds a live lease. */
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

export async function readProberCoverageFacts(): Promise<ProberCoverageFacts> {
  if (!(await canUseCheckedMonitors())) return { probedMonitors: false, liveLease: false }
  const [probedMonitors, live] = await Promise.all([
    hasProbedMonitors(),
    createDatabaseLeaseStore().liveSourceIds(),
  ])
  return { probedMonitors, liveLease: live.size > 0 }
}

/** Start the watch in this process. Single-database deployments only. */
export function startProberCoverageWatch(): void {
  const watch = createProberCoverageWatch({
    readFacts: readProberCoverageFacts,
    warn: () =>
      log.warn(
        'status monitors are not being checked: no process runs uptime checks. This worker ' +
          'has QUACKBACK_PROBER=auto, which runs none. Set QUACKBACK_PROBER=on on one worker, ' +
          'or run a QUACKBACK_ROLE=prober replica.'
      ),
  })
  setTimeout(() => void watch.tick(), FIRST_CHECK_MS).unref()
  setInterval(() => void watch.tick(), COVERAGE_CHECK_MS).unref()
}
