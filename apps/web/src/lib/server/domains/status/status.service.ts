/**
 * Status incident/maintenance lifecycle: create, update, post updates, resolve
 * + restore, backfill, template CRUD, and the publish notify-claim (Status
 * Product Spec §5-6, §9). Mirrors changelog.service.ts's structure.
 */
import {
  db,
  eq,
  and,
  isNull,
  isNotNull,
  desc,
  asc,
  ilike,
  inArray,
  lte,
  or,
  sql,
  statusIncidents,
  statusIncidentUpdates,
  statusIncidentComponents,
  statusComponents,
  statusComponentEvents,
  statusIncidentTemplates,
  type Database,
  type Transaction,
} from '@/lib/server/db'
import {
  isTypeId,
  type StatusIncidentId,
  type StatusIncidentTemplateId,
  type StatusComponentId,
  type PrincipalId,
} from '@quackback/ids'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import { earlierRows } from '@/lib/server/pagination'
import { logger } from '@/lib/server/logger'
import { buildEventActor, type EventActor } from '@/lib/server/events/dispatch'
import type { EventData } from '@/lib/server/events/types'
import { deriveImpact } from './status.calc'
import { componentReadFilter } from '@/lib/server/policy/status'
import { defaultNotifyOnUpdate, updateEmailAllowed } from '@/lib/shared/status-update-notify'
import { holdsComponents, keepAppliedStatus, recomputeComponents } from './status.recompute'
import { writeStatusEvent } from './status.components'
import { scheduleLinkedReplies } from './status.linked-replies'
import { retryOnDeadlock } from '@/lib/server/utils'
import {
  enqueueMaintenanceJobs,
  cancelMaintenanceJobs,
  settleMaintenanceStart,
} from './status.maintenance'
import type {
  CreateStatusIncidentInput,
  UpdateStatusIncidentInput,
  PostIncidentUpdateInput,
  CreateStatusIncidentTemplateInput,
  UpdateStatusIncidentTemplateInput,
  StatusIncidentWithDetails,
  StatusIncidentTemplateRow,
  ListStatusIncidentsParams,
  StatusIncidentListResult,
  StatusComponentStatus,
} from './status.types'

const log = logger.child({ component: 'status-service' })

/** The global handle, or the transaction a lifecycle write is running in. */
type Executor = Database | Transaction

function validateTitle(title: string): string {
  const trimmed = title.trim()
  if (!trimmed) throw new ValidationError('VALIDATION_ERROR', 'Title is required')
  if (trimmed.length > 200) {
    throw new ValidationError('VALIDATION_ERROR', 'Title must not exceed 200 characters')
  }
  return trimmed
}

function validateTemplateName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) throw new ValidationError('VALIDATION_ERROR', 'Name is required')
  if (trimmed.length > 200) {
    throw new ValidationError('VALIDATION_ERROR', 'Name must not exceed 200 characters')
  }
  return trimmed
}

function validateBody(body: string): string {
  const trimmed = body.trim()
  if (!trimmed) throw new ValidationError('VALIDATION_ERROR', 'Update body is required')
  return trimmed
}

const LIFECYCLE_STATUSES: Record<'incident' | 'maintenance', readonly string[]> = {
  incident: ['investigating', 'identified', 'monitoring', 'resolved'],
  maintenance: ['scheduled', 'in_progress', 'verifying', 'completed'],
}

/** Whether a follow-up moves an incident further towards resolution. */
export function advancesIncidentStatus(
  from: StatusIncidentRow['status'],
  to: PostIncidentUpdateInput['status']
) {
  const order = LIFECYCLE_STATUSES.incident
  const start = order.indexOf(from)
  return start >= 0 && order.indexOf(to) > start
}

const TERMINAL_STATUS: Record<'incident' | 'maintenance', string> = {
  incident: 'resolved',
  maintenance: 'completed',
}

/** The two kinds share one status column but not one vocabulary: a
 *  maintenance status on an incident (or the reverse) would never match any
 *  lifecycle check and strand the row, so reject it as bad input. */
function assertStatusMatchesKind(kind: 'incident' | 'maintenance', status: string): void {
  const allowed = LIFECYCLE_STATUSES[kind]
  if (allowed.includes(status)) return
  throw new ValidationError(
    'VALIDATION_ERROR',
    `"${status}" is not ${kind === 'incident' ? 'an incident' : 'a maintenance'} status. Use one of: ${allowed.join(', ')}.`
  )
}

const KIND_NOUN: Record<'incident' | 'maintenance', string> = {
  incident: 'incident',
  maintenance: 'maintenance window',
}

/** A logged past incident (a backfill) is a historical record: resolved from
 *  the moment it is logged and never live again. A live status on one would
 *  list it as active from its past start and, once anything recomputed its
 *  services, hold them at the statuses it had then. */
function assertBackfillStaysResolved(
  kind: 'incident' | 'maintenance',
  status: string,
  reopening: boolean
): void {
  if (status === TERMINAL_STATUS[kind]) return
  throw new ValidationError(
    'VALIDATION_ERROR',
    reopening
      ? `A logged past ${KIND_NOUN[kind]} can't be reopened. ${kind === 'incident' ? 'Report a new incident' : 'Schedule a new window'} instead.`
      : `A past ${KIND_NOUN[kind]} is logged as ${TERMINAL_STATUS[kind]}. Use the "${TERMINAL_STATUS[kind]}" status.`
  )
}

/** "maintenance" is a window's impact: an incident pinned to it would read as
 *  planned work on the page and carry no impact label in its email. */
function assertIncidentImpact(impact: string | undefined): void {
  if (impact !== 'maintenance') return
  throw new ValidationError(
    'VALIDATION_ERROR',
    'An incident can\'t have the "maintenance" impact. Use one of: none, minor, major, critical.'
  )
}

/**
 * A window still scheduled needs both bounds: with no start nothing ever
 * starts it, and with no end nothing completes it, so it would sit in Upcoming
 * forever. A window created already completed needs them too, unless it is
 * logged as past history (a backfill dates it). A window already under way may
 * leave its end open (emergency work, end not known yet).
 */
function assertWindowDated(
  status: string,
  start: Date | null | undefined,
  end: Date | null | undefined
): void {
  if (status !== 'scheduled' && status !== 'completed') return
  if (start && end) return
  throw new ValidationError(
    'VALIDATION_ERROR',
    status === 'scheduled'
      ? 'A scheduled maintenance window needs a scheduled start and end'
      : 'A completed maintenance window needs a scheduled start and end, or log it as a past window'
  )
}

/** A window must end after it starts. Checked server-side so the API and a
 *  stale editor can't store a window that auto-completes before it begins. */
function assertWindowOrder(start: Date | null | undefined, end: Date | null | undefined): void {
  if (start && end && end.getTime() <= start.getTime()) {
    throw new ValidationError(
      'VALIDATION_ERROR',
      'The scheduled end must be after the scheduled start'
    )
  }
}

/** A create or a stale editor naming a service that has since been deleted.
 *  Worded for the dashboard and API callers alike. */
const DELETED_SERVICE_MESSAGE = 'An affected service has been deleted. Choose the services again.'

/** Refuses ids that never named a service: a caller's mistake, not a
 *  service deleted since the editor loaded. */
