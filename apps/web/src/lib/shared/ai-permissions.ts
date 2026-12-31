import type { AssistantAgentKind } from './assistant/config'
import { PERMISSIONS, type PermissionKey } from './permissions'

/**
 * The two AI permissions. The customer-facing AI answers customers; the
 * teammate AI serves the team (Home chat, inbox assist, Slack). Shared AI
 * settings (the skills and connectors libraries, knowledge sources, guidance
 * and tool lists) open to a holder of either.
 */
export const AI_ANY_PERMISSIONS: readonly PermissionKey[] = [
  PERMISSIONS.AI_CUSTOMER_MANAGE,
  PERMISSIONS.AI_TEAMMATE_MANAGE,
]

/** The permission that governs an agent: only `agent` answers customers; Copilot and the Home chat serve teammates. */
export function aiPermissionForAgent(agent: AssistantAgentKind): PermissionKey {
  return agent === 'agent' ? PERMISSIONS.AI_CUSTOMER_MANAGE : PERMISSIONS.AI_TEAMMATE_MANAGE
}

/** Whether a permission set holds at least one AI management permission. */
export function holdsAnyAiPermission(held: ReadonlySet<PermissionKey>): boolean {
  return AI_ANY_PERMISSIONS.some((key) => held.has(key))
}

/**
 * The permissions needed to assign something to the given agents: handing a
 * skill or connector to the customer AI takes the customer permission, handing
 * it to the teammate AI takes the teammate permission.
 */
export function aiPermissionsForAssignments(
  assignments: { agent?: boolean; copilot?: boolean; workspace?: boolean } | undefined
): PermissionKey[] {
  const needed: PermissionKey[] = []
  if (assignments?.agent) needed.push(PERMISSIONS.AI_CUSTOMER_MANAGE)
  if (assignments?.copilot || assignments?.workspace) needed.push(PERMISSIONS.AI_TEAMMATE_MANAGE)
  return needed
}

/**
 * The permissions needed to change an item that is available to `current`
 * (null for a new item) so that it becomes available to `next` (null when
 * the item is deleted or its availability is left as it is).
 *
 * The rule: you need the permission of every assistant the item is on now
 * and every assistant you put it on. So a holder of only one AI permission
 * cannot edit, toggle or delete anything the other assistant uses, and can
 * never put anything in front of customers without ai.customer.manage. An
 * item on neither assistant needs only some AI permission (checked by the
 * caller with `AI_ANY_PERMISSIONS`).
 */
export function aiPermissionsForItemChange(
  current: { agent: boolean; copilot: boolean; workspace?: boolean } | null,
  next: { agent: boolean; copilot: boolean; workspace?: boolean } | null
): PermissionKey[] {
  return aiPermissionsForAssignments({
    agent: Boolean(current?.agent || next?.agent),
    copilot: Boolean(current?.copilot || next?.copilot || current?.workspace || next?.workspace),
  })
}

/** Whether `held` covers `aiPermissionsForItemChange(current, next)`, plus some AI permission. */
export function canChangeAiItem(
  held: ReadonlySet<PermissionKey>,
  current: { agent: boolean; copilot: boolean; workspace?: boolean } | null,
  next: { agent: boolean; copilot: boolean; workspace?: boolean } | null
): boolean {
  return (
    holdsAnyAiPermission(held) &&
    aiPermissionsForItemChange(current, next).every((key) => held.has(key))
  )
}

/**
 * Where a new item goes when its creator does not say: every assistant the
 * creator manages. A holder of both gets both; a holder of one gets only that
 * one, so a teammate-only manager never exposes anything to customers by
 * default.
 */
export function defaultAvailabilityFor(held: ReadonlySet<PermissionKey>): {
  agent: boolean
  copilot: boolean
} {
  return {
    agent: held.has(PERMISSIONS.AI_CUSTOMER_MANAGE),
    copilot: held.has(PERMISSIONS.AI_TEAMMATE_MANAGE),
  }
}
