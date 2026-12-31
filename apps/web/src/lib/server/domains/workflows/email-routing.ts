import type { Workflow, Database } from '@/lib/server/db'
import { ValidationError } from '@/lib/shared/errors'
import { inboundAddressRules } from '@/lib/shared/workflows/inbound-address'

type Rule = Pick<Workflow, 'graph' | 'triggerSettings'>
type Route = Rule & Pick<Workflow, 'triggerType'>

export function routesIncomingEmail(workflow: Route): boolean {
  if (workflow.triggerType !== 'conversation.created') return false
  const channels = workflow.triggerSettings?.channels
  if (Array.isArray(channels) && channels.length && !channels.includes('email')) return false
  const { receivedAt, nodes } = inboundAddressRules(workflow)
  return (
    receivedAt && nodes.some((node) => node.type === 'action' && node.action.type === 'assign_team')
  )
}

/** Releasing quarantined mail can place it in a team queue. It must never
 * replay arbitrary automations, parked runs or customer-facing messages. */
export function safeOnEmailRelease(workflow: Workflow): boolean {
  return (
    workflow.class === 'background' &&
    routesIncomingEmail(workflow) &&
    inboundAddressRules(workflow).nodes.every(
      (node) =>
        node.type === 'trigger' ||
        node.type === 'condition' ||
        node.type === 'branch' ||
        (node.type === 'action' && node.action.type === 'assign_team')
    )
  )
}

export async function shouldRouteAfterWorkflows(): Promise<boolean> {
  try {
    const { listLiveWorkflowsForTrigger } = await import('./workflow.service')
    return (await listLiveWorkflowsForTrigger('conversation.created')).some(routesIncomingEmail)
  } catch (err) {
    // A committed message must still reach the inbox if the lookup failed.
    const { logger } = await import('@/lib/server/logger')
    logger.warn({ err }, 'Could not look up inbound email routing workflows')
    return false
  }
}

/** The picker and the publish check read the same list. Include the platform
 * inbox even before a first delivery has provisioned a channel account. */
export async function routingAddresses(exec: Pick<Database, 'select'>) {
  const { and, eq, isNull, channelAccounts, teams } = await import('@/lib/server/db')
  const { forwardingAddresses } = await import('../channel-accounts/inbound-addresses')
  const { currentMailSlug } = await import('../conversation/conversation.mail-slug')
  const { platformInboxAddress } = await import('../conversation/conversation.email-channel')
  const platformAddress = platformInboxAddress(currentMailSlug())
  const [row] = await exec
    .select({ inbox: channelAccounts })
    .from(channelAccounts)
    .innerJoin(teams, eq(channelAccounts.owningTeamId, teams.id))
    .where(
      and(
        eq(teams.isDefault, true),
        isNull(teams.deletedAt),
        eq(channelAccounts.channel, 'email'),
        eq(channelAccounts.role, 'inbound'),
        isNull(channelAccounts.deletedAt)
      )
    )
    .limit(1)
  const addresses = await forwardingAddresses(row?.inbox ?? null, exec)
  if (row?.inbox.address) addresses.push(row.inbox.address.trim().toLowerCase())
  if (platformAddress) addresses.push(platformAddress)
  // The address the sender resolver answers platform-inbox mail from.
  const forwardingAddress = row?.inbox.address ?? row?.inbox.config?.forwardingTarget ?? null
  return { addresses: [...new Set(addresses)], platformAddress, forwardingAddress }
}

/** Drafts may be incomplete. Check the actual row being published or edited
 * inside the write transaction, including activation from the list, restores
 * and edits from clients which have an outdated address book. */
export async function assertEmailRoutingReady(workflow: Rule, exec: Pick<Database, 'select'>) {
  const rules = inboundAddressRules(workflow)
  if (!rules.receivedAt) return
  if (rules.duplicate) {
    throw new ValidationError('DUPLICATE_INBOUND_ADDRESS', 'Two paths use the same email address.')
  }
  const { addresses } = await routingAddresses(exec)
  if (rules.invalidAddress || [...rules.addresses].some((value) => !addresses.includes(value))) {
    throw new ValidationError(
      'INVALID_INBOUND_ADDRESS',
      'Choose a connected email address for each rule.'
    )
  }
  const targetTeams = rules.nodes.flatMap((node) =>
    node.type === 'action' && node.action.type === 'assign_team' ? [node.action.teamId] : []
  )
  if (!targetTeams.length) return
  const { teams, isNull } = await import('@/lib/server/db')
  const active = await exec.select({ id: teams.id }).from(teams).where(isNull(teams.deletedAt))
  const ids = new Set(active.map((team) => team.id))
  if (targetTeams.some((id) => !ids.has(id))) {
    throw new ValidationError('INVALID_ROUTING_TEAM', 'Choose an active team for each assignment.')
  }
}
