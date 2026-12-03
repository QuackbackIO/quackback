/**
 * The unattended post guard's fresh check (status.monitor-guard.ts check 4),
 * run by the prober, not by the process that posts.
 *
 * ## Why the prober
 *
 * A target may allow only the prober's published egress addresses through
 * its firewall. A check from the worker's address would fail there, and a
 * Down that has ended would read as still Down and post. So the check runs
 * where every other check runs.
 *
 * ## How the sweep asks
 *
 * - **In process**: when this process runs the prober for the confirming
 *   source and holds the live lease on the workspace's shard
 *   (`ProberRuntime.verifyNow`), the check runs at once.
 * - **A handshake on the source's row** otherwise (a separate `prober`
 *   process, or another replica holding the lease). The sweep stamps
 *   `fresh_check_requested_at` and the config revision on the confirming
 *   source's `status_monitor_source_state` row and reads the row until it is
 *   answered. The prober reads its source's open requests every
 *   `FRESH_CHECK_POLL_MS` in each workspace where it holds a failing or Down
 *   verdict (a request is only ever made for a Down), runs the check through
 *   its own check path, and stamps `fresh_check_answered_at` and the outcome.
 *   Both stamps use the database's clock, so the two processes' clocks never
 *   meet. The row lives in the workspace's own database, so a pooled
 *   deployment needs nothing new in the registry database.
 *
 * Postgres LISTEN/NOTIFY is not used: it needs a session connection to each
 * workspace database and never delivers through a transaction pooler
 * (`realtime/pg-listener.ts`), and a prober listening on every workspace it
 * holds is the cost that file warns against.
 *
 * ## When nobody answers
 *
 * No answer within `freshCheckWaitMs` of the monitor's own check timeout
 * (about 45 s at the 10 s default) reads `not_checked`: the post is
 * held back and the team is told ("Could not verify, not posted"); the sweep
 * asks again the next minute. After one source times out, the rest of that
 * sweep tick reads `not_checked` for it at once, so a stopped prober never
 * makes a tick wait out every row.
 */
import type { StatusComponentId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  gt,
  gte,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
  statusMonitorSourceState,
} from '@/lib/server/db'
import { logger } from '@/lib/server/logger'
import { DEFAULT_PROBE_TIMEOUT_MS } from '../monitor/probe-request'
import { CHECK_RETRIES } from './prober-thresholds'

const log = logger.child({ component: 'status-fresh-check' })

/** How often a prober reads its open requests. */
export const FRESH_CHECK_POLL_MS = 3_000
/** Room for the database round trips on both sides. */
const FRESH_CHECK_SLACK_MS = 10_000
/** The longest check timeout a monitor may set (`status-monitor-probe.ts`). */
const MAX_CHECK_TIMEOUT_MS = 30_000

/**
 * How long the sweep waits for the prober's answer before holding the post:
 * the prober's poll, the check with its retries at the monitor's timeout,
 * and some slack. 43 s at the 10 s default.
 */
export function freshCheckWaitMs(checkTimeoutMs: number = DEFAULT_PROBE_TIMEOUT_MS): number {
  return FRESH_CHECK_POLL_MS + (CHECK_RETRIES + 1) * checkTimeoutMs + FRESH_CHECK_SLACK_MS
}

/** The longest any sweep waits; older requests are not answered. */
const LONGEST_WAIT_MS = freshCheckWaitMs(MAX_CHECK_TIMEOUT_MS)
/** How often the sweep reads the row for the answer. */
const ANSWER_POLL_MS = 1_000

export type FreshCheckAnswer = 'up' | 'down' | 'not_checked'

export interface FreshCheckRequest {
  componentId: StatusComponentId
  configRevision: number
  requestedAt: Date
}

// ---- Prober side ---------------------------------------------------------

/** This source's requests not answered yet and not older than the sweep waits. */
export async function pendingFreshChecks(sourceId: string): Promise<FreshCheckRequest[]> {
  const s = statusMonitorSourceState
  const rows = await db
    .select({
      componentId: s.componentId,
      configRevision: s.freshCheckRevision,
      requestedAt: s.freshCheckRequestedAt,
    })
    .from(s)
    .where(
      and(
        eq(s.sourceId, sourceId),
        isNotNull(s.freshCheckRequestedAt),
        or(isNull(s.freshCheckAnsweredAt), lt(s.freshCheckAnsweredAt, s.freshCheckRequestedAt)),
        gt(s.freshCheckRequestedAt, sql`now() - make_interval(secs => ${LONGEST_WAIT_MS / 1000})`)
      )
    )
  return rows.flatMap((r) =>
    r.requestedAt && r.configRevision !== null
      ? [
          {
            componentId: r.componentId,
            configRevision: r.configRevision,
            requestedAt: r.requestedAt,
          },
        ]
      : []
  )
}

