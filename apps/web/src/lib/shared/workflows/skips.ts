import type { SetFieldAction } from '@/lib/server/domains/workflows/workflow.schemas'
import { fieldTicketTypes } from './fields'

export function needsTicket(action: { type: string; target?: string }) {
  return (
    action.type === 'set_ticket_status' ||
    (action.type === 'apply_sla' && action.target === 'ticket')
  )
}

export type WorkflowSkipReason =
  | 'ticket_skipped:no_ticket'
  | 'ticket_skipped:wrong_type'
  | 'field_skipped:empty'
  | 'assignment_skipped:missing_agent'
  | 'assignment_skipped:missing_team'

export function ticketSkip(
  action: SetFieldAction | { type: string; target?: string },
  ticket?: { typeId: string | null } | null
): WorkflowSkipReason | undefined {
  const types = action.type === 'set_field' && 'field' in action ? fieldTicketTypes(action) : []
  if (!ticket && (types.length || needsTicket(action))) return 'ticket_skipped:no_ticket'
  if (types.some((id) => id !== ticket?.typeId)) return 'ticket_skipped:wrong_type'
}
