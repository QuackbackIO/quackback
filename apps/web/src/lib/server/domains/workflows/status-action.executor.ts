/**
 * Applies one step of a status workflow's run (status-dispatcher.ts). Status
 * steps act on the triggering monitor or incident, never a conversation:
 *
 * - `notify_team` rings the bell for the chosen teammates who still manage or
 *   publish the status page: a monitor trigger as its alert, worded as the
 *   alert is; an incident trigger as the incident.
 * - `post_to_chat` queues the triggering event to one channel of a connected
 *   chat integration, so it reads as that integration's message for the
 *   event. The step itself is the authority to send (sync/hooks.ts checks it
 *   again at delivery); a channel also mapped to the event gets it once.
 * - `post_status_incident` posts the monitor's Not posted incident with no
 *   person, through the unattended post guard (postDowntimeUnattended).
 * - `snooze_status_incident` moves its time to post, snoozed by no one.
 * - `add_status_incident_update` posts an update on the incident, or on the
 *   incident the monitor's downtime was posted as.
 * - `send_webhook` posts the run's facts, signed, as a conversation
 *   workflow's webhook step does.
 *
 * Runs carry the workflow's bounded authority widened by
 * STATUS_ACTION_PERMISSIONS, and a step that changes the status page checks
 * it; who may put such a step in a workflow is checked at save
 * (workflow-subject.ts).
 */
import type {
  PrincipalId,
  StatusGroupDraftId,
  StatusMonitorDowntimeId,
  IntegrationId,
} from '@quackback/ids'
import {
  and,
  db,
  eq,
  inArray,
  inAppNotifications,
  sql,
  integrations,
  principal,
  statusMonitorDowntimes,
  type Workflow,
  type WorkflowRun,
} from '@/lib/server/db'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import type { Actor } from '@/lib/server/policy/types'
import { boundedServiceActor } from '@/lib/server/policy/service-actor'
import { permissionsForPrincipals } from '@/lib/server/policy/permissions'
import { truncate } from '@/lib/shared/utils/string'
import {
  monitorAlertHeadline,
  monitorAlertStatusLine,
  utcClock,
} from '@/lib/shared/status-monitor-alert'
import type { CreateNotificationInput, NotificationType } from '@/lib/server/domains/notifications'
import { AUTOMATION_PERMISSIONS } from './workflow-actor-permissions'
import {
  deliverWorkflowWebhook,
  type StatusWorkflowAction,
  type WorkflowAction,
} from './action.executor'
import type { StatusTrigger } from './status-trigger'
import type { DispatchProgress } from './workflow-dispatch-progress'
import { incidentChangeKey } from '@/lib/server/events/status-change'
import { monitorRecovered } from '@/lib/server/domains/status/status.monitor-recovery'
import { commitStatusEffect, publishCurrentUpdate } from './status-publication'
import type { StatusFacts } from './status-dispatcher'

/** The chat integrations a workflow's chat step can post to. */
export const CHAT_STEP_INTEGRATION_TYPES: readonly string[] = ['slack', 'discord', 'teams', 'ntfy']

export interface ChatStepApp {
  integrationId: IntegrationId
  type: string
  /** The channels this app already posts to, from its channel mappings. */
  channels: string[]
}

/** The connected chat apps a chat step can post to, with the channels each already uses. */
export async function listChatStepApps(): Promise<ChatStepApp[]> {
  const rows = await db.query.integrations.findMany({
    where: and(
      eq(integrations.status, 'active'),
      inArray(integrations.integrationType, [...CHAT_STEP_INTEGRATION_TYPES])
    ),
    with: { eventMappings: { columns: { actionConfig: true } } },
    columns: { id: true, integrationType: true, config: true },
  })
  return rows.map((row) => {
    const fallback = (row.config as { channelId?: unknown } | null)?.channelId
    const channels = new Set<string>()
    for (const m of row.eventMappings) {
      const id = (m.actionConfig as { channelId?: unknown } | null)?.channelId ?? fallback
      if (typeof id === 'string' && id) channels.add(id)
    }
    return { integrationId: row.id, type: row.integrationType, channels: [...channels].sort() }
  })
}

