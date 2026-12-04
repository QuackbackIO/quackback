/**
 * Heartbeat monitors: a job pings its URL at least once a period, and the
 * monitor is Down when no ping arrives within the period plus the grace
 * period.
 *
 * - **Pings** (`acceptHeartbeatPing`, web): a malformed token is refused
 *   before any read, and so is a token whose hash is not in this process's
 *   set of push tokens (`status.push-tokens.ts`), which bounds the reads
 *   guesses cause whatever addresses send them; a token the set cannot rule
 *   out yet is answered `limited`, never `unknown`. A client that sends many
 *   tokens naming no monitor is answered `limited` (`UnknownTokenLimiter`),
 *   which only misses spend. Each known token is throttled in this process to
 *   one write per `PING_THROTTLE_MS`, below any allowed period, and a
 *   throttled ping is still answered as accepted. An accepted ping is one row update
 *   (`last_ping_at`). A ping to a monitor that is not Up (Pending since it
 *   was set up or reset, or Down), or to one whose miss maintenance held back,
 *   also records an Up verdict from the heartbeat source, so the first ping
 *   brings a new monitor Up, a late one recovers it, and a held miss never
 *   opens a Down once the hold lifts. A paused monitor's pings are stored and
 *   nothing else.
 * - **Misses** (`runHeartbeatSweep`, worker, `status-heartbeat-sweep`): a
 *   monitor is missed when `last_ping_at + period + grace` has passed. The
 *   Down is confirmed only when ingest (`status.ingest-liveness.ts`) was
 *   alive across that whole window; if it was not, the window starts again
 *   when ingest came back, and the miss is held and logged. A Down carries
 *   the `last_ping_at` it was judged on, so a ping that lands first makes it
 *   stale. A monitor that has never pinged since it was set up, reset or
 *   resumed has no `last_ping_at` and stays Pending; a paused or Down one is
 *   skipped.
 * - **Posting**: a heartbeat's Not posted incident posts with no person only
 *   when ingest was alive to receive a ping (`ingestCoversDown`, its push
 *   source's availability) and, under the monitor's state row lock, no ping
 *   has been stored since the Down was judged (`heartbeatFreshCheck`).
 * - **Tokens** (`issueHeartbeatToken`): issued when a monitor becomes a
 *   heartbeat and on rotate, and returned once as the ping URL.
 */
import type { StatusComponentId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  isNotNull,
  isNull,
  ne,
  statusComponents,
  statusMonitorState,
  type Transaction,
} from '@/lib/server/db'
import { getBaseUrl } from '@/lib/server/config'
import { logger } from '@/lib/server/logger'
import { ROOT_CAUSE_MESSAGES } from '@/lib/shared/status-root-cause'
import { componentReadFilter } from '@/lib/server/policy/status'
import { getCurrentWorkspace } from '@/lib/server/workspaces/workspace-context'
import { NotFoundError } from '@/lib/shared/errors'
import {
  HEARTBEAT_PING_PATH,
  generateHeartbeatToken,
  parseHeartbeatToken,
} from './monitor/heartbeat-token'
import { UnknownTokenLimiter } from './monitor/inbound-alert'
import { ingestLiveness, type IngestLivenessStore } from './status.ingest-liveness'
import { lockMonitorState, recordSourceVerdict } from './status.monitor'
import { __resetPushTokensForTests, checkPushToken, rememberPushToken } from './status.push-tokens'
import { heartbeatGraceSeconds } from './status.monitor-config'
import type { FreshCheckOutcome } from './status.monitor-guard'
import { HEARTBEAT_EPOCH, HEARTBEAT_SOURCE_ID } from './status.monitor-sources'

const log = logger.child({ component: 'status-heartbeat' })

/** One write per token per this long; pings in between are answered and not stored. */
export const PING_THROTTLE_MS = 10_000
/** The most tokens the throttle remembers; the oldest are forgotten first. */
const THROTTLE_MAX_ENTRIES = 10_000

/** What the root cause of a missed heartbeat says. */
export const HEARTBEAT_MISSED_ROOT_CAUSE = ROOT_CAUSE_MESSAGES.heartbeatMissed.defaultMessage