/** Answer one request. A newer request on the row since is left for its own answer. */
export async function answerFreshCheck(
  sourceId: string,
  request: FreshCheckRequest,
  outcome: FreshCheckAnswer
): Promise<void> {
  const s = statusMonitorSourceState
  await db
    .update(s)
    .set({
      freshCheckAnsweredAt: sql`date_trunc('milliseconds', now())`,
      freshCheckOutcome: outcome,
    })
    .where(
      and(
        eq(s.componentId, request.componentId),
        eq(s.sourceId, sourceId),
        eq(s.freshCheckRequestedAt, request.requestedAt)
      )
    )
}

// ---- Sweep side ----------------------------------------------------------

/** Stamp a request on the source's row; null when the source has no row for the monitor. */
export async function requestFreshCheck(
  componentId: StatusComponentId,
  sourceId: string,
  configRevision: number
): Promise<Date | null> {
  const s = statusMonitorSourceState
  const [row] = await db
    .update(s)
    .set({
      // Whole milliseconds, so the answer can name the request exactly.
      freshCheckRequestedAt: sql`date_trunc('milliseconds', now())`,
      freshCheckRevision: configRevision,
      freshCheckAnsweredAt: null,
      freshCheckOutcome: null,
    })
    .where(and(eq(s.componentId, componentId), eq(s.sourceId, sourceId)))
    .returning({ requestedAt: s.freshCheckRequestedAt })
  return row?.requestedAt ?? null
}

/**
 * The answer to a request made at `requestedAt` or later for this revision,
 * or null while there is none. Another sweep asking again since is answered
 * by the same check.
 */
export async function readFreshCheckAnswer(
  componentId: StatusComponentId,
  sourceId: string,
  configRevision: number,
  requestedAt: Date
): Promise<FreshCheckAnswer | null> {
  const s = statusMonitorSourceState
  const [row] = await db
    .select({ outcome: s.freshCheckOutcome })
    .from(s)
    .where(
      and(
        eq(s.componentId, componentId),
        eq(s.sourceId, sourceId),
        eq(s.freshCheckRevision, configRevision),
        isNotNull(s.freshCheckAnsweredAt),
        sql`${s.freshCheckAnsweredAt} >= ${s.freshCheckRequestedAt}`,
        gte(s.freshCheckRequestedAt, requestedAt)
      )
    )
  return row?.outcome ?? null
}

export interface FreshCheckDeps {
  /**
   * Run the check in this process when it holds the live lease for the
   * workspace; null when it does not (`prober/index.ts`).
   */
  inProcess?: (
    workspaceKey: string,
    componentId: StatusComponentId,
    configRevision: number,
    sourceId: string
  ) => Promise<FreshCheckAnswer | null>
  timeoutMs?: number
  pollMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Ask a source's prober for one fresh check of a monitor and wait for the
 * answer: in process when this process is that source's prober and holds
 * the workspace, through the source's row otherwise. `timed_out` when no
 * answer came in time; the guard reads it as `not_checked`.
 */
export async function askProber(
  input: {
    workspaceKey: string
    componentId: StatusComponentId
    configRevision: number
    sourceId: string
    /** The monitor's check timeout; the default when it sets none. */
    checkTimeoutMs?: number
  },
  deps: FreshCheckDeps = {}
): Promise<FreshCheckAnswer | 'timed_out'> {
  const local = await deps.inProcess?.(
    input.workspaceKey,
    input.componentId,
    input.configRevision,
    input.sourceId
  )
  if (local) return local

  const timeoutMs = deps.timeoutMs ?? freshCheckWaitMs(input.checkTimeoutMs)
  const pollMs = deps.pollMs ?? ANSWER_POLL_MS
  const sleep = deps.sleep ?? sleepFor
  const now = deps.now ?? Date.now
  const requestedAt = await requestFreshCheck(
    input.componentId,
    input.sourceId,
    input.configRevision
  )
  if (!requestedAt) return 'not_checked'
  const until = now() + timeoutMs
  while (now() < until) {
    await sleep(pollMs)
    const answer = await readFreshCheckAnswer(
      input.componentId,
      input.sourceId,
      input.configRevision,
      requestedAt
    )
    if (answer) return answer
  }
  log.warn(
    { componentId: input.componentId, sourceId: input.sourceId },
    'the prober did not answer a fresh check in time; holding the post'
  )
  return 'timed_out'
}
