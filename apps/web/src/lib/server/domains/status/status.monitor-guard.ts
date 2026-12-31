/**
 * The unattended post guard: whether a monitor's Not posted incident may post
 * with no person (the escalation sweep at `post_at`, Post automatically, a
 * reopen). Pure: the caller gathers the facts, under the monitor's state and
 * downtime row locks for everything read from this database.
 *
 * The checks, in order, each one alone enough to hold the post back:
 *
 * 1. The monitor is still a live, unpaused, visible checked monitor,
 *    `config_revision` is the one the Down was confirmed against, and no
 *    maintenance on it is running (read under the locks).
 * 2. The First Up guard: it has been Up once since it was set up or its check
 *    last changed. A wrong URL, a 401 or a firewall in front of the target
 *    therefore never reaches subscribers.
 * 3. Every source that confirmed the Down is available now: its lease is live
 *    and its breaker is closed, or for a heartbeat, ingest is alive and has
 *    been since the Down was confirmed or for a whole period and grace, or
 *    for an inbound alert, ingest is alive; read at post time.
 * 4. One fresh check, run by the posting process, still fails: a probe; for
 *    a heartbeat, no ping stored since the Down was judged; for an inbound
 *    alert, still alerting (no Up since the Down, and the last Down alert no
 *    older than the monitor's staleness window; older holds it as
 *    `alert_stale`). A Down that ended while its source was not looking is
 *    never announced.
 * 5. The daily auto-post email cap. Over it the incident still posts, without
 *    the email (`email: false`).
 *
 * Anything unknown fails closed: a fresh check that could not run, a check
 * type with no fresh check, a confirming source missing from the registry.
 */
import type { StatusCheckType, StatusPostBlockedReason } from '@/lib/server/db'

/**
 * What one fresh check said: still failing, passing, or not run. `stale`:
 * an inbound alert monitor's last Down alert is too old to trust.
 */
export type FreshCheckOutcome = 'down' | 'up' | 'not_checked' | 'not_verifiable' | 'stale'

export interface PostGuardFacts {
  /** The monitor as it stands now; null when it no longer exists for the team. */
  monitor: {
    checkType: StatusCheckType
    pausedAt: Date | null
    deletedAt: Date | null
    hidden: boolean
    /** Whether this check type has a fresh check the posting process can run. */
    verifiable: boolean
    configRevision: number
    firstUpAt: Date | null
  } | null
  downtime: {
    /** The monitor's `config_revision` when the Down was confirmed. */
    configRevision: number
    confirmingSources: readonly string[]
  }
  /** Whether each source is available now, by id. A source left out is unavailable. */
  sourcesAvailable: Readonly<Record<string, boolean>>
  /** Whether maintenance on the monitor is running now (`isHeldByMaintenance`). */
  inMaintenance: boolean
  /** The fresh check; null before it has run (the cheap checks go first). */
  freshCheck: FreshCheckOutcome | null
  /** Unattended posts that emailed subscribers in the last 24 hours; null before it is counted. */
  autoEmailsToday: number | null
  /** The workspace's daily cap on those emails. */
  emailCap: number
}

export type PostGuardResult =
  { ok: true; email: boolean } | { ok: false; reason: StatusPostBlockedReason }

/**
 * Checks 1 to 3, cheap and local, so the fresh check only runs for a post
 * they allow. The sweep runs them before probing and again, with the probe's
 * outcome, under the locks.
 */
export function checkPostPreconditions(
  facts: Omit<PostGuardFacts, 'freshCheck' | 'autoEmailsToday' | 'emailCap'>
): { ok: true } | { ok: false; reason: StatusPostBlockedReason } {
  const { monitor, downtime } = facts
  // 1. Still the monitor the Down was confirmed for.
  if (!monitor) return { ok: false, reason: 'deleted' }
  if (monitor.deletedAt) return { ok: false, reason: 'deleted' }
  if (monitor.checkType === 'manual') return { ok: false, reason: 'not_monitored' }
  if (monitor.pausedAt) return { ok: false, reason: 'paused' }
  if (monitor.configRevision !== downtime.configRevision) {
    return { ok: false, reason: 'config_changed' }
  }
  if (monitor.hidden) return { ok: false, reason: 'hidden' }
  if (facts.inMaintenance) return { ok: false, reason: 'maintenance' }
  // No fresh check for this type (check 4) means no unattended post at all.
  if (!monitor.verifiable) return { ok: false, reason: 'not_verifiable' }
  // 2. First Up guard.
  if (!monitor.firstUpAt) return { ok: false, reason: 'never_up' }
  // 3. Every confirming source available now. A Down nobody confirmed is not
  // one to post unattended.
  if (downtime.confirmingSources.length === 0) return { ok: false, reason: 'source_unavailable' }
  if (downtime.confirmingSources.some((id) => facts.sourcesAvailable[id] !== true)) {
    return { ok: false, reason: 'source_unavailable' }
  }
  return { ok: true }
}

/** The whole guard: checks 1 to 5. */
export function evaluatePostGuard(facts: PostGuardFacts): PostGuardResult {
  const pre = checkPostPreconditions(facts)
  if (!pre.ok) return pre
  // 4. One fresh check still fails.
  switch (facts.freshCheck) {
    case 'down':
      break
    case 'up':
      return { ok: false, reason: 'check_passed' }
    case 'not_verifiable':
      return { ok: false, reason: 'not_verifiable' }
    case 'stale':
      return { ok: false, reason: 'alert_stale' }
    default:
      return { ok: false, reason: 'not_checked' }
  }
  // 5. The daily email cap: over it, post without the email. Uncounted reads as over.
  const sent = facts.autoEmailsToday
  return { ok: true, email: sent !== null && sent < facts.emailCap }
}

/**
 * Reasons that cannot clear while the downtime stays open: the First Up
 * stamp is only set by an Up, which closes the downtime, and a check type
 * with no fresh check never gains one. The sweep tells the team once and
 * stops retrying them, so a monitor Down since it was set up does not keep
 * its workspace awake. A person can still Post or dismiss it; with no
 * posting time to move, Snooze is refused.
 */
export const LASTING_BLOCK_REASONS: readonly StatusPostBlockedReason[] = [
  'never_up',
  'not_verifiable',
]
