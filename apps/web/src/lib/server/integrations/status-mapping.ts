/** Post rules and their legacy projections. Ticket mappings stay independent. */

import { normaliseStatusRules, type StatusRule } from '@/lib/shared/status-rules'
import type { TicketStatusId } from '@quackback/ids'

export type StatusMappings = Record<string, string | null>

/**
 * Resolve an external status name to a Quackback TicketStatusId, using the
 * ticketStatusMappings stored in integrations.config (the ticket-side sibling
 * of statusMappings — same shape, resolving to ticket_statuses ids).
 * Returns null if no mapping exists or the mapping explicitly says to ignore.
 */
export function resolveTicketStatusMapping(
  externalStatus: string,
  mappings: StatusMappings | undefined
): TicketStatusId | null {
  if (!mappings || !Object.hasOwn(mappings, externalStatus)) return null

  const mapped = mappings[externalStatus]
  if (mapped === undefined || mapped === null) return null

  return mapped as TicketStatusId
}

export { normaliseStatusRules, type StatusRule }

export function inboundStatusRule(rules: StatusRule[], externalStatus: string, boardId: string) {
  return rules.find(
    (rule) =>
      rule.direction !== 'to_remote' &&
      rule.externalStatus === externalStatus &&
      (rule.boardId === null || rule.boardId === boardId)
  )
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
