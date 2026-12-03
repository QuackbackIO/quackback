/**
 * A group's shared incident: monitors in a group that go Down together share
 * one Not posted incident, a group draft (`status_group_drafts`), and one
 * posted incident.
 *
 * - **Attaching.** A Down of a monitor in a group that shares incidents
 *   (`share_incident`, on by default) attaches to the group's live draft, or
 *   opens one. A hidden monitor never attaches: it has nobody to tell. The
 *   partial unique index on the open draft means two monitors going Down
 *   together open exactly one.
 * - **Live.** A draft takes new Downs while it is Not posted and at least one
 *   of its monitors is down or recovered within `RESUME_WINDOW_MS`, and,
 *   once posted, while its incident is open. A draft that is no longer live
 *   is closed by the next Down in the group, which opens another.
 * - **Decisions live on the draft**: when it posts (the earliest posting time
 *   of its monitors under the strictest publish mode), a Snooze, the draft
 *   words and the guard's last hold. Its downtimes carry no `post_at`, so
 *   nothing posts one of them alone.
 * - **Posting** creates one incident for every monitor still down, naming
 *   the ones that already recovered. A monitor that joins after the post adds
 *   itself to the open incident with an update ("This also affects X").
 *
 * Lock order, the same as every monitor path: the monitors' state rows (in
 * id order), then their downtime rows, then the draft, then the incident,
 * then services in id order. A Down holds one state row and its downtime row
 * when it takes the draft.
 */
import type { StatusComponentGroupId, StatusGroupDraftId, StatusIncidentId } from '@quackback/ids'
import {
  and,
  asc,
  db,
  desc,
  eq,
  gt,
  gte,
  isNull,
  ne,
  or,
  sql,
  statusComponentGroups,
  statusComponents,
  statusGroupDrafts,
  statusIncidents,
  statusMonitorDowntimes,
  type Transaction,
} from '@/lib/server/db'
import { componentReadFilter } from '@/lib/server/policy/status'
import { publicNameOf } from './status.monitor-draft'
import { monitorPublicWords, type MonitorPublicWords } from './status.monitor-words'
import { groupPostAt, REOPEN_WINDOW_MS, RESUME_WINDOW_MS } from './status.monitor-timing'

export type GroupDraftRow = typeof statusGroupDrafts.$inferSelect
type DowntimeRow = typeof statusMonitorDowntimes.$inferSelect
type ComponentRow = typeof statusComponents.$inferSelect

/** One monitor of a group draft, with its downtime. */
export interface GroupMember {
  downtime: DowntimeRow
  monitor: ComponentRow
}

type Reader = Pick<Transaction, 'select'>

// ============================================================================
// Members
// ============================================================================

/** A draft's monitors and their downtimes, first to go Down first. */
export async function draftMembers(
  reader: Reader,
  draftId: StatusGroupDraftId
): Promise<GroupMember[]> {
  return (
    reader
      .select({ downtime: statusMonitorDowntimes, monitor: statusComponents })
      .from(statusMonitorDowntimes)
      .innerJoin(statusComponents, eq(statusComponents.id, statusMonitorDowntimes.componentId))
      // Deleted monitors too: the caller decides what each one counts for.
      .where(
        and(
          eq(statusMonitorDowntimes.groupDraftId, draftId),
          componentReadFilter('team', { includeDeleted: true })
        )
      )
      .orderBy(asc(statusMonitorDowntimes.startedAt), asc(statusMonitorDowntimes.id))
  )
}

/** A monitor the status page can show: live and not hidden. */
function onThePage(monitor: ComponentRow): boolean {
  return monitor.deletedAt === null && monitor.visibility !== 'hidden'
}

/** Still down and Not posted, on a monitor the page shows: what a Post publishes. */
export function isPending(member: GroupMember): boolean {
  return (
    member.downtime.state === 'not_posted' &&
    member.downtime.endedAt === null &&
    onThePage(member.monitor)
  )
}

/** Down, then Up again before anything was posted: named in the post as recovered. */
export function isRecoveredUnposted(member: GroupMember): boolean {
  return (
    member.downtime.state === 'not_posted' &&
    member.downtime.endedAt !== null &&
    member.downtime.endReason === 'recovered' &&
    onThePage(member.monitor)
  )
}

/** The group's name, for the default title of an incident with several monitors. */
export async function groupNameOf(reader: Reader, draft: GroupDraftRow): Promise<string | null> {
  if (!draft.groupId) return null
  const [row] = await reader
    .select({ name: statusComponentGroups.name })
    .from(statusComponentGroups)
    .where(eq(statusComponentGroups.id, draft.groupId))
  return row?.name?.trim() || null
}

// ============================================================================
// Attaching a Down
// ============================================================================

/**
 * The group a monitor's Down shares an incident with, or null: the monitor
 * is in no group, its group shares nothing, or it is hidden.
 */
