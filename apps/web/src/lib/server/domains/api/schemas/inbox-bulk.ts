import { resource } from './resource'
import { validationErrors } from './errors'
import { ticketBatch, conversationBatch } from '../inbox-bulk-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const receipt = z.object({
  succeeded: z.array(id),
  failed: z.array(z.object({ id, code: z.enum(['CHECK_RECORD', 'CHECK_REPLY']) })),
  complete: z.boolean(),
})

resource('/tickets/bulk', 'Tickets', {
  post: {
    summary: 'Apply one action to up to 200 tickets with per-record results',
    description:
      'Each ID is processed once. Check failed IDs before retrying. The action must include one assignment, priority, status or field change. For set_field, send kind "field" for a ticket type answer or omit it for a workspace attribute, with the values that PATCH /tickets/{ticketId}/attributes accepts. Send null to clear. A ticket that already has the value counts as succeeded.',
    body: ticketBatch,
    errors: validationErrors('INVALID_ASSIGNEE'),
    data: receipt,
  },
})
resource('/conversations/bulk', 'Conversations', {
  post: {
    summary: 'Apply one action to up to 200 conversations with per-record results',
    description:
      'Each ID is processed once. Check failed IDs before retrying. A macro sends a reply immediately. A failed result can mean a reply was sent but some follow-up actions failed. delete_forever only applies to spam and is irreversible.',
    body: conversationBatch,
    errors: validationErrors('INVALID_ASSIGNEE'),
    data: receipt,
  },
})
resource('/tickets/{ticketId}', 'Tickets', {
  delete: {
    summary: 'Soft-delete one ticket',
    description: 'Requires write:chat and all corresponding workspace permissions.',
    data: z.object({ id, deleted: z.boolean() }),
  },
})
