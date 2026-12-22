import type { PrincipalId, TicketStatusId, TeamId } from '@quackback/ids'
import type { BulkTicketActionInput } from '@/lib/shared/schemas/inbox-bulk'
import type { BulkTicketAction } from './ticket.types'

export function ticketBulkAction(
  action: BulkTicketActionInput,
  filingId: PrincipalId | null
): BulkTicketAction {
  switch (action.type) {
    case 'assign': {
      const assignTo: PrincipalId | null =
        action.assignTo === 'me' ? filingId : ((action.assignTo as PrincipalId | null) ?? null)
      return { type: 'assign', assignTo }
    }
    case 'assign_team':
      return { type: 'assign_team', teamId: (action.teamId as TeamId | null) ?? null }
    case 'priority':
      return { type: 'priority', priority: action.priority }
    case 'set_status':
      return { type: 'set_status', statusId: action.statusId as TicketStatusId }
    case 'set_due':
      return { type: 'set_due', dueAt: action.dueAt ? new Date(action.dueAt) : null }
  }
}