export async function sharedGroupOf(
  tx: Transaction,
  monitor: Pick<ComponentRow, 'groupId' | 'visibility'>
): Promise<StatusComponentGroupId | null> {
  if (!monitor.groupId || monitor.visibility === 'hidden') return null
  const [group] = await tx
    .select({ shareIncident: statusComponentGroups.shareIncident })
    .from(statusComponentGroups)
    .where(eq(statusComponentGroups.id, monitor.groupId))
  return group?.shareIncident ? monitor.groupId : null
}

/** Whether a posted group incident is still open: neither resolved nor deleted. */
export async function incidentStillOpen(
  reader: Reader,
  incidentId: StatusIncidentId
): Promise<boolean> {
  const [incident] = await reader
    .select({ id: statusIncidents.id })
    .from(statusIncidents)
    .where(
      and(
        eq(statusIncidents.id, incidentId),
        isNull(statusIncidents.deletedAt),
        ne(statusIncidents.status, 'resolved')
      )
    )
  return !!incident
}

/** Whether a draft still takes new Downs. */
async function isLive(tx: Transaction, draft: GroupDraftRow, now: Date): Promise<boolean> {
  if (draft.incidentId) return incidentStillOpen(tx, draft.incidentId)
  const [member] = await tx
    .select({ id: statusMonitorDowntimes.id })
    .from(statusMonitorDowntimes)
    .where(
      and(
        eq(statusMonitorDowntimes.groupDraftId, draft.id),
        eq(statusMonitorDowntimes.state, 'not_posted'),
        or(
          isNull(statusMonitorDowntimes.endedAt),
          gt(statusMonitorDowntimes.endedAt, new Date(now.getTime() - RESUME_WINDOW_MS))
        )
      )
    )
    .limit(1)
  return !!member
}

async function lockOpenDraft(
  tx: Transaction,
  groupId: StatusComponentGroupId
): Promise<GroupDraftRow | null> {
  const [row] = await tx
    .select()
    .from(statusGroupDrafts)
    .where(and(eq(statusGroupDrafts.groupId, groupId), isNull(statusGroupDrafts.closedAt)))
    .for('update')
  return row ?? null
}

/**
 * The group's live draft, locked, or a new one when it has none: one that is
 * no longer live is closed first. Two Downs racing here open one draft
 * between them: the second insert waits on the first's open-draft index
 * entry, finds it taken, and locks the first's row instead.
 *
 * `groupId` null (the group was deleted) always opens a draft of its own.
 */
export async function liveDraftFor(
  tx: Transaction,
  groupId: StatusComponentGroupId | null,
  now: Date
): Promise<{ draft: GroupDraftRow; created: boolean }> {
  if (groupId) {
    const open = await lockOpenDraft(tx, groupId)
    if (open && (await isLive(tx, open, now))) return { draft: open, created: false }
    if (open) {
      await tx
        .update(statusGroupDrafts)
        .set({ closedAt: now, updatedAt: now })
        .where(eq(statusGroupDrafts.id, open.id))
    }
  }
  const [created] = await tx
    .insert(statusGroupDrafts)
    .values({
      groupId,
      reopenIncidentId: groupId ? await groupReopenCandidate(tx, groupId, now) : null,
    })
    .onConflictDoNothing({
      target: statusGroupDrafts.groupId,
      where: sql`closed_at IS NULL`,
    })
    .returning()
  if (created) return { draft: created, created: true }
  // Another Down in the group opened one first.
  const winner = await lockOpenDraft(tx, groupId!)
  if (!winner) throw new Error(`No open draft for group ${groupId}`)
  return { draft: winner, created: false }
}

/**
 * The incident a group's last posted draft opened, when it resolved on its
 * own within `REOPEN_WINDOW_MS`: a Post reopens it ("The issue has
 * returned") instead of opening another.
 */
async function groupReopenCandidate(
  tx: Transaction,
  groupId: StatusComponentGroupId,
  now: Date
): Promise<StatusIncidentId | null> {
  const [row] = await tx
    .select({ incidentId: statusIncidents.id })
    .from(statusGroupDrafts)
    .innerJoin(statusIncidents, eq(statusIncidents.id, statusGroupDrafts.incidentId))
    .where(
      and(
        eq(statusGroupDrafts.groupId, groupId),
        isNull(statusIncidents.deletedAt),
        eq(statusIncidents.status, 'resolved'),
        eq(statusIncidents.autoResolve, true),
        gte(statusIncidents.resolvedAt, new Date(now.getTime() - REOPEN_WINDOW_MS))
      )
    )
    .orderBy(desc(statusIncidents.resolvedAt))
    .limit(1)
  return row?.incidentId ?? null
}