async function requireTemplate(tx: Transaction, id?: StatusIncidentTemplateId | null) {
  if (!id) return
  const [row] = await tx
    .select({ id: statusIncidentTemplates.id })
    .from(statusIncidentTemplates)
    .where(eq(statusIncidentTemplates.id, id))
    .for('key share')
  if (!row) throw new NotFoundError('STATUS_TEMPLATE_NOT_FOUND', 'Incident template not found')
}

async function assertKnownComponents(ids: StatusComponentId[], executor: Executor): Promise<void> {
  if (ids.length === 0) return
  const rows = await executor
    .select({ id: statusComponents.id })
    .from(statusComponents)
    .where(
      and(inArray(statusComponents.id, ids), componentReadFilter('team', { includeDeleted: true }))
    )
  const known = new Set(rows.map((r) => r.id))
  if (ids.some((id) => !known.has(id))) {
    throw new ValidationError('VALIDATION_ERROR', 'An affected service does not exist.')
  }
}

/** The subset of `ids` that are live (not soft-deleted) services. */
async function liveComponentIds(
  ids: StatusComponentId[],
  executor: Executor
): Promise<Set<StatusComponentId>> {
  if (ids.length === 0) return new Set()
  const rows = await executor
    .select({ id: statusComponents.id })
    .from(statusComponents)
    .where(and(inArray(statusComponents.id, ids), componentReadFilter('team')))
  return new Set(rows.map((r) => r.id))
}

/**
 * Manual lifecycle writes lock and refresh the incident row first. This locks
 * the row for the rest of the transaction and returns it as it stands now,
 * and the write takes every decision from that row, never from one read
 * before the transaction. The scheduler's start and complete claims are
 * UPDATEs that take the same row lock, so a manual write racing one waits
 * for it and then sees what it did (a window the scheduler started isn't
 * started again, and its real start isn't overwritten).
 *
 * NO KEY UPDATE, not UPDATE: inserting a timeline row or a service link holds
 * KEY SHARE on this row through its foreign key, which NO KEY UPDATE doesn't
 * conflict with. Taken before anything else in the transaction, so locks are
 * always taken incident row first, then services in id order
 * (recomputeComponents). See recompute for the order every status write takes.
 */
async function lockIncident(id: StatusIncidentId, tx: Transaction) {
  const [row] = await tx
    .select()
    .from(statusIncidents)
    .where(and(eq(statusIncidents.id, id), isNull(statusIncidents.deletedAt)))
    .for('no key update')
  if (!row) {
    throw new NotFoundError('STATUS_INCIDENT_NOT_FOUND', `Status incident ${id} not found`)
  }
  return row
}

// ============================================================================
// Create
// ============================================================================

export async function createIncident(
  input: CreateStatusIncidentInput,
  author: { principalId: PrincipalId | null },
  claimOccurrence?: (tx: Transaction, incidentId: StatusIncidentId) => Promise<void>
): Promise<StatusIncidentWithDetails> {
  const title = validateTitle(input.title)
  // A repeating maintenance window's next occurrence is created by the
  // scheduler, with no person.
  const actor: EventActor = author.principalId
    ? buildEventActor({ principalId: author.principalId })
    : { type: 'service', displayName: 'status-maintenance-scheduler' }
  const body = validateBody(input.body)
  assertStatusMatchesKind(input.kind, input.status)
  if (input.affectedComponents.length === 0) {
    throw new ValidationError('VALIDATION_ERROR', 'At least one affected component is required')
  }

  const backfilled = !!input.backfill
  const componentStatuses = input.affectedComponents.map((c) => c.componentStatus)
  const impact =
    input.kind === 'maintenance'
      ? ('maintenance' as const)
      : input.impactOverride
        ? (input.impact ?? 'none')
        : deriveImpact(componentStatuses)

  if (input.kind === 'incident' && input.impactOverride) assertIncidentImpact(input.impact)
  if (input.kind === 'maintenance' && !input.backfill) {
    assertWindowDated(input.status, input.scheduledStartAt, input.scheduledEndAt)
  }
  assertWindowOrder(input.scheduledStartAt, input.scheduledEndAt)
  if (input.backfill) assertBackfillStaysResolved(input.kind, input.status, false)
  if (input.backfill && input.backfill.resolvedAt.getTime() <= input.backfill.startedAt.getTime()) {
    throw new ValidationError(
      'VALIDATION_ERROR',
      'A past incident must be resolved after it started'
    )
  }

  // Created already resolved or completed (the API allows it): it is history
  // from the start, so it is stamped resolved now and, holding nothing, never
  // touches its services.
  const now = new Date()
  const terminal = input.status === TERMINAL_STATUS[input.kind]
  const resolvedAt = input.backfill?.resolvedAt ?? (terminal ? now : null)

  // started_at is when the row actually started. A window that hasn't run
  // (still 'scheduled', or created already completed) holds its planned start
  // in the column (NOT NULL), never later than it completed;
  // handleMaintenanceStart / a manual start overwrite it with the real one.
  const plannedStart =
    input.kind === 'maintenance' && (input.status === 'scheduled' || terminal)
      ? input.scheduledStartAt
      : null
  const startedAt =
    input.backfill?.startedAt ??
    (plannedStart && (!resolvedAt || plannedStart <= resolvedAt) ? plannedStart : now)

  // A publication is claimed at create: notified_at is stamped and the
  // publish event written on the create transaction, so the event always
  // precedes the window's own transition events. The event is what drives the
  // subscriber fan-out; with "Email subscribers" off it carries that flag and
  // no email follows. An older version's sweep doesn't
  // read notify_subscribers and announces every live row with no
  // notified_at, so the stamp is what keeps one rolled back to (or an old
  // worker mid-deploy) from sending it. Readers tell a quiet row apart by
  // notify_subscribers. A backfill is never announced by any version and
  // keeps notified_at null. The sweep still announces rows an older version
  // left unclaimed.
  //
  // A row created already resolved or completed emails nobody: "New incident
  // reported" for something already over is noise. Its events still go out
  // (webhooks and workflows hear of it), flagged notify_subscribers false,
  // which is what keeps the subscriber fan-out and every sweep quiet.
  const notifySubscribers = !backfilled && !terminal && (input.notifySubscribers ?? true)
  const notifiedAt = !backfilled ? now : null

  // One transaction: the row, its links, the first update and the component
  // statuses it applies land together or not at all, so a failure part-way
  // can't leave a published incident with no timeline or no services.
  const incident = await retryOnDeadlock(() =>
    db.transaction(async (tx) => {
      await requireTemplate(tx, input.templateId)
      const requested = input.affectedComponents.map((c) => c.componentId)
      const live = await liveComponentIds(requested, tx)
      const notLive = requested.filter((id) => !live.has(id))
      if (notLive.length > 0) {
        await assertKnownComponents(notLive, tx)
        throw new ValidationError('VALIDATION_ERROR', DELETED_SERVICE_MESSAGE)
      }

      const [created] = await tx
        .insert(statusIncidents)
        .values({
          kind: input.kind,
          title,
          status: input.status,
          impact,
          impactOverride: input.kind === 'incident' && !!input.impactOverride,
          scheduledStartAt: input.scheduledStartAt ?? null,
          scheduledEndAt: input.scheduledEndAt ?? null,
          autoStart: input.autoStart ?? true,
          autoComplete: input.autoComplete ?? true,
          startedAt,
          resolvedAt,
          backfilled,
          notifySubscribers,
          notifiedAt,
          createdBy: author.principalId,
        })
        .returning()

      // A losing publisher must roll back before the publication event exists.
      await claimOccurrence?.(tx, created.id)
      await tx.insert(statusIncidentComponents).values(
        input.affectedComponents.map((c) => ({
          incidentId: created.id,
          componentId: c.componentId,
          componentStatus: c.componentStatus,
        }))
      )

      await tx.insert(statusIncidentUpdates).values({
        incidentId: created.id,
        status: input.status,
        body,
        createdBy: author.principalId,
        templateId: input.templateId ?? null,
        // A logged past incident's summary belongs to its resolution, not to
        // the moment it was logged, or the timeline dates it days late. A
        // window created already under way is dated at the start it records,
        // so started_at and its start update agree to the millisecond.
        ...(input.backfill
          ? { createdAt: input.backfill.resolvedAt }
          : input.kind === 'maintenance' && holdsComponents(input.kind, input.status)
            ? { createdAt: startedAt }
            : {}),
      })

      if (created.kind === 'maintenance') await settleMaintenanceStart(created.id, tx)

      // Only a row that holds its services applies them: not a backfill, a
      // window still scheduled, or one created already resolved or completed.
      if (!backfilled && holdsComponents(created.kind, created.status)) {
        await recomputeComponents(
          input.affectedComponents.map((c) => c.componentId),
          tx,
          {
            source: created.kind === 'incident' ? 'incident' : 'maintenance',
            incidentId: created.id,
          }
        )
      }

      // The publish event commits with the row, or not at all; the row is
      // already stamped notified, so no sweep sends it a second time.
      if (!backfilled) {
        const { writeEventToOutbox } = await import('@/lib/server/events/outbox-dispatch')
        await writeEventToOutbox(
          statusPublishEvent(
            created,
            input.affectedComponents.map((c) => c.componentId),
            actor
          ),
          tx
        )
      }

      // A window created already under way, or already finished, has made its
      // transition at create: announce it here, in the same transaction, so the
      // scheduler (which only moves a window still scheduled or still running)
      // has nothing left to add for it. A backfill is history and says nothing.
      if (!backfilled && created.kind === 'maintenance' && created.status !== 'scheduled') {
        await writeStatusEvent(
          created.status === 'completed'
            ? 'status.maintenance_completed'
            : 'status.maintenance_started',
          actor,
          {
            incidentId: created.id,
            title: created.title,
            componentIds: input.affectedComponents.map((c) => c.componentId),
          },
          tx
        )
      }
      return created
    })
  )

  // Jobs reach outside this database, so they run only once the rows above
  // (the publish event included) are committed.
  if (incident.kind === 'maintenance') {
    await enqueueMaintenanceJobs(incident).catch((err) =>
      log.error({ err, incident_id: incident.id }, 'failed to enqueue maintenance jobs')
    )
  }

  return getStatusIncidentById(incident.id)
}