/**
 * The widening a status run carries over the workflow ceiling: exactly what
 * posting, snoozing and updating an incident need.
 */
export const STATUS_ACTION_PERMISSIONS: ReadonlySet<PermissionKey> = new Set([
  PERMISSIONS.STATUS_PAGE_PUBLISH,
])

export type StatusRunAction =
  StatusWorkflowAction | Extract<WorkflowAction, { type: 'send_webhook' }>

const STATUS_RUN_ACTION_TYPES: ReadonlySet<string> = new Set([
  'notify_team',
  'post_to_chat',
  'post_status_incident',
  'snooze_status_incident',
  'add_status_incident_update',
  'send_webhook',
])

export function isStatusRunAction(action: WorkflowAction): action is StatusRunAction {
  return STATUS_RUN_ACTION_TYPES.has(action.type)
}

export interface StatusActionContext {
  trigger: StatusTrigger
  facts: StatusFacts
  workflow: Pick<Workflow, 'id' | 'name'>
  run: WorkflowRun
  index: number
  retryPost?: boolean
  previousUpdateId?: string
  progress?: DispatchProgress
  nodeId: string
  /** Defaults to the run's own authority. */
  actor?: Actor
}

/** The authority a status run acts with. */
export function statusRunActor(): Actor {
  return boundedServiceActor(new Set([...AUTOMATION_PERMISSIONS, ...STATUS_ACTION_PERMISSIONS]))
}

function requirePublish(actor: Actor): void {
  if (!actor.permissions?.has(PERMISSIONS.STATUS_PAGE_PUBLISH)) {
    throw new Error(`This step requires the '${PERMISSIONS.STATUS_PAGE_PUBLISH}' permission`)
  }
}

/** Atomic effects include their checkpoint. Other actions return a short label. */
export async function applyStatusAction(action: StatusRunAction, ctx: StatusActionContext) {
  const actor = ctx.actor ?? statusRunActor()
  switch (action.type) {
    case 'notify_team':
      return notifyTeam(action.principalIds, ctx)
    case 'post_to_chat':
      return postToChat(action.integrationId, action.channelId, ctx)
    case 'post_status_incident': {
      requirePublish(actor)
      const downtimeId = requireDowntime(ctx)
      const { postDowntimeUnattended, hasPostedIncident } =
        await import('@/lib/server/domains/status/status.monitor-requested-post')
      if (ctx.retryPost) {
        const { confirmedAt, groupDraftId } = ctx.trigger.event.data as {
          confirmedAt?: string
          groupDraftId?: StatusGroupDraftId
        }
        if (!confirmedAt || !Number.isFinite(Date.parse(confirmedAt)))
          throw new Error('The incident is not waiting to be posted')
        const retryPost = {
          id: downtimeId,
          componentId: ctx.trigger.componentIds[0]!,
          confirmedAt: new Date(confirmedAt),
          groupDraftId,
        }
        const outcome = await postDowntimeUnattended(downtimeId, { retryPost })
        return commitStatusEffect(ctx.run, ctx.index, async (tx) => {
          if (!(await hasPostedIncident(tx, retryPost)))
            throw new Error('The incident is not waiting to be posted')
          return outcome === 'posted' ? {} : { skipped: 'already_posted' }
        })
      }
      const outcome = await postDowntimeUnattended(downtimeId)
      if (outcome === 'skipped') throw new Error('The incident is not waiting to be posted')
      return outcome
    }
    case 'snooze_status_incident': {
      requirePublish(actor)
      const { snoozeDowntime } = await import('@/lib/server/domains/status/status.monitor-post')
      const until = new Date(Date.now() + action.minutes * 60_000)
      const result = await snoozeDowntime(requireDowntime(ctx), null, until)
      if (!result.ok) throw new Error(result.message)
      return 'snoozed'
    }
    case 'add_status_incident_update': {
      requirePublish(actor)
      const incidentId = ctx.facts.incident?.id ?? (await postedIncidentOf(ctx))
      if (!incidentId) throw new Error('The incident is not posted')
      return publishCurrentUpdate(
        ctx.run,
        ctx.index,
        ctx.trigger,
        incidentId,
        {
          status: action.status,
          body: action.body,
          // A workflow post draws on the existing unattended email cap.
          notifySubscribers:
            action.notifySubscribers === false || !(await underUnattendedEmailCap())
              ? false
              : action.notifySubscribers,
        },
        ctx.previousUpdateId,
        ctx.progress
      )
    }
    case 'send_webhook':
      await deliverWorkflowWebhook(action.url, `workflow:${ctx.run.id}:${ctx.nodeId}`, {
        trigger: ctx.trigger.triggerType,
        monitors: ctx.facts.monitors,
        downtimeId: ctx.trigger.downtimeId,
        incidentId: ctx.facts.incident?.id ?? ctx.trigger.incidentId,
        impact: ctx.facts.impact,
        workflowId: ctx.workflow.id,
        runId: ctx.run.id,
        actionId: ctx.nodeId,
      })
      return 'webhook sent'
  }
}

