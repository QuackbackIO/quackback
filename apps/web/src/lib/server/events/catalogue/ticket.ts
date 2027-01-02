/** Ticket-family event declarations (WO-2). created/updated/status_changed are workflow triggers. */
import { decl } from './helpers'

const S = 'support'

export const ticketCreated = decl(
  'ticket.created',
  'ticket',
  { webhook: true, workflow: true, notification: 'ticket_created' },
  S
)
export const ticketUpdated = decl('ticket.updated', 'ticket', { webhook: true, workflow: true }, S)
export const ticketStatusChanged = decl(
  'ticket.status_changed',
  'ticket',
  { webhook: true, workflow: true, notification: 'ticket_status_changed' },
  S
)
export const ticketAssigned = decl(
  'ticket.assigned',
  'ticket',
  { webhook: true, notification: 'ticket_assigned' },
  S
)
export const ticketReplied = decl(
  'ticket.replied',
  'ticket',
  { webhook: true, notification: 'ticket_replied' },
  S
)
export const ticketNoteAdded = decl(
  'ticket.note_added',
  'ticket',
  { webhook: true, notification: 'ticket_note_added' },
  S
)
// The linked-issue close-the-loop signal. Webhook-exposed like the rest of the
// ticket family (the family drift gate pins this); loop-safe because outbound
// tracker hooks only ever fire on post.created.
export const ticketExternalStatusChanged = decl(
  'ticket.external_status_changed',
  'ticket',
  { webhook: true, notification: 'ticket_external_status_changed' },
  S
)