/** What a monitor's Post writes as its incident. */
export interface MonitorIncidentInput {
  /**
   * The monitors it lists, each with the status it shows while the incident
   * is open: its When down, show as. Several for a group's shared incident.
   */
  components: Array<{ componentId: StatusComponentId; componentStatus: StatusComponentStatus }>
  title: string
  body: string
  /** When the monitor went Down: every post is dated at detection. */
  startedAt: Date
  /** The person who posted it; null for an unattended post. */
  createdBy: PrincipalId | null
  notifySubscribers: boolean
  autoResolve: boolean
  /** Posted after it recovered: the incident is created resolved at this time. */
  resolvedAt?: Date
}

/**
 * Insert the incident a monitor's Not posted incident becomes when it is
 * posted, on the Post transaction, which already holds the monitor's state
 * and downtime rows. Claimed like `createIncident`: `notified_at` is stamped
 * and the publish event written here, so the notify sweep never sees it
 * unclaimed and nothing was public before this transaction.
 *
 * A past incident (`resolvedAt`) holds no service. Without the email it is a
 * backfill, like a past incident logged by hand: never announced, and
 * `notified_at` stays null. With it, the publish goes out quietly and its
 * one update, the resolution, is the email ("Resolved"), never a "new
 * incident" email for something already over.
 *
 * The caller recomputes the service (after setting what the check published).
 */
export async function insertMonitorIncident(
  tx: Transaction,
  input: MonitorIncidentInput
): Promise<typeof statusIncidents.$inferSelect> {
  const now = new Date()
  const past = input.resolvedAt !== undefined
  const backfilled = past && !input.notifySubscribers
  const emailsPublish = !past && input.notifySubscribers
  const emailsResolution = past && input.notifySubscribers
  const [created] = await tx
    .insert(statusIncidents)
    .values({
      kind: 'incident',
      title: input.title.trim().slice(0, 200) || 'Service disruption',
      status: past ? 'resolved' : 'investigating',
      impact: deriveImpact(input.components.map((c) => c.componentStatus)),
      startedAt: input.startedAt,
      resolvedAt: input.resolvedAt ?? null,
      backfilled,
      notifySubscribers: emailsPublish,
      notifiedAt: backfilled ? null : now,
      source: 'monitor',
      autoResolve: input.autoResolve,
      createdBy: input.createdBy,
    })
    .returning()
  await tx
    .insert(statusIncidentComponents)
    .values(input.components.map((c) => ({ incidentId: created.id, ...c })))
  const [update] = await tx
    .insert(statusIncidentUpdates)
    .values({
      incidentId: created.id,
      status: created.status,
      body: input.body,
      createdBy: input.createdBy,
      notifiedAt: emailsResolution ? now : null,
      ...(input.resolvedAt ? { createdAt: input.resolvedAt } : {}),
    })
    .returning({ id: statusIncidentUpdates.id })
  if (!backfilled) {
    const actor: EventActor = input.createdBy
      ? buildEventActor({ principalId: input.createdBy })
      : { type: 'service', displayName: 'monitor' }
    const { writeEventToOutbox } = await import('@/lib/server/events/outbox-dispatch')
    await writeEventToOutbox(
      statusPublishEvent(
        created,
        input.components.map((c) => c.componentId),
        actor
      ),
      tx
    )
    if (emailsResolution) {
      await writeStatusEvent(
        'status.incident_updated',
        actor,
        {
          incidentId: created.id,
          updateId: update.id,
          kind: created.kind,
          status: created.status,
          body: input.body,
          notifySubscribers: true,
        },
        tx
      )
    }
  }
  return created
}

// ============================================================================
// Update
// ============================================================================

