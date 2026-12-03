/**
 * The trigger types a workflow can dispatch on — every event
 * `eventToWorkflowTrigger` (apps/web/src/lib/server/domains/workflows/event-trigger.ts)
 * maps to a WorkflowTrigger, none more. This is the single canonical list, shared
 * by both sides the same way other client/server constants live under lib/shared
 * (e.g. routing.ts): the authoring validation (workflow.schemas.ts) rejects a
 * typo'd or stale `triggerType` on save, and the builder's trigger picker
 * (workflow-graph.ts's TRIGGER_TYPES) renders from the same array so the two can
 * never drift.
 *
 * Keep in sync with `eventToWorkflowTrigger`'s switch by hand — adding a new
 * dispatchable event there needs an entry here too, or workflows can never be
 * authored against it (create/update would reject the new triggerType as
 * unknown).
 */
export const DISPATCHABLE_TRIGGER_TYPES = [
  'conversation.created',
  'conversation.status_changed',
  'conversation.assigned',
  'conversation.priority_changed',
  'conversation.attribute_changed',
  'conversation.csat_submitted',
  'conversation.csat_changed',
  'message.created',
  'message.note_created',
  'assistant.handed_off',
  'assistant.resolved',
  // Timer-driven triggers (support platform §4.6): synthetic events emitted by
  // workflow-sweep.ts's 5-minute tick (the unresponsive pair) or the SLA
  // domain's deadline scan (the SLA pair), never by a real user/system action.
  // See event-trigger.ts's eventToWorkflowTrigger and dispatcher.ts's
  // dispatchWorkflowTrigger `targetWorkflowId` for how these route
  // differently from every trigger above.
  'conversation.customer_unresponsive',
  'conversation.teammate_unresponsive',
  'sla.approaching_breach',
  'sla.breached',
  // Ticket triggers (conversation-linked tickets only, support platform's
  // ticket-triggers extension): a ticket event's own payload carries no
  // conversationId, so these only ever dispatch when the ticket has a linked
  // CUSTOMER conversation (ticket_conversations) — event-trigger.ts's
  // dispatchWorkflowsForEvent resolves that join before mapping the event,
  // and maps to no dispatch at all when there's no link.
  'ticket.created',
  'ticket.status_changed',
  // Ticket due dates: the due date was set, moved or cleared, plus the two
  // timer events from the ticket-due sweep (due within 24 hours, past due
  // while still open). Same linked-conversation-only rule as the two above.
  'ticket.due_changed',
  'ticket.due_soon',
  'ticket.overdue',
] as const

export type DispatchableTriggerType = (typeof DISPATCHABLE_TRIGGER_TYPES)[number]

/**
 * Trigger types that never travel the event bus: `page.visited` is dispatched
 * straight from the beacon pipeline (track.service.ts's
 * dispatchPageVisitWorkflows) against the identified visitor's latest
 * conversation, so there is no EventData payload and no eventToWorkflowTrigger
 * case for it — the two lookups (device -> principal, principal -> latest
 * conversation) are request-path work, not event mapping. Kept OUT of
 * DISPATCHABLE_TRIGGER_TYPES so that array keeps its 1:1 coverage contract
 * with eventToWorkflowTrigger's switch (see the sync test in
 * event-trigger.test.ts).
 */
export const NON_EVENT_TRIGGER_TYPES = ['page.visited'] as const

/**
 * The status subject: triggers keyed to a monitor or a status page incident,
 * never to a conversation. They map from the status events in
 * domains/workflows/status-trigger.ts and run through their own dispatcher
 * (status-dispatcher.ts), so they stay out of DISPATCHABLE_TRIGGER_TYPES and
 * its 1:1 contract with eventToWorkflowTrigger.
 *
 * - `status.monitor_down`: a monitor's checks confirmed it Down, posted or
 *   not (a hidden monitor included).
 * - `status.monitor_up`: a monitor that was Down came back Up.
 * - `status.incident_posted`: an incident went up on the status page, by a
 *   person, by the API or from a monitor.
 * - `status.incident_resolved`: an incident moved to Resolved.
 */
export const STATUS_TRIGGER_TYPES = [
  'status.monitor_down',
  'status.monitor_up',
  'status.incident_posted',
  'status.incident_resolved',
] as const

export type StatusTriggerType = (typeof STATUS_TRIGGER_TYPES)[number]

/** What a workflow's runs are about: a conversation, or the status page. */
export type WorkflowSubject = 'conversation' | 'status'

export function isStatusTriggerType(triggerType: string): triggerType is StatusTriggerType {
  return (STATUS_TRIGGER_TYPES as readonly string[]).includes(triggerType)
}

export function workflowSubject(triggerType: string): WorkflowSubject {
  return isStatusTriggerType(triggerType) ? 'status' : 'conversation'
}

/**
 * Every trigger type a workflow may be authored against: the event-bus
 * dispatchables, the non-event ones and the status subject above. Authoring validation
 * (workflow.schemas.ts's triggerTypeSchema) uses this union; the dispatcher
 * fans out on whichever list the firing source used.
 */
export const AUTHORABLE_TRIGGER_TYPES = [
  ...DISPATCHABLE_TRIGGER_TYPES,
  ...NON_EVENT_TRIGGER_TYPES,
  ...STATUS_TRIGGER_TYPES,
] as const

export type AuthorableTriggerType = (typeof AUTHORABLE_TRIGGER_TYPES)[number]

/** The actions only a status workflow runs (send_webhook runs on both subjects). */
export const STATUS_ACTION_TYPES = [
  'notify_team',
  'post_to_chat',
  'post_status_incident',
  'snooze_status_incident',
  'add_status_incident_update',
] as const

/** Actions both subjects run. */
export const SHARED_ACTION_TYPES = ['send_webhook'] as const

/** Status actions on a monitor's Not posted incident: only "Monitor went down" has one. */
export const NOT_POSTED_ACTION_TYPES: readonly string[] = [
  'post_status_incident',
  'snooze_status_incident',
]

/** Whether a workflow on `triggerType` may hold an action of `actionType`. */
export function actionFitsTrigger(triggerType: string, actionType: string): boolean {
  const statusOnly = (STATUS_ACTION_TYPES as readonly string[]).includes(actionType)
  if (!isStatusTriggerType(triggerType)) return !statusOnly
  if (NOT_POSTED_ACTION_TYPES.includes(actionType)) return triggerType === 'status.monitor_down'
  return statusOnly || (SHARED_ACTION_TYPES as readonly string[]).includes(actionType)
}

/** Bounds for the status subject's actions: who a notify_team step rings,
 *  how far a snooze reaches (the snooze limit, 7 days) and an update's length. */
export const MAX_NOTIFY_TEAM_PRINCIPALS = 50
export const MAX_STATUS_SNOOZE_MINUTES = 7 * 24 * 60
export const MAX_STATUS_UPDATE_BODY_LENGTH = 5000

/** The impacts a status trigger can be narrowed to (an incident's impact, or
 *  for a monitor, the impact its incident has when posted). */
export const STATUS_TRIGGER_IMPACTS = ['none', 'minor', 'major', 'critical'] as const

/** `triggerSettings.status`: the monitors, groups and impacts a status trigger fires for. */
export interface StatusTriggerFilter {
  monitorIds?: string[]
  groupIds?: string[]
  impacts?: (typeof STATUS_TRIGGER_IMPACTS)[number][]
}
