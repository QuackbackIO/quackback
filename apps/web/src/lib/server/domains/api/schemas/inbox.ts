import { resource } from './resource'
import { cursorListErrors } from './errors'
import { inboxQuery, createInboxView, updateInboxView, createPostView } from '../inbox-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const n = z.number().int().nonnegative()
const made = z.object({ id })
const done = z.object({ ok: z.literal(true) })
const view = z.object({
  id,
  name: z.string(),
  filters: z.record(z.string(), z.unknown()),
  isShared: z.boolean(),
})
const linked = z.object({
  id,
  number: n,
  title: z.string(),
  statusName: z.string(),
  statusCategory: z.string(),
})
const item = z.object({
  kind: z.enum(['conversation', 'ticket']),
  id,
  title: z.string().nullable(),
  priority: z.string(),
  status: z.string(),
  unreadCount: n,
  activityAt: z.string(),
  number: n.nullable(),
  linkedTicket: linked.nullable(),
  sortField: z
    .object({
      label: z.string(),
      type: z.enum(['text', 'long_text', 'number', 'date', 'date_time', 'select', 'checkbox']),
      value: z.union([z.string(), z.number(), z.boolean()]),
      overdue: z.boolean().optional(),
    })
    .optional(),
})

const fieldOrder =
  'Use fieldSort for a single value, for example asc:attribute:due or desc:<ticket type ID>:needed. Empty values come last. Missing fields use the default order.'

resource('/inbox', 'Inbox', {
  get: {
    summary: 'Browse conversations and tickets in a single queue',
    description:
      'The open queue is the default. Select facet all for all states. Each branch, linked preview and count follows its own permissions. A linked customer ticket appears once as its conversation. Use tickets list for a ticket-only inventory including linked tickets. Mentions and my assignments require a personal key. ' +
      fieldOrder,
    query: inboxQuery,
    errors: cursorListErrors,
    data: z.array(item),
  },
})
resource('/inbox/counts', 'Inbox', {
  get: {
    summary: 'Count visible open conversations and tickets',
    data: z.object({
      mine: n,
      unassigned: n,
      test: n,
      ticketsByType: z.object({ customer: n, tracker: n, back_office: n }),
    }),
  },
})
const dateRules =
  'Use ticket_field with ticketTypeId and key for a ticket answer. Select rules take option names. For ticket and workspace dates and date_time values, before, after and on take YYYY-MM-DD or a whole number of days from today (-3650 to 3650). Zero means today in the workspace office hours time zone, or UTC by default, and a date_time counts on its day in that zone. Use in_next_days with 1 to 3650 days including today. Set filters.fieldSort with sort null. ' +
  fieldOrder

resource('/inbox-views', 'Inbox', {
  get: {
    summary: 'List visible saved inbox views and pins',
    data: z.array(
      view.extend({
        sort: z.string().nullable(),
        isPinned: z.boolean(),
        archivedFields: z
          .array(z.object({ id: z.string(), label: z.string() }))
          .optional()
          .describe('Archived fields its rules use. The view matches nothing until they return.'),
      })
    ),
  },
  post: {
    summary: 'Save an inbox filter and sort order',
    description: 'Set isShared explicitly to false to keep the view private. ' + dateRules,
    body: createInboxView,
    created: true,
    data: made,
  },
})
resource('/inbox-views/{inboxViewId}', 'Inbox', {
  patch: {
    summary: 'Update a saved inbox view',
    description: dateRules,
    body: updateInboxView,
    data: done,
  },
  delete: { summary: 'Remove a visible inbox view and its pins', data: done },
})
resource('/inbox-views/{inboxViewId}/pin', 'Inbox', {
  put: { summary: 'Pin a visible inbox view', data: done },
  delete: { summary: 'Unpin an inbox view', data: done },
})
resource('/post-views', 'Posts', {
  get: { summary: 'List visible feedback views', data: z.array(view) },
  post: {
    summary: 'Save a feedback filter',
    description: 'Set isShared explicitly to false to keep the view private.',
    body: createPostView,
    created: true,
    data: made,
  },
})
resource('/post-views/{postViewId}', 'Posts', {
  delete: { summary: 'Remove your feedback view or a shared view you administer', data: done },
})