export async function updateIncident(
  id: StatusIncidentId,
  input: UpdateStatusIncidentInput,
  options: { rescheduleOccurrence?: boolean } = {}
): Promise<StatusIncidentWithDetails> {
  const title = input.title !== undefined ? validateTitle(input.title) : undefined
  if (input.affectedComponents !== undefined && input.affectedComponents.length === 0) {
    throw new ValidationError('VALIDATION_ERROR', 'At least one affected component is required')
  }

  const existing = await retryOnDeadlock(() =>
    db.transaction(async (tx) => {
      const existing = await lockIncident(id, tx)

      const updateData: Record<string, unknown> = { updatedAt: new Date() }
      if (title !== undefined) updateData.title = title
      if (input.scheduledStartAt !== undefined) updateData.scheduledStartAt = input.scheduledStartAt
      if (input.scheduledEndAt !== undefined) updateData.scheduledEndAt = input.scheduledEndAt
      if (input.autoStart !== undefined) updateData.autoStart = input.autoStart
      if (input.autoComplete !== undefined) updateData.autoComplete = input.autoComplete

      // details_edited_at records a change a status feed item shows: the
      // title, the window or the services, compared with the locked row so a
      // stale save that reverts a change still counts. The editor autosaves its
      // whole sidebar, so a value sent back unchanged, or a change to
      // automation or impact alone, is not an edit a reader needs to hear about.
      const sameInstant = (a: Date | null, b: Date | null) =>
        (a?.getTime() ?? null) === (b?.getTime() ?? null)
      let detailsChanged =
        (title !== undefined && title !== existing.title) ||
        (input.scheduledStartAt !== undefined &&
          !sameInstant(input.scheduledStartAt, existing.scheduledStartAt)) ||
        (input.scheduledEndAt !== undefined &&
          !sameInstant(input.scheduledEndAt, existing.scheduledEndAt))

      if (input.scheduledStartAt !== undefined || input.scheduledEndAt !== undefined) {
        const nextStart =
          input.scheduledStartAt !== undefined ? input.scheduledStartAt : existing.scheduledStartAt
        const nextEnd =
          input.scheduledEndAt !== undefined ? input.scheduledEndAt : existing.scheduledEndAt
        // Clearing a bound of a window still scheduled would strand it, as at create.
        if (existing.kind === 'maintenance' && existing.status === 'scheduled') {
          assertWindowDated('scheduled', nextStart, nextEnd)
        }
        assertWindowOrder(nextStart, nextEnd)
      }
      // A window moved into the future must release its services even if the
      // scheduler started it between the window read and this incident lock.
      const postponed =
        options.rescheduleOccurrence &&
        existing.kind === 'maintenance' &&
        holdsComponents(existing.kind, existing.status) &&
        input.scheduledStartAt &&
        input.scheduledStartAt > new Date()
      if (postponed) {
        updateData.status = 'scheduled'
        updateData.autoStart = true
      }
      if (
        existing.kind === 'maintenance' &&
        (existing.status === 'scheduled' || postponed) &&
        input.scheduledStartAt
      ) {
        updateData.startedAt = input.scheduledStartAt
      }
      if (input.impactOverride !== undefined) {
        updateData.impactOverride = existing.kind === 'incident' && input.impactOverride
      }
      const impactOverride =
        (updateData.impactOverride as boolean | undefined) ?? existing.impactOverride

      // A link to a service deleted since is history: it stays as it is, and a
      // stale editor that sends the deleted service back doesn't relink it.
      let previousLinks: { componentId: StatusComponentId; componentStatus: string }[] = []
      let nextComponents = input.affectedComponents
      let live = new Set<StatusComponentId>()
      if (input.affectedComponents !== undefined) {
        previousLinks = await tx.query.statusIncidentComponents.findMany({
          where: eq(statusIncidentComponents.incidentId, id),
        })
        live = await liveComponentIds(
          [
            ...new Set([
              ...previousLinks.map((link) => link.componentId),
              ...input.affectedComponents.map((c) => c.componentId),
            ]),
          ],
          tx
        )
        await assertKnownComponents(
          input.affectedComponents.map((c) => c.componentId).filter((id) => !live.has(id)),
          tx
        )
        nextComponents = input.affectedComponents.filter((c) => live.has(c.componentId))
        // Every service sent has been deleted since the editor loaded: say so,
        // rather than that none was chosen.
        if (nextComponents.length === 0) {
          throw new ValidationError('VALIDATION_ERROR', DELETED_SERVICE_MESSAGE)
        }
        // Links to deleted services are kept either way, so only the live ones
        // can change: which services, and the status set on each. Of those,
        // only services every viewer of the page can see count: the stamp is
        // shared by every reader, so a change to a service gated to some
        // segments would tell everyone else that something they can't see
        // changed, and when.
        const seenByEveryone = new Set(
          (
            await tx
              .select({ id: statusComponents.id, segmentIds: statusComponents.segmentIds })
              .from(statusComponents)
              .where(
                and(
                  inArray(statusComponents.id, [...live]),
                  componentReadFilter('public', { includeDeleted: true })
                )
              )
          )
            .filter((component) => component.segmentIds.length === 0)
            .map((component) => component.id)
        )
        const before = new Map(
          previousLinks
            .filter((link) => seenByEveryone.has(link.componentId))
            .map((link) => [link.componentId, link.componentStatus])
        )
        const after = nextComponents.filter((c) => seenByEveryone.has(c.componentId))
        detailsChanged ||=
          after.length !== before.size ||
          after.some((c) => before.get(c.componentId) !== c.componentStatus)
      }
      // Stamped by the database's clock, the one that dates most updates, so
      // the feed's "edited after the latest update" never turns on clock skew.
      if (detailsChanged) updateData.detailsEditedAt = sql`now()`

      if (existing.kind === 'incident') {
        if (impactOverride) assertIncidentImpact(input.impact)
        if (impactOverride && input.impact !== undefined) {
          updateData.impact = input.impact
        } else if (!impactOverride && nextComponents) {
          updateData.impact = deriveImpact(nextComponents.map((c) => c.componentStatus))
        }
      }

      // A person's edit makes a monitor's incident theirs: its recovery then
      // only tells the team. A save that changes nothing it shows (the
      // editor's autosave) leaves it alone.
      if (
        existing.autoResolve &&
        (detailsChanged ||
          (updateData.impact !== undefined && updateData.impact !== existing.impact))
      ) {
        updateData.autoResolve = false
      }

      await tx.update(statusIncidents).set(updateData).where(eq(statusIncidents.id, id))
      if (existing.kind === 'maintenance') await settleMaintenanceStart(id, tx)

      if (nextComponents === undefined) {
        if (postponed) {
          const links = await tx.query.statusIncidentComponents.findMany({
            where: eq(statusIncidentComponents.incidentId, id),
          })
          await recomputeComponents(new Set(links.map((link) => link.componentId)), tx, {
            source: 'maintenance',
            incidentId: id,
          })
        }
        return existing
      }
      const replaced = previousLinks
        .map((link) => link.componentId)
        .filter((componentId) => live.has(componentId))
      if (replaced.length > 0) {
        await tx
          .delete(statusIncidentComponents)
          .where(
            and(
              eq(statusIncidentComponents.incidentId, id),
              inArray(statusIncidentComponents.componentId, replaced)
            )
          )
      }
      await tx.insert(statusIncidentComponents).values(
        nextComponents.map((c) => ({
          incidentId: id,
          componentId: c.componentId,
          componentStatus: c.componentStatus,
        }))
      )

      // Apply the new/changed target statuses live, if this row is holding
      // its services: not a window still scheduled, a resolved incident or a
      // completed window, whose services may have been set by hand since.
      if (holdsComponents(existing.kind, existing.status)) {
        const affected = new Set([
          ...replaced,
          ...nextComponents.map((component) => component.componentId),
        ])
        await recomputeComponents(affected, tx, {
          source: existing.kind === 'incident' ? 'incident' : 'maintenance',
          incidentId: id,
        })
      }
      return existing
    })
  )

  if (
    existing.kind === 'maintenance' &&
    (input.scheduledStartAt !== undefined ||
      input.scheduledEndAt !== undefined ||
      input.autoStart !== undefined ||
      input.autoComplete !== undefined)
  ) {
    await cancelMaintenanceJobs(existing).catch((err) =>
      log.error({ err, incident_id: id }, 'failed to cancel previous maintenance schedule')
    )
    const refreshed = await requireIncident(id)
    await enqueueMaintenanceJobs(refreshed).catch((err) =>
      log.error({ err, incident_id: id }, 'failed to reschedule maintenance jobs')
    )
  }

  return getStatusIncidentById(id)
}

