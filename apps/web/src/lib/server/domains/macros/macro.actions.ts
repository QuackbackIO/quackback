/**
 * A macro is "a bundle of actions with no trigger": its bundled actions run
 * through the shared workflow action executor (§4.6, Slice 3), so macros and
 * workflows apply the same catalogue the same way. This layer only adapts the
 * macro's stored shape to the executor — resolving snooze presets to a wake time
 * and casting the stored string ids to branded ids — then applies best-effort so
 * one bad action never blocks the reply.
 *
 * The entire bundle is authorized before dispatching the first action.
 */
import type { ConversationId, PrincipalId, ConversationTagId, TeamId } from '@quackback/ids'
import type { MacroAction, MacroSnoozePreset } from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import { can } from '@/lib/server/policy/authorize'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { ForbiddenError } from '@/lib/shared/errors'
import { tomorrowAt } from '@/lib/shared/utils/date'
import { logger } from '@/lib/server/logger'
import { applyAction, type WorkflowAction } from '@/lib/server/domains/workflows/action.executor'
import { assertConversationVisible } from '@/lib/server/domains/conversation/conversation-visibility'

const actionPermissions: Record<MacroAction['type'], PermissionKey> = {
  assign_agent: PERMISSIONS.CONVERSATION_ASSIGN,
  assign_team: PERMISSIONS.CONVERSATION_ASSIGN,
  add_tag: PERMISSIONS.CONVERSATION_SET_TAGS,
  close: PERMISSIONS.CONVERSATION_SET_STATUS,
  snooze: PERMISSIONS.CONVERSATION_SET_STATUS,
  set_priority: PERMISSIONS.CONVERSATION_SET_STATUS,
  set_attribute: PERMISSIONS.CONVERSATION_SET_ATTRIBUTES,
}
export function assertMacroActionsAllowed(actions: readonly MacroAction[], actor: Actor) {
  for (const action of actions) {
    const permission = actionPermissions[action.type]
    if (!can(actor, permission))
      throw new ForbiddenError(
        'FORBIDDEN',
        'Access denied. You cannot apply every action in this macro.'
      )
  }
}

const log = logger.child({ component: 'macro-actions' })

/** Resolve a snooze preset to a wake time; `until_reply` defers with no timer. */
function snoozeUntil(preset: MacroSnoozePreset): Date | null {
  switch (preset) {
    case 'tomorrow':
      return tomorrowAt(9)
    case 'next_week': {
      const d = tomorrowAt(9)
      d.setDate(d.getDate() + 6)
      return d
    }
    case 'until_reply':
    default:
      return null
  }
}

/** Adapt a stored macro action to an executor action (presets → wake time, string
 *  ids → branded ids). Returns null for a shape the executor doesn't take. */
function toWorkflowAction(action: MacroAction): WorkflowAction | null {
  switch (action.type) {
    case 'assign_agent':
      return { type: 'assign_agent', principalId: action.principalId as PrincipalId }
    case 'assign_team':
      return { type: 'assign_team', teamId: action.teamId as TeamId }
    case 'add_tag':
      return { type: 'add_tag', tagId: action.tagId as ConversationTagId }
    case 'set_priority':
      return { type: 'set_priority', priority: action.priority }
    case 'snooze':
      return { type: 'snooze', untilIso: snoozeUntil(action.preset)?.toISOString() ?? null }
    case 'close':
      return { type: 'close' }
    case 'set_attribute':
      return { type: 'set_attribute', key: action.key, value: action.value }
  }
}

/**
 * Run each action against the conversation. Returns the labels of the actions
 * that were actually applied (deferred/failed ones are excluded), so the caller
 * can tell the agent exactly what happened.
 *
 * A conversation the actor cannot see is NotFound and no action runs. The
 * check runs once, here; the actions then run as one system effect: each
 * writer skips its own per-item check, so a close still applies after an
 * earlier action of the same macro moved the conversation to a team outside
 * the actor's scope.
 */
export async function applyMacroActions(
  conversationId: ConversationId,
  actions: MacroAction[],
  actor: Actor
): Promise<string[]> {
  await assertConversationVisible(conversationId, actor)
  assertMacroActionsAllowed(actions, actor)
  if (actions.length === 0) return []
  const applied: string[] = []
  for (const action of actions) {
    const workflowAction = toWorkflowAction(action)
    if (!workflowAction) continue
    try {
      const { label } = await applyAction(workflowAction, {
        conversationId,
        actor,
        systemCascade: true,
      })
      if (label) applied.push(label)
    } catch (err) {
      log.error({ err, action: action.type, conversationId }, 'macro action failed')
    }
  }
  return applied
}
