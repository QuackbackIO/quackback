import type { z } from 'zod'
import type { TicketId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ValidationError } from '@/lib/shared/errors'
import {
  permissionForBulkAction,
  permissionForBulkTicketAction,
} from '@/lib/shared/schemas/inbox-bulk'
import { bulkUpdateTickets, softDeleteTicket } from '../tickets/ticket.service'
import { ticketBulkAction } from '../tickets/bulk'
import { updateConversations } from '../../messages/conversation-bulk'
import { assertApiPermissions, type ApiAuthContext } from './auth'
import { serviceActorFromApiAuth } from './service-actor'
import { parseTypeId } from './validation'
import type { ticketBatch, conversationBatch } from './inbox-bulk-contract'

type Tickets = z.infer<typeof ticketBatch>
type Conversations = z.infer<typeof conversationBatch>

function assignee(auth: ApiAuthContext, action: (Tickets | Conversations)['action']) {
  if (action.type === 'assign' && action.assignTo === 'me' && !auth.scopePrincipalId)
    throw new ValidationError(
      'INVALID_ASSIGNEE',
      'Workspace keys must choose an explicit teammate or null.'
    )
  return auth.scopePrincipalId ?? null
}

// Never forward raw per-row exceptions. They can include provider messages,
// database details or information about another record in the batch.
function receipt(result: { succeeded: string[]; failed: { id: string }[] }, macro = false) {
  const { succeeded, failed } = result
  return {
    succeeded,
    failed: failed.map(({ id }) => ({ id, code: macro ? 'CHECK_REPLY' : 'CHECK_RECORD' })),
    complete: failed.length === 0,
  }
}

export async function updateManyTickets(auth: ApiAuthContext, input: Tickets) {
  assertApiPermissions(auth, [
    PERMISSIONS.TICKET_VIEW,
    permissionForBulkTicketAction(input.action.type),
  ])
  const action = ticketBulkAction(input.action, assignee(auth, input.action))
  const result = await bulkUpdateTickets(
    input.ticketIds as TicketId[],
    action,
    serviceActorFromApiAuth(auth)
  )
  return receipt(result)
}

export async function updateManyConversations(auth: ApiAuthContext, input: Conversations) {
  const { action } = input
  assertApiPermissions(auth, [PERMISSIONS.CONVERSATION_VIEW, permissionForBulkAction(action.type)])
  // The underlying agent writes all require reply access except a label change.
  if (action.type !== 'tag') assertApiPermissions(auth, [PERMISSIONS.CONVERSATION_REPLY])
  const result = await updateConversations(input, serviceActorFromApiAuth(auth), {
    principalId: auth.principalId,
    filingId: assignee(auth, action),
    displayName: auth.principal?.displayName ?? 'API',
  })
  return receipt(result, action.type === 'macro')
}

export async function removeTicket(auth: ApiAuthContext, id: string) {
  await softDeleteTicket(parseTypeId<TicketId>(id, 'ticket'), serviceActorFromApiAuth(auth))
  return { id, deleted: true }
}