// ============================================================================
// Post update / lifecycle
// ============================================================================

/**
 * Whether a person posted this incident, which lifts the hold on the Resolved
 * email of an incident shorter than SHORT_INCIDENT_MS. Every incident is
 * posted by someone, in the editor or through the API, except one a monitor
 * posted with no person (no `created_by`): that is the one the hold is for.
 */
export function postedByPerson(incident: typeof statusIncidents.$inferSelect): boolean {
  return incident.source !== 'monitor' || incident.createdBy !== null
}

/**
 * The body of postIncidentUpdate, on the caller's transaction: lock the
 * incident row, post the timeline row, move the status, recompute the
 * services it moves and write the events. A monitor's recovery and reopen
 * run it on the transaction that already holds the monitor's state and
 * downtime rows, so the lock order stays monitor state, downtime, incident,
 * services. The caller has checked the input against the row's kind.
 *
 * An update by a person (`author.principalId`) turns `auto_resolve` off: the
 * incident is theirs now, and a monitor's recovery only tells the team.
 */
export async function applyIncidentUpdate(
  tx: Transaction,
  id: StatusIncidentId,
  input: PostIncidentUpdateInput,
  author: { principalId: PrincipalId | null },
  actor: EventActor
) {
  const existing = await lockIncident(id, tx)
  return updateLockedIncident(tx, existing, input, author, actor)
}

async function updateLockedIncident(
  tx: Transaction,
  existing: StatusIncidentRow,
  input: PostIncidentUpdateInput,
  author: { principalId: PrincipalId | null },
  actor: EventActor
) {
  const { id } = existing
  const { body } = input
  const wasTerminal = existing.status === TERMINAL_STATUS[existing.kind]
  const becomesTerminal = input.status === TERMINAL_STATUS[existing.kind]
  // Moving a resolved incident or completed window back to an earlier
  // stage reopens it: clearing resolvedAt takes it out of resolved history
  // and puts it back in the open lists (and an incident in the public
  // active list), and it holds its services again. Resolving it later
  // stamps a fresh resolvedAt.
  const reopens = wasTerminal && !becomesTerminal
  // Posting 'in_progress' (or 'verifying') on a still-'scheduled' window
  // is a real start: record it in started_at, apply component statuses,
  // and re-arm the auto-complete job, the same effects as
  // handleMaintenanceStart but with the admin's own words as the single
  // timeline row instead of the scheduler's canned copy. The planned
  // window stays as planned, so the public page keeps showing it and
  // completion still fires at its end. A window the scheduler started
  // first is no longer scheduled here, so the post is a plain update.
  const startsMaintenance =
    existing.kind === 'maintenance' &&
    existing.status === 'scheduled' &&
    holdsComponents(existing.kind, input.status)
  const unschedulesMaintenance =
    existing.kind === 'maintenance' &&
    existing.status !== 'scheduled' &&
    input.status === 'scheduled'
  // A terminal update releases the services the row was holding; one
  // that wasn't holding them (a window completed before it started, a
  // note on a resolved incident) leaves them as they are. With the
  // partial-recovery box ticked, the services keep the status this row
  // applied (keepAppliedStatus). Any other move recomputes them only when it
  // changes whether the row holds them (a start, a reopen, a window moved
  // back to scheduled).
  const heldBefore = holdsComponents(existing.kind, existing.status)
  const recomputesComponents = becomesTerminal
    ? heldBefore
    : heldBefore !== holdsComponents(existing.kind, input.status)

  const now = new Date()
  const updateData: Record<string, unknown> = { status: input.status, updatedAt: now }
  if (author.principalId && existing.autoResolve) updateData.autoResolve = false
  if (becomesTerminal && (!wasTerminal || !existing.resolvedAt)) {
    updateData.resolvedAt = now
  }
  if (reopens) {
    updateData.resolvedAt = null
  }
  if (startsMaintenance) {
    updateData.startedAt = now
  }
  // A window that isn't running holds its planned start in started_at.
  // Moved back to scheduled, it takes the plan again; completed straight
  // from scheduled, it keeps the plan as when it began (migration 0298
  // dates old rows the same way), unless the plan is still ahead: it
  // can't have started after it finished.
  if (unschedulesMaintenance && existing.scheduledStartAt) {
    updateData.startedAt = existing.scheduledStartAt
  }
  if (
    existing.kind === 'maintenance' &&
    existing.status === 'scheduled' &&
    becomesTerminal &&
    existing.startedAt > now
  ) {
    updateData.startedAt = now
  }
  // A window moved back across a boundary that has already passed would
  // be pushed straight forward again by the scheduler's sweep
  // (re-completed, or re-started). Switch that automation off; the admin
  // moves it on from the editor instead.
  if (existing.kind === 'maintenance' && (reopens || unschedulesMaintenance)) {
    if (existing.autoComplete && existing.scheduledEndAt && existing.scheduledEndAt <= now) {
      updateData.autoComplete = false
    }
    if (
      input.status === 'scheduled' &&
      existing.autoStart &&
      existing.scheduledStartAt &&
      existing.scheduledStartAt <= now
    ) {
      updateData.autoStart = false
    }
  }

  // "Notify subscribers": the poster's choice, or the default for this
  // move, within the limits. It is stamped on the update row in the
  // transaction that writes the one event carrying it, so an update is
  // announced to subscribers at most once.
  const notifySubscribers = updateEmailAllowed({
    requested:
      input.notifySubscribers ??
      defaultNotifyOnUpdate({
        kind: existing.kind,
        fromStatus: existing.status,
        toStatus: input.status,
        backfilled: existing.backfilled,
        publishEmailed: existing.notifySubscribers,
      }),
    kind: existing.kind,
    toStatus: input.status,
    backfilled: existing.backfilled,
    startedAt: (updateData.startedAt as Date | undefined) ?? existing.startedAt,
    resolvedAt:
      'resolvedAt' in updateData ? (updateData.resolvedAt as Date | null) : existing.resolvedAt,
    postedByPerson: postedByPerson(existing),
  })

  await requireTemplate(tx, input.templateId)
  const [posted] = await tx
    .insert(statusIncidentUpdates)
    .values({
      incidentId: id,
      status: input.status,
      body,
      createdBy: author.principalId,
      templateId: input.templateId ?? null,
      notifiedAt: notifySubscribers ? now : null,
      // A start is dated at the instant it records in started_at.
      ...(startsMaintenance ? { createdAt: now } : {}),
    })
    .returning({ id: statusIncidentUpdates.id })
  await tx.update(statusIncidents).set(updateData).where(eq(statusIncidents.id, id))
  if (existing.kind === 'maintenance') await settleMaintenanceStart(id, tx)
  // Resolving sends the planned reply to the linked support conversations,
  // once per resolve: the update's id names it.
  if (existing.kind === 'incident' && becomesTerminal && !wasTerminal) {
    await scheduleLinkedReplies(tx, { incidentId: id }, { key: posted.id })
  }

  if (recomputesComponents) {
    const links = await tx.query.statusIncidentComponents.findMany({
      where: eq(statusIncidentComponents.incidentId, id),
    })
    if (becomesTerminal && input.skipRestore) await keepAppliedStatus(id, tx)
    await recomputeComponents(
      links.map((link) => link.componentId),
      tx,
      {
        source: existing.kind === 'incident' ? 'incident' : 'maintenance',
        incidentId: id,
      }
    )
  }

  await writeStatusEvent(
    'status.incident_updated',
    actor,
    {
      incidentId: id,
      updateId: posted.id,
      kind: existing.kind,
      status: input.status,
      previousStatus: existing.status,
      body,
      notifySubscribers,
    },
    tx
  )
  // The window's own transition events, which the scheduler writes when it
  // makes the same move. Each path claims the move from the row's status
  // under the same lock, so a transition is announced once whoever made it.
  const completesMaintenance = existing.kind === 'maintenance' && becomesTerminal && !wasTerminal
  const transition = startsMaintenance
    ? 'status.maintenance_started'
    : completesMaintenance
      ? 'status.maintenance_completed'
      : null
  if (transition) {
    const links = await tx.query.statusIncidentComponents.findMany({
      where: eq(statusIncidentComponents.incidentId, id),
      columns: { componentId: true },
    })
    await writeStatusEvent(
      transition,
      actor,
      {
        incidentId: id,
        title: existing.title,
        componentIds: links.map((l) => l.componentId),
      },
      tx
    )
  }
  return {
    existing,
    updateId: posted.id,
    startsMaintenance,
    rearmsMaintenance: existing.kind === 'maintenance' && (reopens || unschedulesMaintenance),
    updateData,
  }
}

