import { isValidTypeId } from '@quackback/ids'
import { z } from 'zod'
import {
  bulkUpdateConversationsSchema,
  bulkUpdateTicketsSchema,
} from '@/lib/shared/schemas/inbox-bulk'

type Batch = z.infer<typeof bulkUpdateConversationsSchema> | z.infer<typeof bulkUpdateTicketsSchema>
function validAction({ action }: Batch) {
  switch (action.type) {
    case 'assign':
      return (
        action.assignTo === null ||
        action.assignTo === 'me' ||
        isValidTypeId(action.assignTo, 'principal')
      )
    case 'assign_team':
      return action.teamId === null || isValidTypeId(action.teamId, 'team')
    case 'set_status':
      return isValidTypeId(action.statusId, 'ticket_status')
    case 'tag':
      return isValidTypeId(action.tagId, 'conversation_tag')
    case 'macro':
      return isValidTypeId(action.macroId, 'macro')
    default:
      return true
  }
}

export const ticketBatch = bulkUpdateTicketsSchema
  .refine((data) => data.ticketIds.every((id) => isValidTypeId(id, 'ticket')), 'Supply ticket IDs')
  .refine(validAction, 'Invalid target ID')
export const conversationBatch = bulkUpdateConversationsSchema
  .refine(
    (data) => data.conversationIds.every((id) => isValidTypeId(id, 'conversation')),
    'Supply conversation IDs'
  )
  .refine(validAction, 'Invalid target ID')
