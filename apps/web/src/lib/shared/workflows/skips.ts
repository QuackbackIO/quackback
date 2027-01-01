export function needsTicket(action: { type: string; target?: string }) {
  return (
    action.type === 'set_ticket_status' ||
    action.type === 'add_ticket_watcher' ||
    (action.type === 'apply_sla' && action.target === 'ticket')
  )
}

export type WorkflowSkipReason =
  | 'ticket_skipped:no_ticket'
  | 'assignment_skipped:missing_agent'
  | 'assignment_skipped:missing_team'