function checkedUpdate(current: StatusIncidentRow, input: PostIncidentUpdateInput) {
  const body = validateBody(input.body)
  assertStatusMatchesKind(current.kind, input.status)
  if (current.backfilled) assertBackfillStaysResolved(current.kind, input.status, true)
  return { ...input, body }
}

/** A workflow acts on an earlier transition. Check its precondition under
 * the same lock as human edits and commit the run receipt with the post. */
export async function updateIncidentIfCurrent(
  tx: Transaction,
  id: StatusIncidentId,
  input: PostIncidentUpdateInput,
  actor: EventActor,
  current: (row: StatusIncidentRow) => Promise<boolean>
) {
  const existing = await lockIncident(id, tx)
  if (existing.kind !== 'incident' || !(await current(existing))) return null
  const result = await updateLockedIncident(
    tx,
    existing,
    checkedUpdate(existing, input),
    { principalId: null },
    actor
  )
  return result.updateId
}

export async function postIncidentUpdate(
  id: StatusIncidentId,
  input: PostIncidentUpdateInput,
  /** `via` names what wrote an update no person wrote (a workflow), on its event. */
  author: { principalId: PrincipalId | null; via?: 'workflow' }
): Promise<StatusIncidentWithDetails> {
  // A row's kind and whether it was backfilled never change, so the input is
  // checked against them before the transaction opens. Everything else is
  // decided from the row as locked inside it.
  const checked = checkedUpdate(await requireIncident(id), input)

  const actor: EventActor = author.principalId
    ? buildEventActor({ principalId: author.principalId })
    : author.via
      ? { type: 'service', displayName: author.via, service: author.via }
      : { type: 'service', displayName: 'system' }

  // The timeline row, the status change, the component statuses it moves and
  // the events announcing it commit together, so a failure part-way can't
  // leave an incident marked resolved while some of its services were never
  // restored, or a status that moved with no event to say so.
  const { existing, startsMaintenance, rearmsMaintenance, updateData } = await retryOnDeadlock(() =>
    db.transaction((tx) => applyIncidentUpdate(tx, id, checked, author, actor))
  )

  if (startsMaintenance) {
    await cancelMaintenanceJobs(existing).catch((err) =>
      log.error({ err, incident_id: id }, 'failed to cancel maintenance jobs on manual start')
    )
    await enqueueMaintenanceJobs({ ...existing, status: input.status }).catch((err) =>
      log.error({ err, incident_id: id }, 'failed to re-enqueue maintenance jobs on manual start')
    )
  } else if (rearmsMaintenance) {
    // Reopened or moved back: queue whichever boundaries are still ahead.
    await enqueueMaintenanceJobs({
      ...existing,
      ...(updateData as Partial<typeof existing>),
      status: input.status,
    }).catch((err) =>
      log.error({ err, incident_id: id }, 'failed to re-enqueue maintenance jobs on reopen')
    )
  }

  return getStatusIncidentById(id)
}

/** Soft delete. Cancels any pending maintenance automation jobs and releases
 *  the services the incident was holding, if it was holding any. */
export async function deleteIncident(id: StatusIncidentId): Promise<void> {
  const existing = await requireIncident(id)

  if (existing.kind === 'maintenance') {
    await cancelMaintenanceJobs(existing).catch((err) =>
      log.error({ err, incident_id: id }, 'failed to cancel maintenance jobs on delete')
    )
  }

  await retryOnDeadlock(() =>
    db.transaction(async (tx) => {
      const result = await tx
        .update(statusIncidents)
        .set({ deletedAt: new Date() })
        .where(and(eq(statusIncidents.id, id), isNull(statusIncidents.deletedAt)))
        .returning()

      const [deleted] = result
      if (!deleted) {
        throw new NotFoundError('STATUS_INCIDENT_NOT_FOUND', `Status incident ${id} not found`)
      }

      // A deleted incident no longer holds its services down: recompute each
      // one from whatever is still open (recompute's active set skips deleted
      // rows), or an active incident's services would stay degraded forever.
      // A row that wasn't holding them (a window still scheduled, a resolved
      // incident, a completed window) leaves them as they are, so a status set
      // by hand or through the API since is kept. The delete locked the row,
      // so the status it returns is current (see lockIncident).
      if (!holdsComponents(deleted.kind, deleted.status)) return
      const links = await tx.query.statusIncidentComponents.findMany({
        where: eq(statusIncidentComponents.incidentId, id),
      })
      await recomputeComponents(
        links.map((link) => link.componentId),
        tx,
        { source: deleted.kind === 'incident' ? 'incident' : 'maintenance', incidentId: id }
      )
    })
  )
}

/**
 * Danger-zone reset (Status Product Spec §8): hard-deletes all resolved
 * incidents/maintenance (their updates + affected-component links cascade) and
 * the entire component status-event log that uptime bars derive from.
 * Components, groups, templates, subscriptions, and any still-open incident
 * are left untouched. Returns the counts removed.
 */
export async function clearStatusHistory(): Promise<{ incidents: number; events: number }> {
  const { removedIncidents, removedEvents } = await db.transaction(async (tx) => {
    const removedIncidents = await tx
      .delete(statusIncidents)
      .where(isNotNull(statusIncidents.resolvedAt))
      .returning({ id: statusIncidents.id })

    // A service that is not operational now keeps the newest event behind its
    // status (an open incident or a status set by hand still holds it), or its
    // uptime would read operational while it is down. Everything else goes.
    const removedEvents = await tx
      .delete(statusComponentEvents)
      .where(
        sql`${statusComponentEvents.id} NOT IN (
          SELECT DISTINCT ON (e.component_id) e.id
          FROM status_component_events e
          JOIN status_components ON status_components.id = e.component_id
          WHERE status_components.status <> 'operational' AND ${componentReadFilter('team')}
          ORDER BY e.component_id, e.created_at DESC, e.id DESC
        )`
      )
      .returning({ id: statusComponentEvents.id })
    return { removedIncidents, removedEvents }
  })

  log.info(
    { incidents: removedIncidents.length, events: removedEvents.length },
    'cleared status history'
  )
  return { incidents: removedIncidents.length, events: removedEvents.length }
}