/** Whether the daily auto-post email cap has room for one more email. */
async function underUnattendedEmailCap(): Promise<boolean> {
  const { EMAIL_CAP_WINDOW_MS, countUnattendedEmails, readEmailCap } =
    await import('@/lib/server/domains/status/status.monitor-autopost')
  const { db } = await import('@/lib/server/db')
  const [cap, sent] = await Promise.all([
    readEmailCap({}),
    countUnattendedEmails(db, Date.now() - EMAIL_CAP_WINDOW_MS),
  ])
  return sent < cap
}

function requireDowntime(ctx: StatusActionContext): StatusMonitorDowntimeId {
  if (!ctx.trigger.downtimeId) throw new Error('This step needs a monitor that went down')
  return ctx.trigger.downtimeId
}

/** The incident a monitor trigger's downtime was posted as, read now. */
async function postedIncidentOf(ctx: StatusActionContext) {
  if (!ctx.trigger.downtimeId) return null
  const [row] = await db
    .select({ incidentId: statusMonitorDowntimes.incidentId })
    .from(statusMonitorDowntimes)
    .where(eq(statusMonitorDowntimes.id, ctx.trigger.downtimeId))
  return row?.incidentId ?? null
}

/** The chosen teammates who still manage or publish the status page. */
async function statusTeammates(principalIds: readonly string[]): Promise<PrincipalId[]> {
  if (principalIds.length === 0) return []
  const people = await db
    .select({ id: principal.id, role: principal.role })
    .from(principal)
    .where(
      and(
        inArray(principal.id, principalIds as PrincipalId[]),
        eq(principal.type, 'user'),
        inArray(principal.role, ['admin', 'member'])
      )
    )
  const held = await permissionsForPrincipals(
    people.map((p) => ({ id: p.id, role: p.role as 'admin' | 'member' }))
  )
  return people
    .filter((p) => {
      const perms = held.get(p.id)
      return (
        !!perms &&
        (perms.has(PERMISSIONS.STATUS_PAGE_MANAGE) || perms.has(PERMISSIONS.STATUS_PAGE_PUBLISH))
      )
    })
    .map((p) => p.id)
}

