/**
 * Which pooled workspaces are worth running background work for.
 *
 * ## The problem
 *
 * The job worker ran a poll loop for every active registry workspace — a scope
 * open, a schedule tick and a `job_queue` claim every few seconds, plus a dozen
 * cron enqueues an hour, plus every fleet sweep (`runFleetPass`) opening every
 * database twice an hour — so a workspace nobody had visited in weeks cost the
 * same as one in daily use. In a pooled fleet, where most trials go quiet after
 * signup, that idle majority is most of the primary's connection churn and hot
 * page cache.
 *
 * ## The rule
 *
 * A workspace is **dormant** when no HTTP request has reached it for
 * `config.workspaceDormantAfterHours` (default seven days). Dormant workspaces
 * get no job loop and are skipped by fleet passes. The next request wakes them:
 * the request path stamps `cp_workspace_activity`, the worker's next refresh
 * (≤ 60s) sees the stamp and starts the loop again.
 *
 * Idle is decided by *requests*, not by pool usage, because the worker's own
 * loop keeps a pool warm — measuring that would keep every workspace awake
 * forever. Health probes never reach the request hook (`request-scope.ts`
 * `FLEET_PATHS`), so the platform's probing cannot wake anything either.
 *
 * Not every request counts. A wildcard domain is crawled continuously —
 * `GET /.env` scanners, anonymous `GET /` — and that traffic reaches parked
 * workspaces within minutes, so "any request" would re-wake the whole fleet in
 * days. A request is evidence of use (`isActivitySignal`) when it is a mutation, or
 * when it carries a session cookie or bearer token. An anonymous GET is not;
 * the portal still serves it (the request path is untouched), and if the
 * visitor then posts or votes, that POST wakes the loop within a minute — the
 * job it enqueues waits at most that long, which is the existing loop cadence.
 *
 * ## What idleness is not allowed to skip
 *
 * "Nobody visited" is not the same as "nothing to do". A workspace can be idle
 * with a delayed job in its queue (a hook retry, a scheduled publish) or a
 * clock-driven deadline (a snoozed conversation, an SLA due-at). Those are the
 * two things the database already knows how to report — `earliestPendingJobAt`
 * and `earliestWorkspaceDeadline` — so the worker asks both before it parks a
 * loop. Work due within one refresh pass keeps the loop awake; later work is
 * recorded as the instant the worker wakes the workspace for, so a workspace
 * with a refresh days away parks now and wakes in time. That check needs the
 * workspace's own database, so it lives in the worker (`worker.ts`), and the
 * result is published here (`hasStandingWork`) so a fleet pass in the same
 * process honours the same exception.
 *
 * ## Where the stamp lives
 *
 * `cp_workspace_activity` is a control-plane table (CP migration 0089) written
 * by this app from the request path, on the same footing as
 * `cp_workspace_schema_state`. It has to be shared storage rather than process
 * memory: the web replica sees the requests and the worker replica owns the
 * loops. Writes are throttled to one per workspace per `STAMP_INTERVAL_MS`, so
 * a busy workspace costs one tiny control-plane UPDATE every five minutes and a
 * quiet one costs nothing.
 *
 * The write is best-effort and bounded twice: a `statement_timeout` set inside
 * its own transaction, and a client-side deadline, so a slow or unreachable
 * control database costs a skipped stamp (retried on the next request), never a
 * held connection or a waiting request.
 */
import { config } from '@/lib/server/config'
import { logger } from '@/lib/server/logger'
import { getControlSql } from './registry'

const log = logger.child({ component: 'workspace-activity' })

/** Minimum gap between two activity stamps for the same workspace. */
export const STAMP_INTERVAL_MS = 5 * 60_000

/** Server-side bound on the stamp's write. */
const STAMP_STATEMENT_TIMEOUT_MS = 2_000
/** Client-side bound on the whole stamp, connect included. */
const STAMP_DEADLINE_MS = 5_000
/**
 * After a failed stamp, how long before the same workspace tries again. Long
 * enough that a stalled control database gets one attempt per workspace a
 * minute, not one per request.
 */
export const STAMP_RETRY_MS = 60_000

const lastStampedAt = new Map<string, number>()

/** Workspaces the worker found idle but kept awake for pending or deadline work. */
const standingWork = new Set<string>()

/** Workspaces the worker has parked. Read for status; the decision is the worker's. */
const dormant = new Set<string>()

/**
 * Is a workspace with this last-activity stamp past the dormancy threshold?
 *
 * Null (no stamp) is *active*: the row is missing for a workspace the control
 * plane minted before the table existed and the migration backfill missed, or
 * the table is not there yet. Both are "unknown", and unknown must not park a
 * workspace that may have real users.
 */
export function isPastDormancyThreshold(
  lastActiveAt: Date | null,
  now = Date.now(),
  thresholdHours = config.workspaceDormantAfterHours
): boolean {
  if (thresholdHours <= 0) return false
  if (lastActiveAt === null) return false
  const ms = lastActiveAt.getTime()
  if (Number.isNaN(ms)) return false
  return now - ms > thresholdHours * 3_600_000
}