// ============================================================================
// Read
// ============================================================================

async function requireIncident(id: StatusIncidentId) {
  const existing = await db.query.statusIncidents.findFirst({
    where: and(eq(statusIncidents.id, id), isNull(statusIncidents.deletedAt)),
  })
  if (!existing) {
    throw new NotFoundError('STATUS_INCIDENT_NOT_FOUND', `Status incident ${id} not found`)
  }
  return existing
}

export async function getStatusIncidentById(
  id: StatusIncidentId
): Promise<StatusIncidentWithDetails> {
  const [detail] = await incidentDetails([await requireIncident(id)])
  return detail
}

/** Read the team's service links and updates once for the entire page. */
async function incidentDetails(
  incidents: StatusIncidentRow[]
): Promise<StatusIncidentWithDetails[]> {
  if (!incidents.length) return []
  const ids = incidents.map((incident) => incident.id)
  const links = await db
    .select({
      incidentId: statusIncidentComponents.incidentId,
      componentId: statusIncidentComponents.componentId,
      componentStatus: statusIncidentComponents.componentStatus,
      name: statusComponents.name,
      segmentIds: statusComponents.segmentIds,
    })
    .from(statusIncidentComponents)
    .innerJoin(statusComponents, eq(statusIncidentComponents.componentId, statusComponents.id))
    // A deleted service is off the page and out of the picker; leaving it out
    // here keeps the editor from resubmitting it on every autosave.
    .where(and(inArray(statusIncidentComponents.incidentId, ids), componentReadFilter('team')))
    // Page order, so the editor and every reader list the services alike.
    .orderBy(asc(statusComponents.position), asc(statusComponents.id))

  const updates = await db.query.statusIncidentUpdates.findMany({
    where: inArray(statusIncidentUpdates.incidentId, ids),
    orderBy: [asc(statusIncidentUpdates.createdAt), asc(statusIncidentUpdates.id)],
  })

  const details = incidents.map((incident): StatusIncidentWithDetails => ({
    id: incident.id,
    kind: incident.kind,
    title: incident.title,
    status: incident.status,
    impact: incident.impact,
    impactOverride: incident.impactOverride,
    scheduledStartAt: incident.scheduledStartAt,
    scheduledEndAt: incident.scheduledEndAt,
    autoStart: incident.autoStart,
    autoComplete: incident.autoComplete,
    startedAt: incident.startedAt,
    resolvedAt: incident.resolvedAt,
    backfilled: incident.backfilled,
    notifiedAt: incident.notifiedAt,
    notifySubscribers: incident.notifySubscribers,
    notifiedRecipientCount: incident.notifiedRecipientCount,
    createdBy: incident.createdBy,
    createdAt: incident.createdAt,
    updatedAt: incident.updatedAt,
    affectedComponents: [],
    updates: [],
  }))
  const byId = new Map(details.map((detail) => [detail.id, detail]))
  for (const { incidentId, ...link } of links) byId.get(incidentId)!.affectedComponents.push(link)
  for (const update of updates) byId.get(update.incidentId)!.updates.push(update)
  return details
}

/** Like getStatusIncidentById, but null for a deleted or unknown incident
 *  instead of a NotFoundError, for a reader that shows "not found" itself. */
export async function findStatusIncidentById(
  id: StatusIncidentId
): Promise<StatusIncidentWithDetails | null> {
  // The id can come from a link. One that isn't an incident id names no
  // incident, and converting it for the query would throw.
  if (!isTypeId(id, 'status_incident')) return null
  try {
    return await getStatusIncidentById(id)
  } catch (err) {
    if (err instanceof NotFoundError) return null
    throw err
  }
}

export async function listStatusIncidents(
  params: ListStatusIncidentsParams
): Promise<StatusIncidentListResult> {
  const { kind, state = 'all', statuses, order = 'newest', search, cursor, limit = 20 } = params
  const conditions = [isNull(statusIncidents.deletedAt)]
  if (kind) conditions.push(eq(statusIncidents.kind, kind))
  if (state === 'active') conditions.push(isNull(statusIncidents.resolvedAt))
  if (state === 'resolved') conditions.push(isNotNull(statusIncidents.resolvedAt))
  if (statuses) conditions.push(inArray(statusIncidents.status, statuses))
  const term = search?.trim()
  if (term) {
    const pattern = `%${term}%`
    // Title OR any update body — operators search for error codes and
    // phrases that only appear in updates, not titles.
    conditions.push(
      or(
        ilike(statusIncidents.title, pattern),
        // Raw names for the updates table: the relational query builder
        // below rewrites every column object onto the incidents alias.
        sql`EXISTS (
          SELECT 1 FROM status_incident_updates siu
          WHERE siu.incident_id = ${statusIncidents.id}
            AND siu.body ILIKE ${pattern}
        )`
      )!
    )
  }

  if (cursor) {
    // The cursor walks the newest-first order only.
    if (order !== 'newest') throw new Error('listStatusIncidents pages only newest first')
    const after = await earlierRows(statusIncidents, cursor, { strictCursor: false })
    if (after) conditions.push(after)
  }

  const rows = await db.query.statusIncidents.findMany({
    columns: { id: true },
    where: and(...conditions),
    orderBy:
      order === 'soonest'
        ? [sql`${statusIncidents.scheduledStartAt} asc nulls last`, asc(statusIncidents.id)]
        : [desc(statusIncidents.createdAt), desc(statusIncidents.id)],
    limit: limit + 1,
  })

  const hasMore = rows.length > limit
  const items = hasMore ? rows.slice(0, limit) : rows
  // Recheck deletion at detail time and keep the cursor and order from
  // the original page, even if a row disappeared between the two reads.
  const live = items.length
    ? await db.query.statusIncidents.findMany({
        where: and(
          inArray(
            statusIncidents.id,
            items.map((row) => row.id)
          ),
          isNull(statusIncidents.deletedAt)
        ),
      })
    : []
  const byId = new Map(live.map((row) => [row.id, row]))
  const details = await incidentDetails(items.flatMap(({ id }) => byId.get(id) ?? []))

  return {
    items: details,
    nextCursor: hasMore && items.length > 0 ? items[items.length - 1].id : null,
    hasMore,
  }
}

// ============================================================================
// Publish notification (changelog notifyChangelogPublished pattern)
// ============================================================================

type StatusIncidentRow = typeof statusIncidents.$inferSelect

/**
 * The creation event's type and payload for a published incident or
 * maintenance window. The payload says whether subscribers are emailed, which
 * is all the subscriber fan-out reads; webhooks and workflows get the event
 * either way.
 */
function statusPublishPayload(row: StatusIncidentRow, componentIds: string[]) {
  return {
    type: (row.kind === 'incident'
      ? 'status.incident_created'
      : 'status.maintenance_scheduled') as StatusIncidentPublishedType,
    data: {
      incident: {
        id: row.id,
        kind: row.kind,
        title: row.title,
        status: row.status,
        impact: row.impact,
        scheduledStartAt: row.scheduledStartAt?.toISOString() ?? null,
        scheduledEndAt: row.scheduledEndAt?.toISOString() ?? null,
        startedAt: row.startedAt.toISOString(),
        componentIds,
        notifySubscribers: row.notifySubscribers,
      },
    },
  }
}

type StatusIncidentPublishedType = 'status.incident_created' | 'status.maintenance_scheduled'

