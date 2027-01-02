import { z } from 'zod'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { CONVERSATION_PRIORITIES } from '@/lib/shared/db-types'

/**
 * One inbox bulk action, discriminated on `type`. Each variant maps 1:1 onto the
 * single-conversation service op its non-bulk fn calls, so a bulk apply is
 * exactly N individual applies (identical realtime publish + webhook + triage-wake).
 */
export const bulkConversationActionSchema = z.discriminatedUnion('type', [
  // assignTo: 'me' = the acting agent, a principal id, or null to unassign.
  z.strictObject({ type: z.literal('assign'), assignTo: z.string().nullable() }),
  z.strictObject({ type: z.literal('assign_team'), teamId: z.string().nullable() }),
  z.strictObject({
    type: z.literal('priority'),
    priority: z.enum(['none', 'low', 'medium', 'high', 'urgent']),
  }),
  // until: ISO wake time, or null = snooze until the customer next replies.
  z.strictObject({ type: z.literal('snooze'), until: z.string().datetime().nullable() }),
  // Add an EXISTING label to each conversation. Minting taxonomy needs
  // conversation.manage_tags and stays on the single-conversation add fn, so a
  // batch can only apply a label that already exists.
  z.strictObject({ type: z.literal('tag'), tagId: z.string() }),
  z.strictObject({ type: z.literal('close') }),
  z.strictObject({ type: z.literal('reopen') }),
  // Spam-view actions: restore returns a spam-ended thread to the open queue;
  // delete_forever hard-deletes it (spam-ended only — the service enforces).
  z.strictObject({ type: z.literal('restore_spam') }),
  z.strictObject({ type: z.literal('delete_forever') }),
  // Reply with a macro: the body is rendered against each conversation's own
  // visitor context and posted as an agent reply, then the macro's bundled
  // actions run (mirrors applyMacroFn's render + apply, sent immediately).
  z.strictObject({ type: z.literal('macro'), macroId: z.string() }),
])

type BulkConversationAction = z.infer<typeof bulkConversationActionSchema>

export const bulkUpdateConversationsSchema = z.strictObject({
  // Cap the batch so a single call can't fan out unbounded writes/publishes.
  conversationIds: z
    .array(z.string())
    .min(1)
    .max(200)
    .refine((ids) => new Set(ids).size === ids.length, 'Choose each ID once'),
  action: bulkConversationActionSchema,
})

/** Gate a bulk action on the SAME permission its single-conversation fn uses:
 *  (re)assignment mirrors assignConversationFn/assignConversationTeamFn
 *  (conversation.assign); labelling mirrors addConversationTagFn
 *  (conversation.set_tags); a macro reply mirrors applyMacroFn
 *  (conversation.reply); status/priority/snooze mirror the set-status fns. */
export function permissionForBulkAction(type: BulkConversationAction['type']) {
  if (type === 'assign' || type === 'assign_team') return PERMISSIONS.CONVERSATION_ASSIGN
  if (type === 'tag') return PERMISSIONS.CONVERSATION_SET_TAGS
  if (type === 'macro') return PERMISSIONS.CONVERSATION_REPLY
  // A permanent delete is destructive — gated on conversation.manage, the
  // catalogue's delete permission, not on the status permission a restore
  // legitimately rides.
  if (type === 'delete_forever') return PERMISSIONS.CONVERSATION_MANAGE
  return PERMISSIONS.CONVERSATION_SET_STATUS
}

/** One attribute or ticket field value as sent over the wire. Null clears it. */
export const attributeValueSchema = z.union([
  z.string().max(64000),
  z.number(),
  z.boolean(),
  z.array(z.string().max(128)).max(100),
  z.null(),
])

export const bulkTicketActionSchema = z.discriminatedUnion('type', [
  // assignTo: 'me' = the acting agent, a principal id, or null to unassign.
  z.strictObject({ type: z.literal('assign'), assignTo: z.string().nullable() }),
  z.strictObject({ type: z.literal('assign_team'), teamId: z.string().nullable() }),
  z.strictObject({ type: z.literal('priority'), priority: z.enum(CONVERSATION_PRIORITIES) }),
  z.strictObject({ type: z.literal('set_status'), statusId: z.string() }),
  // kind 'field' is an answer on the ticket's type; without it, a workspace
  // attribute. The value is checked against the field for each ticket.
  z.strictObject({
    type: z.literal('set_field'),
    kind: z.literal('field').optional(),
    key: z.string().min(1).max(64),
    value: attributeValueSchema,
  }),
])

/** Client-facing action shape (plain strings; the handler narrows to branded
 *  TypeIDs after validation) — what inbox callers build against. */
export type BulkTicketActionInput = z.infer<typeof bulkTicketActionSchema>

export const bulkUpdateTicketsSchema = z.strictObject({
  // Cap the batch so a single call can't fan out unbounded writes/publishes.
  ticketIds: z
    .array(z.string())
    .min(1)
    .max(200)
    .refine((ids) => new Set(ids).size === ids.length, 'Choose each ID once'),
  action: bulkTicketActionSchema,
})

/** Gate a bulk action on the SAME permission its single-ticket fn uses:
 *  (re)assignment mirrors assignTicketFn (ticket.assign); priority/status
 *  mirror the set-status fns — same split as the conversation bulk fn's
 *  `permissionForBulkAction`. */
export function permissionForBulkTicketAction(type: BulkTicketActionInput['type']) {
  return type === 'assign' || type === 'assign_team'
    ? PERMISSIONS.TICKET_ASSIGN
    : PERMISSIONS.TICKET_SET_STATUS
}
