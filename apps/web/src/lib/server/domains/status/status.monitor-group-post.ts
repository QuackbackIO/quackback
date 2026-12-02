/**
 * Posting a group's shared incident (status.monitor-group.ts): one incident
 * for every monitor of the draft still down, naming the ones that already
 * recovered, and later monitors joining the open incident ("This also
 * affects X"). Runs with the draft and its monitors locked
 * (`withLockedDraft`); takes the incident row, then services in id order.
 */
import type { PrincipalId, StatusComponentGroupId, StatusIncidentId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  inArray,
  isNull,
  statusComponents,
  statusGroupDrafts,
  statusIncidentComponents,
  statusIncidents,
  statusMonitorDowntimes,
  type StatusComponentStatus,
  type Transaction,
} from '@/lib/server/db'
import { buildEventActor } from '@/lib/server/events/dispatch'
import { deriveImpact } from './status.calc'
import { publicNameOf } from './status.monitor-draft'
import {
  groupNameOf,
  incidentStillOpen,
  isPending,
  isRecoveredUnposted,
  liveDraftFor,
  settleDraftOnAttach,
  type GroupDraftRow,
  type GroupMember,
} from './status.monitor-group'
import { monitorPublicWords, type MonitorPublicWords } from './status.monitor-words'
import { recompute } from './status.recompute'
import { applyIncidentUpdate, insertMonitorIncident } from './status.service'

const MINUTE_MS = 60_000

type ComponentRow = typeof statusComponents.$inferSelect