/**
 * Recent pings of tokens that named a heartbeat monitor, by workspace and
 * token hash: until when the token is throttled. Only known tokens are kept,
 * so guesses never push a real token out.
 */
const recentPings = new Map<string, number>()
const unknownTokens = new UnknownTokenLimiter()

function remember(key: string, until: number): void {
  recentPings.delete(key)
  recentPings.set(key, until)
  if (recentPings.size <= THROTTLE_MAX_ENTRIES) return
  for (const [oldest] of recentPings) {
    recentPings.delete(oldest)
    if (recentPings.size <= THROTTLE_MAX_ENTRIES) break
  }
}

/** Test seam: forget every throttled token. */
export function __resetHeartbeatThrottleForTests(): void {
  recentPings.clear()
  unknownTokens.clear()
  __resetPushTokensForTests()
}

export function heartbeatPingUrl(token: string): string {
  return `${getBaseUrl()}${HEARTBEAT_PING_PATH}${token}`
}

/** Push-source availability while ingest is alive. */
const PUSH_ALIVE = { [HEARTBEAT_SOURCE_ID]: { kind: 'push', ingestAlive: true } } as const

function workspaceKey(): string | null {
  return getCurrentWorkspace()?.workspaceKey ?? null
}

export type HeartbeatPingOutcome = 'accepted' | 'throttled' | 'unknown' | 'limited'

/**
 * Accept one ping. `unknown` covers a malformed token, a token that names no
 * live heartbeat monitor, and a rotated-out one; the caller answers all three
 * alike. `limited` (try again shortly): a token that names no monitor, from a
 * client that has sent too many of those lately, or a token not in this
 * process's set that it cannot read again yet (`unsure`), so a token issued
 * by another process a moment ago is never answered `unknown`.
 */
export async function acceptHeartbeatPing(
  rawToken: string,
  now: Date = new Date(),
  /** The sender's address, as the rate limiter reads it. */
  clientIp = 'unknown'
): Promise<HeartbeatPingOutcome> {
  const parsed = parseHeartbeatToken(rawToken)
  if (!parsed) return 'unknown'

  const key = `${workspaceKey() ?? ''}:${parsed.hash}`
  const recent = recentPings.get(key)
  if (recent !== undefined && recent > now.getTime()) return 'throttled'
  const miss = (): HeartbeatPingOutcome =>
    unknownTokens.miss(clientIp, now.getTime()) ? 'unknown' : 'limited'
  const answer = await checkPushToken(parsed.hash, now.getTime())
  if (answer === 'unsure') return 'limited'
  if (answer === 'unknown') return miss()

  const [row] = await db
    .update(statusMonitorState)
    .set({ lastPingAt: now })
    .from(statusComponents)
    .where(
      and(
        eq(statusMonitorState.componentId, parsed.componentId),
        eq(statusMonitorState.heartbeatTokenHash, parsed.hash),
        eq(statusComponents.id, statusMonitorState.componentId),
        eq(statusComponents.checkType, 'heartbeat'),
        componentReadFilter('team')
      )
    )
    .returning({
      state: statusMonitorState.state,
      maintenanceHeldAt: statusMonitorState.maintenanceHeldAt,
      configRevision: statusComponents.configRevision,
      pausedAt: statusComponents.pausedAt,
    })
  if (!row) return miss()
  remember(key, now.getTime() + PING_THROTTLE_MS)

  // A miss maintenance held back leaves the monitor Up with a stored Down
  // verdict, so the ping records the Up that clears it: otherwise the hold's
  // release would open a Down from the stale verdict. The row lock the update
  // takes orders this read after any sweep that marked the hold.
  if ((row.state !== 'up' || row.maintenanceHeldAt) && !row.pausedAt) {
    try {
      await recordSourceVerdict({
        workspace: workspaceKey(),
        componentId: parsed.componentId,
        sourceId: HEARTBEAT_SOURCE_ID,
        verdict: 'up',
        epoch: HEARTBEAT_EPOCH,
        configRevision: row.configRevision,
        observedAt: now,
        firstFailedAt: null,
        rootCause: null,
        sample: null,
        // This ping reached us, so ingest is alive.
        availability: PUSH_ALIVE,
      })
    } catch (err) {
      // The ping is stored; the next one past the throttle tries the Up again.
      recentPings.delete(key)
      throw err
    }
  }
  return 'accepted'
}

