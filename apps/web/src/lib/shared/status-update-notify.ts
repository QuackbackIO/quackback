/**
 * Whether an incident update emails the status page's subscribers. Shared by
 * the editor (its "Notify subscribers" box starts at the default) and the
 * server (which applies the same default when a caller sends no choice, then
 * the limits). No DB access.
 */

type Kind = 'incident' | 'maintenance'

/** An incident open for less than this sends no Resolved email unless a person posted it. */
export const SHORT_INCIDENT_MS = 5 * 60 * 1000

/**
 * The "Notify subscribers" default for an update: on for the update that
 * resolves an incident whose publish emailed subscribers, off for every other
 * update. A maintenance window completing, a note on an incident already
 * resolved, a reopen, an incident published without the email and a
 * backfilled incident all default to off.
 */
export function defaultNotifyOnUpdate(update: {
  kind: Kind
  fromStatus: string
  toStatus: string
  backfilled: boolean
  publishEmailed: boolean
}): boolean {
  return (
    update.kind === 'incident' &&
    update.fromStatus !== 'resolved' &&
    update.toStatus === 'resolved' &&
    update.publishEmailed &&
    !update.backfilled
  )
}

/**
 * Whether a requested update email may go out. A backfilled incident never
 * emails. A Resolved email for an incident open less than SHORT_INCIDENT_MS
 * goes out only when a person posted the incident: one opened and closed on
 * its own inside a few minutes is a blip subscribers were never told about.
 */
export function updateEmailAllowed(update: {
  requested: boolean
  kind: Kind
  toStatus: string
  backfilled: boolean
  startedAt: Date
  resolvedAt: Date | null
  postedByPerson: boolean
}): boolean {
  if (!update.requested || update.backfilled) return false
  const resolvedEmail = update.kind === 'incident' && update.toStatus === 'resolved'
  if (resolvedEmail && !update.postedByPerson) {
    const resolvedAt = update.resolvedAt ?? new Date()
    if (resolvedAt.getTime() - update.startedAt.getTime() < SHORT_INCIDENT_MS) return false
  }
  return true
}
