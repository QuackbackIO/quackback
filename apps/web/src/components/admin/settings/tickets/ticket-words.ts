/**
 * Settings > Ticket statuses and Ticket types: the words for status
 * categories, customer stages, field types and type categories, in the
 * teammate's language.
 */
import { defineMessages, type IntlShape } from 'react-intl'
import type { TicketStage, TicketStatusCategory, TicketType } from '@/lib/shared/db-types'
import type { TicketFormFieldType } from '@/lib/shared/tickets'

/** A status category's name and its effect on an SLA clock. */
export const CATEGORY_LABELS = defineMessages({
  open: { id: 'admin.settings.tickets.category.open', defaultMessage: 'Open' },
  pending: { id: 'admin.settings.tickets.category.pending', defaultMessage: 'Pending' },
  closed: { id: 'admin.settings.tickets.category.closed', defaultMessage: 'Closed' },
}) satisfies Record<TicketStatusCategory, unknown>

export const CATEGORY_SLA = defineMessages({
  open: { id: 'admin.settings.tickets.category.slaRuns', defaultMessage: 'SLA runs' },
  pending: { id: 'admin.settings.tickets.category.slaPauses', defaultMessage: 'SLA pauses' },
  closed: { id: 'admin.settings.tickets.category.slaStops', defaultMessage: 'SLA stops' },
}) satisfies Record<TicketStatusCategory, unknown>

/** Short helper under each stage label input, saying where the label shows. */
export const STAGE_HINTS = defineMessages({
  received: {
    id: 'admin.settings.tickets.stage.received',
    defaultMessage: 'Just submitted, not picked up yet',
  },
  in_progress: {
    id: 'admin.settings.tickets.stage.inProgress',
    defaultMessage: 'A teammate is working on it',
  },
  awaiting_requester: {
    id: 'admin.settings.tickets.stage.awaitingRequester',
    defaultMessage: 'Waiting on the requester to reply',
  },
  resolved: { id: 'admin.settings.tickets.stage.resolved', defaultMessage: 'Marked done' },
}) satisfies Record<TicketStage, unknown>

export const FIELD_TYPE_LABELS = defineMessages({
  text: { id: 'admin.settings.tickets.fieldType.text', defaultMessage: 'Text' },
  long_text: { id: 'admin.settings.tickets.fieldType.longText', defaultMessage: 'Long text' },
  number: { id: 'admin.settings.tickets.fieldType.number', defaultMessage: 'Number' },
  select: { id: 'admin.settings.tickets.fieldType.select', defaultMessage: 'Select' },
  date: { id: 'admin.settings.tickets.fieldType.date', defaultMessage: 'Date' },
  date_time: {
    id: 'admin.settings.tickets.fieldType.dateTime',
    defaultMessage: 'Date and time',
  },
  checkbox: { id: 'admin.settings.tickets.fieldType.checkbox', defaultMessage: 'Checkbox' },
}) satisfies Record<TicketFormFieldType, unknown>

/** What a type's category means, beside its name in the type list. */
export const TYPE_CATEGORY_NOTES = defineMessages({
  customer: {
    id: 'admin.settings.tickets.typeCategory.customer',
    defaultMessage: 'Customers submit these from the portal and Messenger.',
  },
  back_office: {
    id: 'admin.settings.tickets.typeCategory.backOffice',
    defaultMessage: 'Internal only, customers never see them.',
  },
  tracker: {
    id: 'admin.settings.tickets.typeCategory.tracker',
    defaultMessage: 'Internal work item. Status changes cascade to linked tickets.',
  },
}) satisfies Record<TicketType, unknown>

/** A status that shows customers no stage: its select value and its words. */
export const HIDDEN = 'hidden'

export const HIDDEN_STAGE = { id: 'admin.settings.tickets.stage.hidden', defaultMessage: 'Hidden' }

/**
 * A refused delete, worded here by its code: a status still on tickets (with
 * the count the server sends), the default status, or the last of its
 * category. Null for any other failure.
 */
export function refusalWords(intl: IntlShape, error: unknown): string | null {
  const { code, values } = (error ?? {}) as { code?: unknown; values?: { count?: unknown } }
  switch (code) {
    case 'CANNOT_DELETE_IN_USE':
      return typeof values?.count === 'number'
        ? intl.formatMessage(
            {
              id: 'admin.settings.tickets.statuses.inUse',
              defaultMessage:
                '{count, plural, one {Cannot delete status. # ticket uses it. Reassign it first.} other {Cannot delete status. # tickets use it. Reassign them first.}}',
            },
            { count: values.count }
          )
        : intl.formatMessage({
            id: 'admin.settings.tickets.statuses.inUseNoCount',
            defaultMessage: 'Cannot delete status. Tickets use it. Reassign them first.',
          })
    case 'CANNOT_DELETE_DEFAULT':
      return intl.formatMessage({
        id: 'admin.settings.tickets.statuses.cannotDeleteDefault',
        defaultMessage: 'Cannot delete the default status. Set another status as default first.',
      })
    case 'CANNOT_DELETE_LAST_IN_CATEGORY':
      return intl.formatMessage({
        id: 'admin.settings.tickets.statuses.cannotDeleteLast',
        defaultMessage: 'Cannot delete the last status in its category.',
      })
    default:
      return null
  }
}
