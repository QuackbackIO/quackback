/**
 * The Incidents screens' pure logic: the Snooze suggestion and choices, a Not
 * posted incident's outcome and activity, a posted incident's report
 * timeline, and how History groups and folds its rows.
 */
import { useEffect, useState } from 'react'
import { canSnoozeHold } from '@/lib/shared/status-monitor-alert'
import type {
  StatusDowntimeIncident,
  StatusHistoryItem,
  StatusIncidentAdmin,
  StatusReportDowntime,
} from '@/lib/client/queries/status'

const MINUTE_MS = 60_000
const QUARTER_MS = 15 * MINUTE_MS
const DAY_MS = 86_400_000
/** The furthest ahead a Snooze may go (the server refuses beyond it). */
export const MAX_SNOOZE_MS = 7 * DAY_MS

/** The current time, ticking every `everyMs`, so deadlines and suggestions stay true. */
export function useNow(everyMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs)
    return () => clearInterval(timer)
  }, [everyMs])
  return now
}

/** `ms` rounded to the nearest quarter hour of local time. */
function nearestQuarter(ms: number): number {
  const offset = new Date(ms).getTimezoneOffset() * MINUTE_MS
  return Math.round((ms - offset) / QUARTER_MS) * QUARTER_MS + offset
}

/**
 * The suggested Snooze: about 30 minutes ahead, rounded to the nearest
 * quarter hour (09:46 suggests 10:15).
 */
export function suggestSnooze(now: number): Date {
  return new Date(nearestQuarter(now + 30 * MINUTE_MS))
}

/** The picker's choices: the suggestion, then about 1, 2 and 4 hours ahead. */
export function snoozeChoices(now: number): Date[] {
  const out: number[] = []
  for (const ahead of [30, 60, 120, 240]) {
    const at = nearestQuarter(now + ahead * MINUTE_MS)
    if (!out.includes(at)) out.push(at)
  }
  return out.map((ms) => new Date(ms))
}

/**
 * A time typed as "HH:MM": its next occurrence after `now` (tomorrow when it
 * has passed today), or null when it is not a time.
 */
export function nextOccurrence(hhmm: string, now: number): Date | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim())
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours > 23 || minutes > 59) return null
  const at = new Date(now)
  at.setHours(hours, minutes, 0, 0)
  if (at.getTime() <= now) at.setDate(at.getDate() + 1)
  return at
}

/** Whether Snooze accepts this time: after now, and at most 7 days ahead. */
export function snoozeAllowed(until: Date, now: number): boolean {
  const ms = until.getTime()
  return ms > now && ms <= now + MAX_SNOOZE_MS
}

// ============================================================================
// Outcomes
// ============================================================================

export type NotPostedOutcome =
  'ongoing' | 'recovered' | 'dismissed' | 'check_changed' | 'paused' | 'deleted' | 'posted'

export function notPostedOutcome(d: {
  state: 'not_posted' | 'posted' | 'dismissed'
  endedAt: string | null
  endReason: 'recovered' | 'check_changed' | 'paused' | 'deleted' | null
}): NotPostedOutcome {
  if (d.state === 'dismissed') return 'dismissed'
  if (d.state === 'posted') return 'posted'
  if (d.endedAt === null) return 'ongoing'
  return d.endReason ?? 'recovered'
}

/** Post as past incident is offered for a recovered Not posted incident, never a dismissed one. */
export function canPostAsPast(d: {
  state: 'not_posted' | 'posted' | 'dismissed'
  endedAt: string | null
  monitorDeleted: boolean
}): boolean {
  return d.state === 'not_posted' && d.endedAt !== null && !d.monitorDeleted
}

// ============================================================================
// Activity and timeline
// ============================================================================

export type ActivityEntry =
  | { kind: 'went_down'; at: string; rootCause: string | null; name: string }
  | { kind: 'confirmed'; at: string }
  | { kind: 'snoozed'; at: null; by: string | null; until: string }
  | { kind: 'dismissed'; at: string; by: string | null }
  | { kind: 'posted'; at: string; by: string | null; auto: boolean }
  | {
      kind: 'ended'
      at: string
      reason: 'recovered' | 'check_changed' | 'paused' | 'deleted'
      name: string
    }
  | { kind: 'will_post'; at: string }
  /** An alert sent: to `count` teammates in the app (`via: 'team'`), or to `count` channels of a chat provider. */
  | { kind: 'alert'; at: string; alert: string; via: string; count: number }
  /** The first support conversation linked to it from the inbox. */
  | { kind: 'linked'; at: string }
  /** The planned reply went out to `count` linked conversations. */
  | { kind: 'replied'; at: string; count: number }