interface HeartbeatCandidate {
  componentId: StatusComponentId
  lastPingAt: Date
  intervalSeconds: number | null
  checkConfig: Record<string, unknown> | null
  configRevision: number
}

/** Live, unpaused heartbeat monitors that have pinged and are not Down. */
async function loadHeartbeatCandidates(): Promise<HeartbeatCandidate[]> {
  const rows = await db
    .select({
      componentId: statusComponents.id,
      lastPingAt: statusMonitorState.lastPingAt,
      intervalSeconds: statusComponents.intervalSeconds,
      checkConfig: statusComponents.checkConfig,
      configRevision: statusComponents.configRevision,
    })
    .from(statusComponents)
    .innerJoin(statusMonitorState, eq(statusMonitorState.componentId, statusComponents.id))
    .where(
      and(
        eq(statusComponents.checkType, 'heartbeat'),
        isNull(statusComponents.pausedAt),
        componentReadFilter('team'),
        isNotNull(statusMonitorState.lastPingAt),
        ne(statusMonitorState.state, 'down')
      )
    )
  return rows.filter((r): r is HeartbeatCandidate => r.lastPingAt !== null)
}

type HeartbeatWindow = Pick<HeartbeatCandidate, 'intervalSeconds' | 'checkConfig'>

/** The period plus the grace period, in ms. */
function windowMs(c: HeartbeatWindow): number {
  return ((c.intervalSeconds ?? 0) + heartbeatGraceSeconds(c)) * 1000
}

/** When the period and grace after the monitor's last ping run out. */
function lateAt(c: HeartbeatCandidate): number {
  return c.lastPingAt.getTime() + windowMs(c)
}

/**
 * When a miss is confirmed: the period and grace after the last ping, or
 * after ingest came back when that is later. Never while ingest is not alive.
 */
function confirmAt(c: HeartbeatCandidate, aliveSince: Date | null): number {
  if (!aliveSince) return Infinity
  return Math.max(c.lastPingAt.getTime(), aliveSince.getTime()) + windowMs(c)
}

/**
 * The next instant the sweep has work, or null when no heartbeat can be
 * missed. While ingest is not alive that is the plain miss, so the sweep
 * runs and logs each one it holds.
 */
export async function nextHeartbeatMissAt(
  now: Date = new Date(),
  liveness: IngestLivenessStore = ingestLiveness()
): Promise<Date | null> {
  const candidates = await loadHeartbeatCandidates()
  if (candidates.length === 0) return null
  const aliveSince = await liveness.aliveSince(now)
  return new Date(
    Math.min(...candidates.map((c) => (aliveSince ? confirmAt(c, aliveSince) : lateAt(c))))
  )
}

/**
 * Whether ingest could have received a ping for a heartbeat's open Down, so
 * its silence can be trusted at post time: alive now, and alive since before
 * the Down was confirmed or for a whole period and grace before `now`. The
 * unattended post guard reads this as the push source's availability, so an
 * ingest outage holds the post as an unavailable source until it is
 * trusted again.
 */
export function ingestCoversDown(args: {
  monitor: HeartbeatWindow
  /** When the Down was confirmed. */
  confirmedAt: Date
  ingestAliveSince: Date | null
  now: Date
}): boolean {
  const { monitor, confirmedAt, ingestAliveSince, now } = args
  if (!ingestAliveSince) return false
  const aliveSince = ingestAliveSince.getTime()
  return aliveSince <= confirmedAt.getTime() || aliveSince + windowMs(monitor) <= now.getTime()
}

/**
 * The unattended post guard's fresh check for a heartbeat's open Down, from
 * `last_ping_at` read under the monitor's state row lock (a ping takes that
 * lock to be stored, so none lands while it runs):
 *
 * - `up`: a ping was stored after the Down was judged (`lastPingAt` is no
 *   longer a whole period and grace before the Down was confirmed), or the
 *   period and grace after it have not run out at `now`.
 * - `down`: still missed.
 * - `not_checked`: no ping to judge on (the monitor was reset).
 */
