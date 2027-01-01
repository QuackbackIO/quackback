import type { TicketId } from '@quackback/ids'
import type { Actor } from '@/lib/server/policy/types'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/shared/errors'
import { getIntegration } from '@/lib/server/integrations'
import { safeDestinationLabel } from '@/lib/server/integrations/destination'
import { createTarget } from '@/lib/server/integrations/manual-links'
import {
  installationIdentity,
  syncDestination,
  syncHash,
} from '@/lib/server/integrations/sync/identity'
import type { SyncOperation } from '@/lib/server/integrations/sync/types'
import { continuedPermissions, type Initiator } from '../api-keys/continued-authority'
import { assertConversationVisible } from '../conversation/conversation-visibility'
import { resolvePairConversationId } from './pair-thread.service'
import { assertTicketVisible } from './ticket.service'
import { buildTicketIssueData, getActiveTrackerIntegration } from './ticket-external-links.service'

export type IssueApproval = {
  who: Initiator
  message: 'include' | 'omit'
  revision: string
}

type Connection = NonNullable<Awaited<ReturnType<typeof getActiveTrackerIntegration>>>

/** Bind the review to the exact content, account and destination. No message
 * or credential needs to be copied into the job queue. */
export async function reviewIssue(
  ticketId: TicketId,
  integration: Connection,
  message: IssueApproval['message'],
  actor: Actor
) {
  await assertTicketVisible(ticketId, actor)
  const provider = integration.integrationType
  const definition = getIntegration(provider)
  if (!definition?.issues?.create)
    throw new ValidationError('NOT_SUPPORTED', 'This tracker does not support issue creation.')
  const config = (integration.config ?? {}) as Record<string, unknown>
  // Where an approved issue goes: the same default a create without a choice uses.
  const target = (await createTarget(integration)) ?? { channelId: config.channelId }
  const destination = syncDestination(target, config, definition)
  const destinationLabel = safeDestinationLabel(definition.destination?.label?.(target))
  const pair = message === 'include' ? await resolvePairConversationId(ticketId) : null
  if (pair) {
    if (!actor.permissions?.has(PERMISSIONS.CONVERSATION_VIEW))
      throw new ForbiddenError('FORBIDDEN', 'The linked conversation is unavailable.')
    await assertConversationVisible(pair, actor)
  }
  // Read from the same pair we just authorized, even if the ticket is reassigned.
  // The plain rendering, not the provider's own: that one carries a marker which
  // lets later ticket changes rewrite the issue, past what was reviewed here.
  const { title, bodyMarkdown } = await buildTicketIssueData(
    ticketId,
    message === 'include' ? { pair } : false
  )
  const data = { title, bodyMarkdown }
  const revision = syncHash({
    ticketId,
    provider,
    installation: installationIdentity(integration),
    destination,
    message,
    pair,
    data,
  })
  return { provider, destinationLabel, message, ...data, revision }
}

export async function checkIssueApproval(
  ticketId: TicketId,
  connection: Connection,
  approval: IssueApproval,
  actor: Actor
) {
  const view = await reviewIssue(ticketId, connection, approval.message, actor)
  if (view.revision !== approval.revision)
    throw new ConflictError('STALE_REVIEW', 'Review the ticket and destination again.')
  return { title: view.title, bodyMarkdown: view.bodyMarkdown }
}

/** This is a delayed disclosure to a tracker. Repeat the live role, permission
 * snapshot, row checks, and content check after refreshing the credentials. */
export async function approvedIssueData(
  operation: SyncOperation,
  connection: Connection,
  approval: IssueApproval
) {
  if (
    !approval?.who?.key ||
    approval.who.principalId !== operation.requestedBy ||
    !['include', 'omit'].includes(approval.message)
  )
    return null
  const permissions = await continuedPermissions(approval.who, ['write:account', 'write:chat'])
  if (!permissions?.has(PERMISSIONS.TICKET_ASSIGN) || !permissions.has(PERMISSIONS.TICKET_VIEW))
    return null
  const actor: Actor = {
    principalId: approval.who.principalId,
    role: 'member',
    principalType: 'service',
    scopePrincipalId: approval.who.principalId,
    permissions,
    segmentIds: new Set(),
    apiKeyScopes: ['write:chat', 'write:account'],
  }
  try {
    return await checkIssueApproval(operation.sourceId as TicketId, connection, approval, actor)
  } catch (e) {
    if (
      e instanceof ConflictError ||
      e instanceof ForbiddenError ||
      e instanceof NotFoundError ||
      e instanceof ValidationError
    )
      return null
    throw e
  }
}