/** The linked conversations' part of the activity: when the first was linked and the replies went out. */
export interface LinkActivity {
  firstLinkedAt: string | null
  repliedCount: number
  firstRepliedAt: string | null
}

function linkEntries(
  links: LinkActivity | null | undefined
): Array<Extract<ActivityEntry, { kind: 'linked' | 'replied' }>> {
  const out: Array<Extract<ActivityEntry, { kind: 'linked' | 'replied' }>> = []
  if (links?.firstLinkedAt) out.push({ kind: 'linked', at: links.firstLinkedAt })
  if (links?.firstRepliedAt && links.repliedCount > 0) {
    out.push({ kind: 'replied', at: links.firstRepliedAt, count: links.repliedCount })
  }
  return out
}

type ActivitySource = Pick<
  StatusDowntimeIncident,
  | 'monitorName'
  | 'startedAt'
  | 'confirmedAt'
  | 'rootCause'
  | 'snoozedUntil'
  | 'snoozedByName'
  | 'dismissedAt'
  | 'dismissedByName'
  | 'endedAt'
  | 'endReason'
  | 'state'
  | 'postAt'
  | 'postBlockedReason'
> & {
  postedAt: string | null
  postedByName: string | null
  autoPosted: boolean
  alerts?: Array<{ at: string; alert: string; via: string; count: number }>
}

/**
 * What happened to a monitor incident, in order: went Down, confirmed, each
 * alert sent, who snoozed it, dismissed or posted, how it ended, and, while
 * it is Not posted and ongoing, when it will post, unless it waits for a
 * person.
 */
export function downtimeActivity(d: ActivitySource, links?: LinkActivity | null): ActivityEntry[] {
  const timed: Array<Exclude<ActivityEntry, { kind: 'snoozed' }>> = [
    { kind: 'went_down', at: d.startedAt, rootCause: d.rootCause, name: d.monitorName },
  ]
  if (d.confirmedAt) timed.push({ kind: 'confirmed', at: d.confirmedAt })
  if (d.dismissedAt) timed.push({ kind: 'dismissed', at: d.dismissedAt, by: d.dismissedByName })
  if (d.postedAt) {
    timed.push({ kind: 'posted', at: d.postedAt, by: d.postedByName, auto: d.autoPosted })
  }
  if (d.endedAt && d.endReason) {
    timed.push({ kind: 'ended', at: d.endedAt, reason: d.endReason, name: d.monitorName })
  }
  for (const sent of d.alerts ?? []) timed.push({ kind: 'alert', ...sent })
  timed.push(...linkEntries(links))
  timed.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  const out: ActivityEntry[] = [...timed]
  // When it was snoozed is not kept, only by whom and until when: it reads
  // after the confirmation.
  if (d.snoozedUntil) {
    const after = out.findIndex((e) => e.kind === 'confirmed') + 1 || 1
    out.splice(after, 0, { kind: 'snoozed', at: null, by: d.snoozedByName, until: d.snoozedUntil })
  }
  if (d.state === 'not_posted' && !d.endedAt && d.postAt && canSnoozeHold(d.postBlockedReason)) {
    out.push({ kind: 'will_post', at: d.postAt })
  }
  return out
}

export type ReportEntry =
  | { type: 'internal'; at: string; entry: ActivityEntry }
  | {
      type: 'public'
      at: string
      status: string
      body: string
      authorName: string | null
      /** Written by the monitor (auto-post, auto-resolve, reopen), not a person. */
      auto: boolean
      /** What became of the email: the publishing update says how it was
       *  published, a later one only whether it was emailed. */
      email: UpdateEmail | null
      /** How many subscribers the send emailed, as it recorded the number;
       *  null when it has not (an older send, or one still to run). */
      recipients: number | null
    }

export type UpdateEmail = 'emailed' | 'published' | 'published_not_emailed' | 'backfilled'

/**
 * A posted incident's timeline: public updates with the monitor's internal
 * events between them, newest first. At the same moment an update reads above
 * the internal event that led to it.
 */
