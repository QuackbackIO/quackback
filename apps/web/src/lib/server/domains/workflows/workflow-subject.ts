/**
 * What a workflow may hold for its subject, checked when it is saved, restored
 * or set live (functions/workflows.ts). A workflow's subject follows from its
 * trigger (lib/shared/workflow-trigger-types.ts's workflowSubject).
 *
 * A status workflow runs with no conversation (status-dispatcher.ts), so:
 * - it is a background workflow (nothing to hold exclusively);
 * - its steps are its trigger and actions in a line: no conditions, branches,
 *   waits or conversation blocks (its conditions are the trigger's monitor,
 *   group and impact filters);
 * - its actions are the status ones and send_webhook. Post and Snooze act on
 *   the monitor's Not posted incident, so only "Monitor went down" offers them.
 *
 * A conversation workflow never holds a status action.
 *
 * Who may author one: a status trigger tells about hidden monitors and
 * outages that are not posted, so it needs a status page permission (publish
 * or manage), and an action that changes the status page needs publish. A
 * workflow's runs carry only the widening those actions need (see
 * STATUS_ACTION_PERMISSIONS), so the save is where the person is checked.
 */
import { ForbiddenError, ValidationError } from '@/lib/shared/errors'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import {
  NOT_POSTED_ACTION_TYPES,
  actionFitsTrigger,
  workflowSubject,
} from '@/lib/shared/workflow-trigger-types'
import type { WorkflowClass } from '@/lib/server/db'
import type { IntegrationId } from '@quackback/ids'

/** Status actions that change the status page. */
export const STATUS_PUBLISH_ACTION_TYPES: readonly string[] = [
  'post_status_incident',
  'snooze_status_incident',
  'add_status_incident_update',
]

const STATUS_STEP_TYPES: readonly string[] = ['trigger', 'action']

interface GraphLike {
  nodes: readonly {
    id: string
    type: string
    action?: { type: string; field?: string; value?: unknown }
  }[]
}

export interface SubjectRulesInput {
  triggerType: string
  triggerSettings?: Record<string, unknown>
  class: WorkflowClass
  graph: GraphLike
}

function actionTypes(graph: GraphLike): string[] {
  return graph.nodes.flatMap((n) => (n.type === 'action' && n.action ? [n.action.type] : []))
}

/** The first rule the workflow breaks for its subject, as a readable message, or null. */
export function subjectRuleIssue(input: SubjectRulesInput): string | null {
  const status = workflowSubject(input.triggerType) === 'status'
  if (status && input.class !== 'background') return 'A status workflow runs in the background.'
  for (const node of input.graph.nodes) {
    if (status && !STATUS_STEP_TYPES.includes(node.type)) {
      return `Step "${node.id}" (${node.type}) needs a conversation; a status workflow has trigger and action steps only.`
    }
    const type = node.action?.type
    if (!type || actionFitsTrigger(input.triggerType, type)) continue
    if (!status) return `Step "${node.id}" (${type}) runs only on a status workflow.`
    if (NOT_POSTED_ACTION_TYPES.includes(type)) {
      return `Step "${node.id}" (${type}) acts on a monitor's Not posted incident, so it runs only on "Monitor went down".`
    }
    return `Step "${node.id}" (${type}) needs a conversation; a status workflow can't run it.`
  }
  return null
}