/** The creation event as an envelope, for writing on the caller's transaction. */
function statusPublishEvent(
  row: StatusIncidentRow,
  componentIds: string[],
  actor: EventActor
): EventData {
  const { type, data } = statusPublishPayload(row, componentIds)
  return {
    id: globalThis.crypto.randomUUID(),
    type,
    timestamp: new Date().toISOString(),
    actor,
    data,
  } as unknown as EventData
}

/**
 * Announce a published incident/maintenance exactly once, for rows an older
 * version left unclaimed: createIncident now stamps `notified_at` and writes
 * the event itself. Atomically claims via `notified_at` in the same
 * transaction as the event, gated on `backfilled = false` so a backfilled row
 * can never be claimed (Status Product Spec §2), and on `notify_subscribers`
 * so a row published with "Email subscribers" unchecked is never claimed.
 */
export async function notifyStatusIncidentPublished(
  id: StatusIncidentId,
  actor: EventActor
): Promise<boolean> {
  try {
    // The claim and the event commit together: a failed write rolls the claim
    // back, so the row stays unclaimed for the sweep, and a claim that holds
    // always has its event.
    return await db.transaction(async (tx) => {
      const [claimed] = await tx
        .update(statusIncidents)
        .set({ notifiedAt: new Date() })
        .where(
          and(
            eq(statusIncidents.id, id),
            isNull(statusIncidents.notifiedAt),
            eq(statusIncidents.backfilled, false),
            eq(statusIncidents.notifySubscribers, true),
            isNull(statusIncidents.deletedAt)
          )
        )
        .returning()
      if (!claimed) return false

      const links = await tx.query.statusIncidentComponents.findMany({
        where: eq(statusIncidentComponents.incidentId, id),
        columns: { componentId: true },
      })
      const { writeEventToOutbox } = await import('@/lib/server/events/outbox-dispatch')
      await writeEventToOutbox(
        statusPublishEvent(
          claimed,
          links.map((l) => l.componentId),
          actor
        ),
        tx
      )
      return true
    })
  } catch (err) {
    log.error({ err, incident_id: id }, 'failed to dispatch status publish event')
    return false
  }
}

/** How old an unclaimed row must be before the sweep announces it. This
 *  version stamps a row in the transaction that inserts it, so the sweep only
 *  finds rows an older version left unclaimed. Leaving the newest alone also
 *  keeps it from racing a publish in flight: an older version publishing
 *  without the email inserts the row (notify_subscribers then defaults to
 *  true) and stamps notified_at a moment later. */
const NOTIFY_SWEEP_MIN_AGE_MS = 2 * 60 * 1000

/**
 * Safety net for publish notifications, mirroring
 * `reconcileChangelogNotifications`. Finds live, unclaimed, non-backfilled
 * incidents/maintenance whose publisher asked for the email, published at
 * least NOTIFY_SWEEP_MIN_AGE_MS ago, and announces each.
 */
export async function reconcileStatusNotifications(): Promise<number> {
  const due = await db
    .select({ id: statusIncidents.id, createdBy: statusIncidents.createdBy })
    .from(statusIncidents)
    .where(
      and(
        isNull(statusIncidents.notifiedAt),
        eq(statusIncidents.backfilled, false),
        eq(statusIncidents.notifySubscribers, true),
        isNull(statusIncidents.deletedAt),
        lte(statusIncidents.createdAt, new Date(Date.now() - NOTIFY_SWEEP_MIN_AGE_MS))
      )
    )
    .orderBy(asc(statusIncidents.createdAt))
    .limit(100)

  let notified = 0
  for (const row of due) {
    const actor: EventActor = row.createdBy
      ? buildEventActor({ principalId: row.createdBy })
      : { type: 'service', displayName: 'scheduler' }
    if (await notifyStatusIncidentPublished(row.id, actor)) notified++
  }
  return notified
}

// ============================================================================
// Templates
// ============================================================================

function toTemplateRow(
  row: typeof statusIncidentTemplates.$inferSelect,
  usageCount = 0
): StatusIncidentTemplateRow {
  return {
    id: row.id,
    name: row.name,
    title: row.title,
    body: row.body,
    impact: row.impact,
    componentIds: row.componentIds as StatusComponentId[],
    usageCount,
  }
}

export async function listStatusIncidentTemplates(): Promise<StatusIncidentTemplateRow[]> {
  const rows = await db.query.statusIncidentTemplates.findMany({
    orderBy: [asc(statusIncidentTemplates.name)],
  })

  // Derived usage: one update row per use, provenance survives edits and is
  // nulled on template delete, so counts can never drift.
  const usageRows = await db
    .select({
      templateId: statusIncidentUpdates.templateId,
      count: sql<number>`count(*)::int`,
    })
    .from(statusIncidentUpdates)
    .where(isNotNull(statusIncidentUpdates.templateId))
    .groupBy(statusIncidentUpdates.templateId)
  const usageByTemplate = new Map(usageRows.map((r) => [r.templateId, r.count]))

  // A template can still name a service deleted after it was saved. Offer
  // only the live ones, or applying it would submit a service that no longer
  // exists.
  const live = await liveComponentIds(
    [...new Set(rows.flatMap((r) => r.componentIds))] as StatusComponentId[],
    db
  )

  return rows.map((row) =>
    toTemplateRow(
      { ...row, componentIds: row.componentIds.filter((id) => live.has(id as StatusComponentId)) },
      usageByTemplate.get(row.id) ?? 0
    )
  )
}

export async function createStatusIncidentTemplate(
  input: CreateStatusIncidentTemplateInput
): Promise<StatusIncidentTemplateRow> {
  const name = validateTemplateName(input.name)
  const title = validateTitle(input.title)
  const body = validateBody(input.body)

  const [row] = await db
    .insert(statusIncidentTemplates)
    .values({
      name,
      title,
      body,
      impact: input.impact ?? 'minor',
      componentIds: input.componentIds ?? [],
    })
    .returning()

  return toTemplateRow(row)
}

export async function updateStatusIncidentTemplate(
  id: StatusIncidentTemplateId,
  input: UpdateStatusIncidentTemplateInput
): Promise<StatusIncidentTemplateRow> {
  const existing = await db.query.statusIncidentTemplates.findFirst({
    where: eq(statusIncidentTemplates.id, id),
  })
  if (!existing) {
    throw new NotFoundError('STATUS_TEMPLATE_NOT_FOUND', `Status incident template ${id} not found`)
  }

  const updateData: Record<string, unknown> = { updatedAt: new Date() }
  if (input.name !== undefined) updateData.name = validateTemplateName(input.name)
  if (input.title !== undefined) updateData.title = validateTitle(input.title)
  if (input.body !== undefined) updateData.body = validateBody(input.body)
  if (input.impact !== undefined) updateData.impact = input.impact
  if (input.componentIds !== undefined) updateData.componentIds = input.componentIds

  const [updated] = await db
    .update(statusIncidentTemplates)
    .set(updateData)
    .where(eq(statusIncidentTemplates.id, id))
    .returning()

  return toTemplateRow(updated)
}

export async function deleteStatusIncidentTemplate(id: StatusIncidentTemplateId): Promise<void> {
  const result = await db
    .delete(statusIncidentTemplates)
    .where(eq(statusIncidentTemplates.id, id))
    .returning({ id: statusIncidentTemplates.id })

  if (result.length === 0) {
    throw new NotFoundError('STATUS_TEMPLATE_NOT_FOUND', `Status incident template ${id} not found`)
  }
}