export function reportTimeline(
  incident: Pick<
    StatusIncidentAdmin,
    'updates' | 'backfilled' | 'notifySubscribers' | 'notifiedAt' | 'notifiedRecipientCount'
  >,
  downtimes: StatusReportDowntime[],
  authorNames: Record<string, string>,
  links?: LinkActivity | null
): ReportEntry[] {
  const internal: ReportEntry[] = [
    ...downtimes.flatMap((d) =>
      downtimeActivity(d)
        .filter((e): e is Exclude<ActivityEntry, { at: null }> => e.at !== null)
        .map((entry) => ({ type: 'internal' as const, at: entry.at, entry }))
    ),
    ...linkEntries(links).map((entry) => ({ type: 'internal' as const, at: entry.at, entry })),
  ]
  const publishing = incident.updates.reduce<(typeof incident.updates)[number] | null>(
    (first, u) => (!first || Date.parse(u.createdAt) < Date.parse(first.createdAt) ? u : first),
    null
  )
  // The publishing row reads as the publish, unless it was emailed as an
  // update itself: a monitor incident posted after recovery goes out quietly,
  // and its one update, the resolution, is the email.
  const asPublish = (u: (typeof incident.updates)[number]) =>
    u === publishing &&
    !(!incident.notifySubscribers && u.notifiedAt && u.notifiedRecipientCount != null)
  const updates: ReportEntry[] = incident.updates.map((u) => ({
    type: 'public' as const,
    at: u.createdAt,
    status: u.status,
    body: u.body,
    authorName: u.createdBy ? (authorNames[u.createdBy] ?? null) : null,
    // A monitor incident's update with no author was written by the monitor.
    auto: u.createdBy === null && downtimes.length > 0,
    email: asPublish(u) ? publishEmail(incident) : u.notifiedAt ? 'emailed' : null,
    recipients: (asPublish(u) ? incident.notifiedRecipientCount : u.notifiedRecipientCount) ?? null,
  }))
  return [...internal, ...updates].sort((a, b) => {
    const diff = Date.parse(b.at) - Date.parse(a.at)
    if (diff !== 0) return diff
    return a.type === b.type ? 0 : a.type === 'public' ? -1 : 1
  })
}

/** How the incident was published. A row published with "Email subscribers"
 *  off is stamped notified_at too, without a send: the publisher's choice,
 *  not the stamp, says whether it was emailed. */
function publishEmail(
  incident: Pick<StatusIncidentAdmin, 'backfilled' | 'notifySubscribers' | 'notifiedAt'>
): UpdateEmail | null {
  if (incident.backfilled) return 'backfilled'
  if (!incident.notifySubscribers) return 'published_not_emailed'
  return incident.notifiedAt ? 'published' : null
}

// ============================================================================
// History
// ============================================================================

export type HistoryRow =
  { type: 'item'; item: StatusHistoryItem } | { type: 'fold'; hidden: StatusHistoryItem[] }

export interface HistorySection {
  key: 'recent' | 'earlier'
  rows: HistoryRow[]
}

/**
 * History in two sections, the last 7 days and earlier. In each, Not posted
 * rows beyond the third fold into one row unless `expanded`.
 */
export function historySections(
  items: StatusHistoryItem[],
  now: number,
  options: { fold: boolean; expanded: ReadonlySet<string> }
): HistorySection[] {
  const sections: HistorySection[] = [
    { key: 'recent', rows: [] },
    { key: 'earlier', rows: [] },
  ]
  const groups: [StatusHistoryItem[], StatusHistoryItem[]] = [[], []]
  for (const item of items) {
    groups[Date.parse(item.sortAt) >= now - 7 * DAY_MS ? 0 : 1].push(item)
  }
  groups.forEach((group, i) => {
    const rows = sections[i].rows
    let notPosted = 0
    let fold: { type: 'fold'; hidden: StatusHistoryItem[] } | null = null
    for (const item of group) {
      if (item.type === 'downtime') {
        notPosted += 1
        if (options.fold && notPosted > 3 && !options.expanded.has(sections[i].key)) {
          if (!fold) {
            fold = { type: 'fold', hidden: [] }
            rows.push(fold)
          }
          fold.hidden.push(item)
          continue
        }
      }
      rows.push({ type: 'item', item })
    }
  })
  return sections.filter((s) => s.rows.length > 0)
}
