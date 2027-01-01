import { z } from 'zod'
import { TICKET_TYPES, TICKET_STAGES, CONVERSATION_PRIORITIES } from '@/lib/shared/db-types'
import { TERMLESS_CONVERSATION_SORTS } from '@/lib/shared/conversation/views'
import {
  conversationViewFiltersSchema,
  fieldSortSchema,
} from '@/lib/shared/conversation/view-rules'
import { postViewFiltersSchema } from '@/lib/shared/post/views'
import { INBOX_TRIAGE_FACETS } from '@/lib/shared/inbox/items'
import { inboxChannelFilterSchema } from '@/lib/shared/channels/inbox-filter'

const name = z.string().trim().min(1).max(80)
const filters = conversationViewFiltersSchema.strict()
const isShared = z.boolean().optional()
export const createInboxView = z.strictObject({
  name,
  filters,
  sort: z.enum(TERMLESS_CONVERSATION_SORTS).nullish(),
  isShared,
})
export const updateInboxView = createInboxView
  .partial()
  .refine((value) => Object.keys(value).length > 0)
export const createPostView = z.strictObject({ name, filters: postViewFiltersSchema, isShared })

const toggle = z.enum(['true', 'false']).optional()
const entity = z.string().min(1).max(64).optional()
export const inboxQuery = z
  .strictObject({
    facet: z.enum(INBOX_TRIAGE_FACETS).default('open'),
    kind: z.enum(['conversation', 'ticket']).optional(),
    type: z.enum(TICKET_TYPES).optional(),
    ticketTypeId: entity,
    ticketStage: z.enum(TICKET_STAGES).optional(),
    linkedPairsOnly: toggle,
    priority: z.enum(CONVERSATION_PRIORITIES).optional(),
    search: z.string().trim().min(1).max(500).optional(),
    assignee: entity,
    teamId: entity,
    companyId: entity,
    fieldSort: fieldSortSchema.optional(),
    sort: z
      .enum(['recent', 'oldest', 'created', 'priority', 'sla', 'waiting', 'relevance'])
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z
      .string()
      .max(100000)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
    channel: inboxChannelFilterSchema.optional(),
    mentions: toggle,
  })
  .refine(({ fieldSort, cursor }) => fieldSort !== undefined || !cursor || cursor.length <= 1024)
