/**
 * What the escalation sweep shares between posting one monitor's incident
 * (status.monitor-escalation.ts) and a group's (status.monitor-group-escalation.ts):
 * its seams, the guard's view of a monitor, the daily auto-post email cap and
 * flap damping.
 */
import type { StatusComponentId, StatusGroupDraftId, StatusMonitorDowntimeId } from '@quackback/ids'
import {
  and,
  eq,
  events,
  gte,
  isNull,
  sql,
  statusComponents,
  statusMonitorDowntimes,
  type Transaction,
} from '@/lib/server/db'
import { emit } from '@/lib/server/events/emit'
import { statusMonitorFlapDamped } from '@/lib/server/events/catalogue'
import { logger } from '@/lib/server/logger'
import { getStatusSettings } from '@/lib/server/domains/settings/settings.status'
import type { PostGuardFacts } from './status.monitor-guard'
import type { GuardFactDeps } from './status.monitor-guard-facts'
import type { ComponentRow } from './status.monitor-locks'
import { PROBED_CHECK_TYPES } from './prober/prober-assignments'

const log = logger.child({ component: 'status-escalation' })

const MINUTE_MS = 60_000
/** Flap damping: this many unattended posts for one monitor in the window switch it to Confirm first. */
export const FLAP_AUTO_POSTS = 3
export const FLAP_WINDOW_MS = 60 * MINUTE_MS
/** The window the auto-post email cap counts over. */
export const EMAIL_CAP_WINDOW_MS = 24 * 60 * MINUTE_MS
/**
 * Check types the posting process has a fresh check for: a probe, a
 * heartbeat's last ping, or an inbound alert monitor's last alert.
 */
const VERIFIABLE_CHECK_TYPES: readonly string[] = [...PROBED_CHECK_TYPES, 'heartbeat', 'inbound']

/** Whether the posting process has a fresh check for a monitor of this check type. */
export function hasFreshCheck(checkType: string): boolean {
  return VERIFIABLE_CHECK_TYPES.includes(checkType)
}

/** A workflow retry can only post the Down and draft that started the run. */
export interface PostRetry {
  id: StatusMonitorDowntimeId
  componentId: StatusComponentId
  confirmedAt: Date
  groupDraftId?: StatusGroupDraftId
}

/** What the sweep needs besides this database: sources, leases, ingest, the fresh check, the cap. */
export interface EscalationDeps extends GuardFactDeps {
  /** The workspace's daily auto-post email cap. */
  emailCap?: () => Promise<number>
  /** Due rows worked on at once; default `SWEEP_CONCURRENCY`. */
  concurrency?: number
  /** False: post without the email, as a caller that asked for none. */
  allowEmail?: boolean
  retryPost?: PostRetry
}

/**
 * - `posted`: it posted.
 * - `blocked`: the guard held it back.
 * - `rescheduled`: a hold on its sources cleared, and it was given a new
 *   posting time instead of posting at once.
 * - `skipped`: not due when looked at under the lock; a later tick decides.
 */
export type AutoPostOutcome = 'posted' | 'blocked' | 'rescheduled' | 'skipped'

export function guardMonitor(monitor: ComponentRow): NonNullable<PostGuardFacts['monitor']> {
  return {
    checkType: monitor.checkType,
    pausedAt: monitor.pausedAt,
    deletedAt: monitor.deletedAt,
    hidden: monitor.visibility === 'hidden',
    verifiable: hasFreshCheck(monitor.checkType),
    configRevision: monitor.configRevision,
    firstUpAt: monitor.firstUpAt,
  }
}

export async function readEmailCap(deps: EscalationDeps): Promise<number> {
  try {
    return await (deps.emailCap ?? (async () => (await getStatusSettings()).autoPostEmailsPerDay))()
  } catch (err) {
    // Unknown reads as no room: the post still goes out, without the email.
    log.warn({ err }, 'could not read the auto-post email cap; posting without email')
    return 0
  }
}

/** Unattended posts since `since` (epoch ms), all of them or only those that emailed, for one monitor or all. */
export async function countAutoPosts(
  tx: Transaction,
  filter: { since: number; emailed?: boolean; componentId?: StatusComponentId }
): Promise<number> {
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(statusMonitorDowntimes)
    .where(
      and(
        isNull(statusMonitorDowntimes.postedBy),
        gte(statusMonitorDowntimes.postedAt, new Date(filter.since)),
        filter.emailed ? eq(statusMonitorDowntimes.autoEmailed, true) : undefined,
        filter.componentId ? eq(statusMonitorDowntimes.componentId, filter.componentId) : undefined
      )
    )
  return row?.count ?? 0
}

/**
 * Emails sent with no person since `since` (epoch ms), all drawing on the
 * daily auto-post email cap: unattended posts that emailed, and a workflow's
 * incident updates that emailed (its "Add an update" step). A monitor's own
 * "resolved" and "returned" emails follow an incident already announced and
 * are not counted.
 */
export async function countUnattendedEmails(
  tx: Pick<Transaction, 'select'>,
  since: number
): Promise<number> {
  const [posts, [updates]] = await Promise.all([
    countAutoPosts(tx as Transaction, { since, emailed: true }),
    tx
      .select({ count: sql<number>`count(*)::int` })
      .from(events)
      .where(
        and(
          eq(events.type, 'status.incident_updated'),
          gte(events.occurredAt, new Date(since)),
          sql`${events.context}->>'source' = 'workflow'`,
          sql`(${events.payload}->>'notifySubscribers')::boolean`
        )
      ),
  ])
  return posts + (updates?.count ?? 0)
}

/**
 * Flap damping: a monitor on Post automatically that has posted itself
 * `FLAP_AUTO_POSTS` times in `FLAP_WINDOW_MS` (reopens included) switches to
 * Confirm first, and the team is told. Its next outage waits for a person
 * or the escalation window.
 */
export async function dampFlapping(
  tx: Transaction,
  monitor: ComponentRow,
  now: Date
): Promise<void> {
  if (monitor.publishMode !== 'post_automatically') return
  const autoPosts = await countAutoPosts(tx, {
    since: now.getTime() - FLAP_WINDOW_MS,
    componentId: monitor.id,
  })
  if (autoPosts < FLAP_AUTO_POSTS) return
  await tx
    .update(statusComponents)
    .set({ publishMode: 'confirm_first', updatedAt: now })
    .where(eq(statusComponents.id, monitor.id))
  await emit(tx, statusMonitorFlapDamped, {
    payload: {
      componentId: monitor.id,
      componentName: monitor.name,
      autoPosts,
      windowMinutes: FLAP_WINDOW_MS / MINUTE_MS,
    },
    actor: { type: 'system' },
    entityId: monitor.id,
    context: { source: 'monitor' },
  })
}
