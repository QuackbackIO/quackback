/** What the unified inbox list accepts. Kept apart from the server function,
 *  which every admin page loads through the inbox route. */
import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'
import {
  TICKET_TYPES,
  TICKET_STAGES,
  TICKET_STATUS_CATEGORIES,
  CONVERSATION_PRIORITIES,
} from '@/lib/shared/db-types'
import { MAX_VIEW_RULES } from '@/lib/shared/conversation/views'
import {
  conversationAttributeFilterSchema,
  fieldSortSchema,
  ticketFieldFilterSchema,
} from '@/lib/shared/conversation/view-rules'
import { INBOX_TRIAGE_FACETS } from '@/lib/shared/inbox/items'
import { PageLimitMinOneSchema } from '@/lib/shared/schemas/taxonomy'
import { inboxChannelFilterSchema } from '@/lib/shared/channels/inbox-filter'

const ticketTypeSchema = z.enum(TICKET_TYPES)
const ticketStageSchema = z.enum(TICKET_STAGES)
const prioritySchema = z.enum(CONVERSATION_PRIORITIES)
const inboxSortSchema = z.enum([
  'recent',
  'oldest',
  'created',
  'priority',
  'sla',
  'waiting',
  'relevance',
])

const inboxListInput = z.object({
  facet: z.enum(INBOX_TRIAGE_FACETS),
  kinds: z
    .array(z.enum(['conversation', 'ticket']))
    .min(1)
    .max(2)
    .optional(),
  ticketType: ticketTypeSchema.optional(),
  /** The Phase 4 registry-type filter (the tickets-branch type dropdown);
   *  validated to a `ticket_type` TypeID in the handler. */
  ticketTypeId: z.string().optional(),
  /** A saved view's `ticket_stage` rule (unified inbox §2.8); no chip sets
   *  this directly. */
  ticketStage: ticketStageSchema.optional(),
  ticketStatusCategory: z.enum(TICKET_STATUS_CATEGORIES).optional(),
  tagIds: z
    .array(
      z
        .string()
        .max(64)
        .refine((id) => isValidTypeId(id, 'conversation_tag'))
    )
    .min(1)
    .max(MAX_VIEW_RULES)
    .optional(),
  source: z.string().min(1).max(32).optional(),
  waitingOnly: z.boolean().optional(),
  ticketFieldFilters: z.array(ticketFieldFilterSchema).min(1).max(MAX_VIEW_RULES).optional(),
  attributeFilters: z
    .array(conversationAttributeFilterSchema)
    .min(1)
    .max(MAX_VIEW_RULES)
    .optional(),
  /** Convergence alias semantics: restrict the conversation branch to pair
   *  conversations (the Tickets-section customer-category scopes). */
  linkedPairsOnly: z.boolean().optional(),
  priority: prioritySchema.optional(),
  search: z.string().optional(),
  /** 'me' | 'unassigned' | a teammate principal id; validated in the handler
   *  (mirrors listTicketsFn/listConversationsFn's assignee handling). */
  assignee: z.string().optional(),
  teamId: z.string().optional(),
  companyId: z.string().optional(),
  fieldSort: fieldSortSchema.optional(),
  sort: inboxSortSchema.optional(),
  limit: PageLimitMinOneSchema,
  cursor: z.string().optional(),
  channel: inboxChannelFilterSchema.optional(),
  /** The Mentions view: threads whose internal notes @-mention the requesting
   *  teammate. A flag, never a principal id: whose mentions are listed is
   *  resolved from auth, so no one can read who mentioned whom. */
  mentions: z.boolean().optional(),
})

// Tags and attributes share the same rule budget in the saved view.
export const listInboxItemsSchema = inboxListInput.refine(
  ({ tagIds, attributeFilters, ticketFieldFilters, source, waitingOnly, ticketStatusCategory }) =>
    (tagIds?.length ?? 0) +
      (attributeFilters?.length ?? 0) +
      (ticketFieldFilters?.length ?? 0) +
      [source, waitingOnly, ticketStatusCategory].filter(Boolean).length <=
    MAX_VIEW_RULES
)