export function heartbeatFreshCheck(args: {
  monitor: HeartbeatWindow
  lastPingAt: Date | null
  /** When the Down was confirmed. */
  confirmedAt: Date
  now: Date
}): FreshCheckOutcome {
  const { monitor, lastPingAt, confirmedAt, now } = args
  if (!lastPingAt) return 'not_checked'
  const missedAt = lastPingAt.getTime() + windowMs(monitor)
  return missedAt > confirmedAt.getTime() || missedAt > now.getTime() ? 'up' : 'down'
}

export interface HeartbeatSweepResult {
  down: number
  held: number
}

/** Confirm Down for every heartbeat missed by `now`, unless ingest was down in its window. */
export async function runHeartbeatSweep(
  now: Date = new Date(),
  liveness: IngestLivenessStore = ingestLiveness()
): Promise<HeartbeatSweepResult> {
  const missed = (await loadHeartbeatCandidates()).filter((c) => lateAt(c) <= now.getTime())
  if (missed.length === 0) return { down: 0, held: 0 }
  const aliveSince = await liveness.aliveSince(now)

  let down = 0
  let held = 0
  for (const c of missed) {
    if (confirmAt(c, aliveSince) > now.getTime()) {
      held++
      continue
    }
    const result = await recordSourceVerdict({
      workspace: workspaceKey(),
      componentId: c.componentId,
      sourceId: HEARTBEAT_SOURCE_ID,
      verdict: 'down',
      epoch: HEARTBEAT_EPOCH,
      configRevision: c.configRevision,
      observedAt: now,
      // The first failure is the ping that did not come.
      firstFailedAt: new Date(c.lastPingAt.getTime() + (c.intervalSeconds ?? 0) * 1000),
      rootCause: HEARTBEAT_MISSED_ROOT_CAUSE,
      sample: null,
      availability: PUSH_ALIVE,
      lastPingAt: c.lastPingAt,
    })
    if (result.written && result.transition === 'down') down++
  }
  if (held > 0) {
    log.warn(
      { workspace: workspaceKey(), held, ingestAliveSince: aliveSince?.toISOString() ?? null },
      aliveSince
        ? 'heartbeat misses held: ingest restarted inside their window'
        : 'heartbeat misses held: ingest is not alive'
    )
  }
  return { down, held }
}

/**
 * Issue a new ping token for a heartbeat monitor on the caller's
 * transaction, replacing any old one, and return it. Takes the monitor's
 * state row lock (first in the monitor lock order). The caller passes the
 * token to `rememberPushToken` once the transaction commits.
 */
export async function issueHeartbeatToken(
  tx: Transaction,
  componentId: StatusComponentId
): Promise<string> {
  await lockMonitorState(tx, componentId)
  const { token, hash } = generateHeartbeatToken(componentId)
  await tx
    .update(statusMonitorState)
    .set({ heartbeatTokenHash: hash, updatedAt: new Date() })
    .where(eq(statusMonitorState.componentId, componentId))
  return token
}

/** Forget a monitor's ping token, on the caller's transaction (it is no longer a heartbeat). */
export async function clearHeartbeatToken(
  tx: Transaction,
  componentId: StatusComponentId
): Promise<void> {
  await tx
    .update(statusMonitorState)
    .set({ heartbeatTokenHash: null, updatedAt: new Date() })
    .where(eq(statusMonitorState.componentId, componentId))
}

/**
 * Rotate a heartbeat monitor's ping URL: the old one stops working at once
 * (a process that stored a ping for it in the last `PING_THROTTLE_MS` may
 * still answer it, storing nothing). Returns the new URL, shown once.
 */
export async function rotateHeartbeatPingUrl(
  componentId: StatusComponentId
): Promise<{ pingUrl: string }> {
  const token = await db.transaction(async (tx) => {
    await lockMonitorState(tx, componentId)
    const [component] = await tx
      .select({ checkType: statusComponents.checkType })
      .from(statusComponents)
      .where(and(eq(statusComponents.id, componentId), componentReadFilter('team')))
    if (!component || component.checkType !== 'heartbeat') {
      throw new NotFoundError(
        'STATUS_COMPONENT_NOT_FOUND',
        `Heartbeat monitor ${componentId} not found`
      )
    }
    return issueHeartbeatToken(tx, componentId)
  })
  rememberPushToken(token)
  return { pingUrl: heartbeatPingUrl(token) }
}