/**
 * A Down attached to the draft, or resumed in it: when it posts now.
 *
 * - Not posted: the earliest posting time of its Not posted monitors under
 *   the strictest publish mode among them, unless a person snoozed it: a
 *   Snooze stays.
 * - Posted: a monitor joining is due on the sweep's next tick, through the
 *   unattended post guard.
 *
 * Either way the guard judges it afresh: its last hold is cleared.
 */
export async function settleDraftOnAttach(
  tx: Transaction,
  draft: GroupDraftRow,
  now: Date
): Promise<Date | null> {
  let postAt = draft.postAt
  if (draft.incidentId) {
    postAt = new Date(Math.min(postAt?.getTime() ?? now.getTime(), now.getTime()))
  } else if (!draft.snoozedUntil) {
    const members = (await draftMembers(tx, draft.id)).filter(
      (m) => m.downtime.state === 'not_posted'
    )
    postAt = groupPostAt(
      members.map((m) => ({
        monitor: m.monitor,
        startedAt: m.downtime.startedAt,
        confirmedAt: m.downtime.confirmedAt,
      }))
    )
  }
  await tx
    .update(statusGroupDrafts)
    .set({ postAt, postBlockedReason: null, updatedAt: now })
    .where(eq(statusGroupDrafts.id, draft.id))
  return postAt
}

// ============================================================================
// Words
// ============================================================================

/** The names a group incident's words use: each monitor's Name on status page. */
export function namesOf(members: readonly GroupMember[]): string[] {
  return [...new Set(members.map((m) => publicNameOf(m.monitor)))]
}

/**
 * The words a group draft posts with: its edited title and message, or
 * "<name> is down" (the group's name when several monitors are down) and a
 * holding line naming every monitor still down, plus the ones that already
 * recovered.
 */
export function groupPostWords(
  draft: Pick<GroupDraftRow, 'draftTitle' | 'draftBody'>,
  down: readonly GroupMember[],
  recovered: readonly GroupMember[],
  groupName: string | null,
  words: MonitorPublicWords
): { title: string; body: string } {
  const downNames = namesOf(down)
  const recoveredNames = namesOf(recovered).filter((n) => !downNames.includes(n))
  const headline = downNames.length === 1 ? downNames[0] : (groupName ?? downNames[0] ?? '')
  const lines = [words.investigating(words.list(downNames))]
  if (recoveredNames.length > 0) lines.push(words.alreadyRecovered(recoveredNames))
  return {
    title: draft.draftTitle?.trim() || words.isDown(headline),
    body: draft.draftBody?.trim() || lines.join('\n\n'),
  }
}

/** The default words of a draft as a Post would publish them now. */
export async function draftPostWords(
  draft: GroupDraftRow,
  members: readonly GroupMember[],
  words?: MonitorPublicWords
): Promise<{ title: string; body: string }> {
  const down = members.filter(isPending)
  const recovered = members.filter(isRecoveredUnposted)
  return groupPostWords(
    draft,
    down.length > 0 ? down : recovered,
    down.length > 0 ? recovered : [],
    await groupNameOf(db, draft),
    words ?? (await monitorPublicWords())
  )
}

// ============================================================================
// Reads
// ============================================================================

/**
 * Join a downtime to its group draft: `.leftJoin(statusGroupDrafts,
 * withGroupDraft())`, then select `decisionColumns()`.
 */
export function withGroupDraft() {
  return eq(statusGroupDrafts.id, statusMonitorDowntimes.groupDraftId)
}

/**
 * A downtime's decisions as the team sees them: its group draft's, when it
 * is in one (the draft holds them for the whole group), else its own.
 */
export function decisionColumns() {
  return {
    postAt: sql`coalesce(${statusGroupDrafts.postAt}, ${statusMonitorDowntimes.postAt})`.mapWith(
      statusMonitorDowntimes.postAt
    ),
    snoozedUntil:
      sql`coalesce(${statusGroupDrafts.snoozedUntil}, ${statusMonitorDowntimes.snoozedUntil})`.mapWith(
        statusMonitorDowntimes.snoozedUntil
      ),
    snoozedBy:
      sql`coalesce(${statusGroupDrafts.snoozedBy}, ${statusMonitorDowntimes.snoozedBy})`.mapWith(
        statusMonitorDowntimes.snoozedBy
      ),
    postBlockedReason:
      sql`coalesce(${statusGroupDrafts.postBlockedReason}, ${statusMonitorDowntimes.postBlockedReason})`.mapWith(
        statusMonitorDowntimes.postBlockedReason
      ),
    draftTitle:
      sql`coalesce(${statusGroupDrafts.draftTitle}, ${statusMonitorDowntimes.draftTitle})`.mapWith(
        statusMonitorDowntimes.draftTitle
      ),
    draftBody:
      sql`coalesce(${statusGroupDrafts.draftBody}, ${statusMonitorDowntimes.draftBody})`.mapWith(
        statusMonitorDowntimes.draftBody
      ),
  }
}
