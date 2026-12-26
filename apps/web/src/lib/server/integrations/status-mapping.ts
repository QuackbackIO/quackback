/** Post rules and their legacy projections. Ticket mappings stay independent. */

import { normaliseStatusRules, type StatusRule } from '@/lib/shared/status-rules'
import type { TicketStatusId } from '@quackback/ids'

export type StatusMappings = Record<string, string | null>

/**
 * The mapping for an external status name, falling back to `fallbackStatus`
 * when the name has no entry at all. An entry mapped to null (ignore) does
 * not fall back.
 */
function mappedStatus(
  externalStatus: string,
  mappings: StatusMappings | undefined,
  fallbackStatus?: string
): string | null {
  if (!mappings) return null
  const key = Object.hasOwn(mappings, externalStatus)
    ? externalStatus
    : fallbackStatus && Object.hasOwn(mappings, fallbackStatus)
      ? fallbackStatus
      : undefined
  return key === undefined ? null : (mappings[key] ?? null)
}

/**
 * Resolve an external status name to a Quackback TicketStatusId, using the
 * ticketStatusMappings stored in integrations.config (the ticket-side sibling
 * of statusMappings — same shape, resolving to ticket_statuses ids).
 * Returns null if no mapping exists or the mapping explicitly says to ignore.
 */
export function resolveTicketStatusMapping(
  externalStatus: string,
  mappings: StatusMappings | undefined,
  fallbackStatus?: string
): TicketStatusId | null {
  return mappedStatus(externalStatus, mappings, fallbackStatus) as TicketStatusId | null
}

export { normaliseStatusRules, type StatusRule }

/** `fallbackStatus` stands in when no rule takes `externalStatus` on this board. */
export function inboundStatusRule(
  rules: StatusRule[],
  externalStatus: string,
  boardId: string,
  fallbackStatus?: string
): StatusRule | undefined {
  const rule = rules.find(
    (rule) =>
      rule.direction !== 'to_remote' &&
      rule.externalStatus === externalStatus &&
      (rule.boardId === null || rule.boardId === boardId)
  )
  return rule ?? (fallbackStatus ? inboundStatusRule(rules, fallbackStatus, boardId) : undefined)
}

export function outboundStatusRule(rules: StatusRule[], postStatusId: string, boardId: string) {
  return rules.find(
    (rule) =>
      rule.direction !== 'from_remote' &&
      rule.postStatusId === postStatusId &&
      (rule.boardId === null || rule.boardId === boardId)
  )
}

/**
 * Older versions have no board check, always email, and resolve just one
 * mapping per key. Preserve the first match only when it is safe everywhere.
 * Never let a later wildcard stand in for an earlier scoped or quiet rule.
 */
export function legacyStatusMappings(rules: StatusRule[]) {
  const incoming = new Map<string, string | null>()
  const outgoing = new Map<string, string | null>()
  for (const rule of rules) {
    const { direction, postStatusId, externalStatus, boardId, notify } = rule
    if (direction !== 'to_remote' && !incoming.has(externalStatus)) {
      incoming.set(externalStatus, boardId === null && notify ? postStatusId : null)
    }
    if (direction !== 'from_remote' && !outgoing.has(postStatusId)) {
      outgoing.set(postStatusId, boardId === null ? externalStatus : null)
    }
  }
  return {
    statusMappings: Object.fromEntries([...incoming].filter(([, value]) => value !== null)),
    pushStatusMappings: Object.fromEntries([...outgoing].filter(([, value]) => value !== null)),
  }
}

type RuleChoices = {
  boards: ReadonlySet<string>
  statuses: ReadonlySet<string>
  external: ReadonlySet<string> | null
}

export function validateStatusRules(rules: StatusRule[], choices: RuleChoices) {
  const incoming = new Set<string>()
  const ids = new Set<string>()
  for (const rule of rules) {
    const { id: ruleId, externalStatus, boardId, direction, postStatusId } = rule
    const key = JSON.stringify([externalStatus, boardId])
    if (ids.has(ruleId) || (direction !== 'to_remote' && incoming.has(key))) {
      return { ok: false, code: 'duplicate', ruleId, externalStatus } as const
    }
    if (
      (boardId !== null && !choices.boards.has(boardId)) ||
      !choices.statuses.has(postStatusId) ||
      (choices.external && !choices.external.has(externalStatus))
    ) {
      return { ok: false, code: 'unavailable', ruleId, externalStatus } as const
    }
    ids.add(ruleId)
    if (direction !== 'to_remote') incoming.add(key)
  }
  return null
}

/** Legacy outbound proposals were independent of webhook registration. New
 * rules follow the visible sync switch, in both directions. */
export function postReviewStatus(
  config: Record<string, unknown>,
  postStatusId: string,
  boardId: string
) {
  if (Object.hasOwn(config, 'statusRules') && !config.statusSyncEnabled) return
  return outboundStatusRule(normaliseStatusRules(config), postStatusId, boardId)?.externalStatus
}