/** The permission the author is missing for this workflow, or null. */
export function subjectPermissionIssue(
  input: Pick<SubjectRulesInput, 'triggerType' | 'graph' | 'triggerSettings'>,
  held: ReadonlySet<PermissionKey> | readonly PermissionKey[]
): string | null {
  const has = (key: PermissionKey) => holds(held, key)
  if (workflowSubject(input.triggerType) !== 'status') {
    // A manual run passes no settings: it never reads the date.
    if (input.triggerType === 'date.reached' && input.triggerSettings) {
      const field = input.triggerSettings.dateField
      const read =
        typeof field === 'string' && field.startsWith('ticket_type.')
          ? PERMISSIONS.TICKET_VIEW_ALL
          : PERMISSIONS.CONVERSATION_VIEW_ALL
      if (!has(read)) return `Reading this date requires the '${read}' permission.`
    }
    for (const { action } of input.graph.nodes) {
      if (action?.type === 'notify_teammates' && !has(PERMISSIONS.CONVERSATION_NOTE))
        return "Notifying teammates requires the 'conversation.note' permission."
      if (action?.type !== 'set_field') continue
      const write = action.field?.startsWith('ticket_type.')
        ? PERMISSIONS.TICKET_SET_STATUS
        : PERMISSIONS.CONVERSATION_SET_ATTRIBUTES
      if (!has(write)) return `Setting this field requires the '${write}' permission.`
      const value = action.value as { kind: string; field?: string }
      if (value?.kind !== 'copy') continue
      // A workflow reads sources across the workspace, including other teams.
      const read = value.field?.startsWith('ticket_type.')
        ? PERMISSIONS.TICKET_VIEW_ALL
        : PERMISSIONS.CONVERSATION_VIEW_ALL
      if (!has(read)) return `Copying this field requires the '${read}' permission.`
    }
    return null
  }
  if (actionTypes(input.graph).some((t) => STATUS_PUBLISH_ACTION_TYPES.includes(t))) {
    return has(PERMISSIONS.STATUS_PAGE_PUBLISH)
      ? null
      : `Posting, snoozing or updating an incident from a workflow requires the '${PERMISSIONS.STATUS_PAGE_PUBLISH}' permission.`
  }
  return has(PERMISSIONS.STATUS_PAGE_PUBLISH) || has(PERMISSIONS.STATUS_PAGE_MANAGE)
    ? null
    : `A status workflow requires the '${PERMISSIONS.STATUS_PAGE_PUBLISH}' or '${PERMISSIONS.STATUS_PAGE_MANAGE}' permission.`
}

const holds = (held: ReadonlySet<PermissionKey> | readonly PermissionKey[], key: PermissionKey) =>
  held instanceof Set ? held.has(key) : (held as readonly PermissionKey[]).includes(key)

/**
 * A chat step posts to a channel the way a channel mapping does, so it needs
 * what adding one needs: integration.manage, and a channel in a connected chat
 * integration (checked with the provider, as the channel picker does).
 */
export async function assertChatStepsDeliverable(
  graph: GraphLike,
  held: ReadonlySet<PermissionKey> | readonly PermissionKey[]
): Promise<void> {
  const steps = graph.nodes.flatMap((n) =>
    n.type === 'action' && n.action?.type === 'post_to_chat'
      ? [n.action as unknown as { integrationId: string; channelId: string }]
      : []
  )
  if (steps.length === 0) return
  if (!holds(held, PERMISSIONS.INTEGRATION_MANAGE)) {
    throw new ForbiddenError(
      'FORBIDDEN',
      `Posting to a chat channel from a workflow requires the '${PERMISSIONS.INTEGRATION_MANAGE}' permission.`
    )
  }
  const [
    { db, eq, integrations },
    { validateIntegrationDestination },
    { CHAT_STEP_INTEGRATION_TYPES },
  ] = await Promise.all([
    import('@/lib/server/db'),
    import('@/lib/server/integrations/destination'),
    import('./status-action.executor'),
  ])
  for (const step of steps) {
    const [row] = await db
      .select({ type: integrations.integrationType })
      .from(integrations)
      .where(eq(integrations.id, step.integrationId as IntegrationId))
    if (!row || !CHAT_STEP_INTEGRATION_TYPES.includes(row.type)) {
      throw new ValidationError('INVALID_DESTINATION', 'Choose a channel in a connected chat app')
    }
    await validateIntegrationDestination(step.integrationId as IntegrationId, {
      channelId: step.channelId,
    })
  }
}

/** Throw when the workflow breaks a subject rule or its author lacks a permission for it. */
export function assertSubjectRules(
  input: SubjectRulesInput,
  held: ReadonlySet<PermissionKey> | readonly PermissionKey[]
): void {
  const issue = subjectRuleIssue(input)
  if (issue) throw new ValidationError('WORKFLOW_SUBJECT_MISMATCH', issue)
  const missing = subjectPermissionIssue(input, held)
  if (missing) throw new ForbiddenError('FORBIDDEN', missing)
}