/** Same marker `auth-helpers.ts` `hasAuthCredentials` uses; matched by substring. */
const SESSION_COOKIE_MARKER = 'better-auth.session_token'

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * POSTs that are not someone using the workspace.
 *
 * - `/api/track`: the anonymous page-view beacon, which every portal and
 *   widget page view sends. It is an anonymous read in all but method, which
 *   this rule otherwise ignores, and it only inserts a page-view row.
 * - `/api/internal/billing-projection`: the control plane pushing the plan,
 *   which it does for every workspace at once. The plan limits work it can
 *   start runs on the clock, and a parked workspace is woken for that
 *   (`plan-limits.deadline.ts`); the write asks the worker to look again when
 *   it moves that clock (`billing-projection.write.ts`).
 *
 * The identity push still counts: a custom domain it reports can change what
 * the plan limits count, and nothing but the wake it causes runs detection.
 */
const NOT_ACTIVITY_PATHS = new Set(['/api/track', '/api/internal/billing-projection'])

function pathOf(url: string | undefined): string | null {
  if (!url) return null
  try {
    return new URL(url, 'http://x').pathname.replace(/\/$/, '') || '/'
  } catch {
    return null
  }
}

/**
 * Does this request count as someone using the workspace?
 *
 * Mutations do, except the page-view beacon and the billing push. Reads do only when a session
 * cookie or bearer token identifies a caller — an anonymous read is what
 * crawlers and scanners send.
 */
export function isActivitySignal(request: {
  method: string
  url?: string
  headers: { get(name: string): string | null }
}): boolean {
  const path = pathOf(request.url)
  if (path !== null && NOT_ACTIVITY_PATHS.has(path)) return false
  if (!READ_METHODS.has(request.method.toUpperCase())) return true
  if ((request.headers.get('cookie') ?? '').includes(SESSION_COOKIE_MARKER)) return true
  return (request.headers.get('authorization') ?? '').startsWith('Bearer ')
}

/**
 * Record that a request reached this workspace. Fire-and-forget: the request
 * must never wait on, or fail because of, the control plane.
 *
 * Returns the write promise (resolved on skip) so tests can await it.
 */
export function noteWorkspaceActivity(workspaceKey: string, now = Date.now()): Promise<void> {
  // Everything — config, throttle, the write — sits behind one async boundary so
  // that nothing here can throw into the request path synchronously.
  return stampIfDue(workspaceKey, now).catch((err: unknown) => {
    // Try again in a minute rather than in five, and not on the next request.
    lastStampedAt.set(workspaceKey, now - STAMP_INTERVAL_MS + STAMP_RETRY_MS)
    log.warn(
      { err, workspaceKey },
      'could not stamp workspace activity; the worker may park this workspace as dormant'
    )
  })
}

async function stampIfDue(workspaceKey: string, now: number): Promise<void> {
  if (!config.isPooledTenancy) return
  const last = lastStampedAt.get(workspaceKey)
  if (last !== undefined && now - last < STAMP_INTERVAL_MS) return
  lastStampedAt.set(workspaceKey, now)
  await stamp(workspaceKey)
}

async function stamp(workspaceKey: string): Promise<void> {
  // Returned as an array, the two statements are pipelined: sent together, not
  // one after the other's reply. The timeout still applies to the write, which
  // runs after it on the same connection.
  const write = getControlSql().begin((tx) => [
    tx.unsafe(`SET LOCAL statement_timeout = ${STAMP_STATEMENT_TIMEOUT_MS}`),
    tx.unsafe(
      `INSERT INTO cp_workspace_activity (workspace_key, last_active_at)
       VALUES ($1, now())
       ON CONFLICT (workspace_key) DO UPDATE SET last_active_at = now()`,
      [workspaceKey]
    ),
  ])
  // A late rejection after the deadline won must not surface as unhandled.
  write.catch(() => {})
  let deadline: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      write,
      new Promise<never>((_, reject) => {
        deadline = setTimeout(
          () => reject(new Error(`activity stamp did not finish within ${STAMP_DEADLINE_MS}ms`)),
          STAMP_DEADLINE_MS
        )
      }),
    ])
  } finally {
    clearTimeout(deadline)
  }
}

export function markStandingWork(workspaceKey: string, has: boolean): void {
  if (has) standingWork.add(workspaceKey)
  else standingWork.delete(workspaceKey)
}

export function hasStandingWork(workspaceKey: string): boolean {
  return standingWork.has(workspaceKey)
}

export function markDormant(workspaceKey: string, is: boolean): void {
  if (is) dormant.add(workspaceKey)
  else dormant.delete(workspaceKey)
}

export function isMarkedDormant(workspaceKey: string): boolean {
  return dormant.has(workspaceKey)
}

export function dormantCount(): number {
  return dormant.size
}

export function listDormantWorkspaces(): string[] {
  return [...dormant]
}

/**
 * Should a fleet pass skip this workspace right now?
 *
 * Past the threshold and not kept awake for standing work. A pass in a process
 * without a job worker (the one-shot `QUACKBACK_CRON_JOB` entry point) has an
 * empty standing-work set and skips every idle workspace, which is the
 * conservative reading of "nobody asked for this".
 */
export function shouldSkipForDormancy(
  workspace: { workspaceKey: string; lastActiveAt: Date | null },
  now = Date.now()
): boolean {
  if (!isPastDormancyThreshold(workspace.lastActiveAt, now)) return false
  return !hasStandingWork(workspace.workspaceKey)
}

/** Forget every dormancy decision. The worker calls this when it stops owning loops. */
export function resetDormancyMarks(): void {
  standingWork.clear()
  dormant.clear()
}

/** Test seam. */
export function __resetWorkspaceActivityForTests(): void {
  lastStampedAt.clear()
  resetDormancyMarks()
}