async function notifyTeam(principalIds: readonly string[], ctx: StatusActionContext) {
  const recipients = await statusTeammates(principalIds)
  if (recipients.length === 0) return 'no one to notify'

  let notifications: CreateNotificationInput[]
  if (ctx.trigger.downtimeId) {
    const { loadMonitorAlert } = await import('@/lib/server/domains/status/status.monitor-alert')
    const alert = await loadMonitorAlert(ctx.trigger.event)
    if (!alert) throw new Error('The monitor no longer exists')
    notifications = recipients.map((principalId) => ({
      principalId,
      type: 'status_monitor_alert' as NotificationType,
      title: truncate(monitorAlertHeadline(alert), 200),
      body: monitorAlertStatusLine(alert, new Date(), utcClock),
      metadata: { monitorAlert: alert, audience: 'admin' },
    }))
  } else {
    const incident = ctx.facts.incident
    if (!incident) throw new Error('The incident no longer exists')
    const resolved = ctx.trigger.triggerType === 'status.incident_resolved'
    notifications = recipients.map((principalId) => ({
      principalId,
      type: 'status_incident' as NotificationType,
      title: truncate(
        resolved ? `Resolved: ${incident.title}` : `New incident: ${incident.title}`,
        200
      ),
      metadata: {
        incidentId: incident.id,
        incidentTitle: incident.title,
        kind: 'incident',
        impact: incident.impact,
        ...(resolved ? { newStatus: 'resolved' } : {}),
        audience: 'admin',
      },
    }))
  }

  const [
    { batchGetNotificationPreferences },
    { filterByInAppPreference },
    { createNotificationsBatch },
  ] = await Promise.all([
    import('@/lib/server/domains/subscriptions/subscription.service'),
    import('@/lib/server/events/handlers/notification'),
    import('@/lib/server/domains/notifications/notification.service'),
  ])
  const prefs = await batchGetNotificationPreferences(recipients)
  const allowed = filterByInAppPreference(notifications, prefs)
  if (allowed.length === 0) return 'no one to notify'
  // The team inbox is separate from public subscriber notifications.
  // Serialize overlapping rules for this change, then exclude only
  // recipients who have already received it, including archived alerts.
  const change = incidentChangeKey(ctx.trigger.event) ?? ctx.trigger.event.id
  return commitStatusEffect(ctx.run, ctx.index, async (tx) => {
    const lockKey = `workflow:team-alert:${change}`
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`)
    if (await monitorRecovered(tx, ctx.trigger.event))
      return { skipped: 'monitor_recovered:notify_team' }
    const previous = await tx
      .select({ id: inAppNotifications.principalId })
      .from(inAppNotifications)
      .where(
        and(
          inArray(inAppNotifications.principalId, recipients),
          eq(inAppNotifications.type, allowed[0]!.type),
          sql`${inAppNotifications.metadata}->>'workflowChange' = ${change}`
        )
      )
    const delivered = new Set(previous.map((row) => row.id))
    const fresh = allowed.filter((note) => !delivered.has(note.principalId))
    await createNotificationsBatch(
      fresh.map((note) => ({
        ...note,
        metadata: { ...note.metadata, workflowChange: change },
      })),
      tx
    )
    return fresh.length < allowed.length ? { skipped: 'already_notified' } : {}
  })
}

async function postToChat(
  integrationId: IntegrationId,
  channelId: string,
  ctx: StatusActionContext
) {
  const [integration] = await db
    .select({ type: integrations.integrationType, status: integrations.status })
    .from(integrations)
    .where(eq(integrations.id, integrationId))
  if (!integration || integration.status !== 'active') {
    throw new Error('The chat integration is not connected')
  }
  if (!CHAT_STEP_INTEGRATION_TYPES.includes(integration.type)) {
    throw new Error('Only a chat integration can post to a channel')
  }
  const { queueHookSync } = await import('@/lib/server/integrations/sync/hooks')
  return commitStatusEffect(ctx.run, ctx.index, async (tx) => {
    if (await monitorRecovered(tx, ctx.trigger.event))
      return { skipped: 'monitor_recovered:post_to_chat' }
    const delivery = await queueHookSync(
      {
        hookType: integration.type,
        event: ctx.trigger.event,
        target: { channelId },
        config: { integrationId },
        authority: {
          workflowId: ctx.workflow.id,
          nodeId: ctx.nodeId,
          ...(ctx.trigger.triggerType === 'status.monitor_down' ? { runId: ctx.run.id } : {}),
        },
      },
      tx
    )
    return delivery?.duplicate ? { skipped: 'already_notified' } : {}
  })
}