/** The names a group incident's words use: each monitor's Name on status page. */
function namesOf(members: readonly GroupMember[]): string[] {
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

/** The status page shows each of these monitors Down; services come last, in id order. */
async function showDown(
  tx: Transaction,
  members: readonly GroupMember[],
  incidentId: StatusIncidentId
): Promise<void> {
  const ids = [...new Set(members.map((m) => m.monitor.id))].sort()
  for (const id of ids) {
    await tx
      .update(statusComponents)
      .set({ publishedCheckState: 'down' })
      .where(eq(statusComponents.id, id))
    await recompute(id, tx, { source: 'monitor', incidentId })
  }
}

async function markPosted(
  tx: Transaction,
  members: readonly GroupMember[],
  args: {
    incidentId: StatusIncidentId
    postedBy: PrincipalId | null
    /** The one downtime an unattended post that emailed counts against the cap. */
    autoEmailedId: string | null
    now: Date
  }
): Promise<void> {
  for (const m of members) {
    // Compare-and-set from Not posted: decided under the locks, so this
    // always matches; if it ever does not, the whole post rolls back.
    const [marked] = await tx
      .update(statusMonitorDowntimes)
      .set({
        state: 'posted',
        incidentId: args.incidentId,
        postedAt: args.now,
        postedBy: args.postedBy,
        autoEmailed: m.downtime.id === args.autoEmailedId,
        postBlockedReason: null,
        updatedAt: args.now,
      })
      .where(
        and(
          eq(statusMonitorDowntimes.id, m.downtime.id),
          eq(statusMonitorDowntimes.state, 'not_posted')
        )
      )
      .returning({ id: statusMonitorDowntimes.id })
    if (!marked) throw new Error(`Downtime ${m.downtime.id} is no longer Not posted`)
  }
}

/** What is left for the sweep once these monitors posted: their post time, or null. */
async function settleDraftAfterPost(
  tx: Transaction,
  draft: GroupDraftRow,
  values: { incidentId: StatusIncidentId; stillPending: boolean; now: Date }
): Promise<void> {
  await tx
    .update(statusGroupDrafts)
    .set({
      incidentId: values.incidentId,
      postAt: values.stillPending ? draft.postAt : null,
      postBlockedReason: values.stillPending ? draft.postBlockedReason : null,
      updatedAt: values.now,
    })
    .where(eq(statusGroupDrafts.id, draft.id))
}

export interface GroupPublishArgs {
  draft: GroupDraftRow
  /** Monitors still down, shown Down with their When down status. */
  down: readonly GroupMember[]
  /** Monitors that recovered before it posted, named in the message. */
  recovered: readonly GroupMember[]
  /** Whether monitors of the draft are left Not posted, for the sweep to try again. */
  stillPending: boolean
  postedBy: PrincipalId | null
  notifySubscribers: boolean
  /** Posted after every monitor recovered, as a resolved incident. */
  past?: boolean
  now: Date
}

/**
 * Post a locked group draft: one incident (or the resolved one it reopens)
 * for every monitor in `down`, each shown with its When down status, and
 * naming those in `recovered`. A past incident lists the recovered monitors
 * and holds no service. Marks every downtime in `down` and `recovered`
 * posted.
 */
export async function publishGroupDraft(
  tx: Transaction,
  args: GroupPublishArgs
): Promise<{ incidentId: StatusIncidentId; reopened: boolean; emailed: boolean }> {
  const { draft, down, recovered, postedBy, now } = args
  const words = await monitorPublicWords(tx)
  const listed = args.past ? recovered : down
  let incidentId: StatusIncidentId | null = null
  let reopened = false
  let emailed = args.notifySubscribers

  if (!args.past && draft.reopenIncidentId) {
    const [previous] = await tx
      .select({
        id: statusIncidents.id,
        status: statusIncidents.status,
        notifySubscribers: statusIncidents.notifySubscribers,
      })
      .from(statusIncidents)
      .where(and(eq(statusIncidents.id, draft.reopenIncidentId), isNull(statusIncidents.deletedAt)))
      .for('no key update')
    if (previous?.status === 'resolved') {
      if (postedBy === null) emailed &&= previous.notifySubscribers
      await applyIncidentUpdate(
        tx,
        previous.id,
        { status: 'investigating', body: words.returned(), notifySubscribers: emailed },
        { principalId: postedBy },
        postedBy
          ? buildEventActor({ principalId: postedBy })
          : { type: 'service', displayName: 'monitor' }
      )
      await linkMonitors(tx, previous.id, down)
      incidentId = previous.id
      reopened = true
    }
  }

  if (!incidentId) {
    const groupName = await groupNameOf(tx, draft)
    const startedAt = new Date(
      Math.min(...[...down, ...recovered].map((m) => m.downtime.startedAt.getTime()))
    )
    const endedAt = new Date(
      Math.max(...recovered.map((m) => (m.downtime.endedAt ?? now).getTime()), startedAt.getTime())
    )
    const posted = args.past
      ? {
          title: groupPostWords(draft, recovered, [], groupName, words).title,
          body: words.wasUnavailable(
            listed.length === 1
              ? publicNameOf(listed[0].monitor)
              : (groupName ?? words.list(namesOf(listed))),
            Math.max(1, Math.round((endedAt.getTime() - startedAt.getTime()) / MINUTE_MS))
          ),
        }
      : groupPostWords(draft, down, recovered, groupName, words)
    const created = await insertMonitorIncident(tx, {
      components: componentsOf(listed),
      title: posted.title,
      body: posted.body,
      startedAt,
      createdBy: postedBy,
      notifySubscribers: emailed,
      autoResolve: postedBy === null,
      ...(args.past ? { resolvedAt: endedAt } : {}),
    })
    incidentId = created.id
  }

  if (!args.past) await showDown(tx, down, incidentId)
  await markPosted(tx, [...down, ...recovered], {
    incidentId,
    postedBy,
    autoEmailedId: postedBy === null && emailed ? (down[0]?.downtime.id ?? null) : null,
    now,
  })
  await settleDraftAfterPost(tx, draft, { incidentId, stillPending: args.stillPending, now })
  return { incidentId, reopened, emailed }
}

/** Each monitor once, with its When down status. */
function componentsOf(
  members: readonly GroupMember[]
): Array<{ componentId: ComponentRow['id']; componentStatus: StatusComponentStatus }> {
  const seen = new Map<string, StatusComponentStatus>()
  for (const m of members) seen.set(m.monitor.id, m.monitor.downStatus)
  return [...seen].map(([componentId, componentStatus]) => ({
    componentId: componentId as ComponentRow['id'],
    componentStatus,
  }))
}

/**
 * Show these monitors on the incident with their When down status. Returns
 * the ones it did not list yet: a monitor that recovered and failed again is
 * shown Down again, not announced twice. The impact follows unless a person
 * pinned it.
 */
async function linkMonitors(
  tx: Transaction,
  incidentId: StatusIncidentId,
  members: readonly GroupMember[]
): Promise<GroupMember[]> {
  const wanted = componentsOf(members)
  if (wanted.length === 0) return []
  const existing = await tx
    .select({ componentId: statusIncidentComponents.componentId })
    .from(statusIncidentComponents)
    .where(
      and(
        eq(statusIncidentComponents.incidentId, incidentId),
        inArray(
          statusIncidentComponents.componentId,
          wanted.map((w) => w.componentId)
        )
      )
    )
  const listed = new Set<string>(existing.map((e) => e.componentId))
  for (const w of wanted) {
    await tx
      .insert(statusIncidentComponents)
      .values({ incidentId, ...w })
      .onConflictDoUpdate({
        target: [statusIncidentComponents.incidentId, statusIncidentComponents.componentId],
        set: { componentStatus: w.componentStatus },
      })
  }
  const [incident] = await tx
    .select({ impactOverride: statusIncidents.impactOverride })
    .from(statusIncidents)
    .where(eq(statusIncidents.id, incidentId))
  if (incident && !incident.impactOverride) {
    const links = await tx
      .select({ status: statusIncidentComponents.componentStatus })
      .from(statusIncidentComponents)
      .where(eq(statusIncidentComponents.incidentId, incidentId))
    await tx
      .update(statusIncidents)
      .set({ impact: deriveImpact(links.map((l) => l.status)) })
      .where(eq(statusIncidents.id, incidentId))
  }
  return members.filter((m) => !listed.has(m.monitor.id))
}

/**
 * Monitors that went Down after their group's incident posted join it: each
 * is shown Down with its When down status, and the incident gets one update
 * naming the new ones ("This also affects X"), with no email. The incident
 * resolves itself as before: only once every monitor is Up again.
 */
export async function joinPostedIncident(
  tx: Transaction,
  args: {
    draft: GroupDraftRow
    joiners: readonly GroupMember[]
    stillPending: boolean
    postedBy: PrincipalId | null
    now: Date
  }
): Promise<StatusIncidentId> {
  const { draft, joiners, postedBy, now } = args
  const incidentId = draft.incidentId!
  const [incident] = await tx
    .select({ status: statusIncidents.status })
    .from(statusIncidents)
    .where(eq(statusIncidents.id, incidentId))
    .for('no key update')
  const added = await linkMonitors(tx, incidentId, joiners)
  if (added.length > 0 && incident) {
    const words = await monitorPublicWords(tx)
    await applyIncidentUpdate(
      tx,
      incidentId,
      {
        status: incident.status as 'investigating',
        body: words.alsoAffecting(namesOf(added)),
        notifySubscribers: false,
      },
      // Not a person's update: the incident still resolves itself.
      { principalId: null },
      postedBy
        ? buildEventActor({ principalId: postedBy })
        : { type: 'service', displayName: 'monitor' }
    )
  }
  await showDown(tx, joiners, incidentId)
  await markPosted(tx, joiners, { incidentId, postedBy, autoEmailedId: null, now })
  await settleDraftAfterPost(tx, draft, { incidentId, stillPending: args.stillPending, now })
  return incidentId
}

/**
 * Move a posted draft's Not posted monitors to a new draft, when the
 * incident they would join was resolved or deleted: they post as an
 * incident of their own, judged afresh. Returns the new draft.
 */
export async function moveToNewDraft(
  tx: Transaction,
  draft: GroupDraftRow,
  members: readonly GroupMember[],
  now: Date
): Promise<GroupDraftRow> {
  const { draft: next } = await liveDraftFor(
    tx,
    draft.groupId as StatusComponentGroupId | null,
    now
  )
  if (members.length > 0) {
    await tx
      .update(statusMonitorDowntimes)
      .set({ groupDraftId: next.id, updatedAt: now })
      .where(
        inArray(
          statusMonitorDowntimes.id,
          members.map((m) => m.downtime.id)
        )
      )
  }
  await settleDraftOnAttach(tx, next, now)
  return next
}

/**
 * Post a locked group draft's monitors: into its incident when it is posted
 * and still open ("This also affects X"), as a new incident otherwise. A
 * posted draft whose incident was resolved or deleted hands its monitors to
 * the group's live draft first, so they never join a closed incident.
 */
export async function postGroupDraft(
  tx: Transaction,
  args: GroupPublishArgs
): Promise<{ incidentId: StatusIncidentId; reopened: boolean; emailed: boolean }> {
  let draft = args.draft
  if (draft.incidentId && !(await incidentStillOpen(tx, draft.incidentId))) {
    draft = await moveToNewDraft(tx, draft, args.down, args.now)
  }
  if (draft.incidentId) {
    const incidentId = await joinPostedIncident(tx, {
      draft,
      joiners: args.down,
      stillPending: args.stillPending,
      postedBy: args.postedBy,
      now: args.now,
    })
    return { incidentId, reopened: false, emailed: false }
  }
  return publishGroupDraft(tx, { ...args, draft })
}
