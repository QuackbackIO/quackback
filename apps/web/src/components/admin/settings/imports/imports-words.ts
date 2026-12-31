/**
 * Words the Imports & exports page builds from data: run statuses, the
 * exported record kinds, file sizes, the CSV kinds and the import endpoint's
 * refusals, in the teammate's language.
 */
import { defineMessage, defineMessages, type IntlShape, type MessageDescriptor } from 'react-intl'
import type { ImportRefusal } from '@/lib/shared/import-refusal'

export const RUN_STATUS = defineMessages({
  pending: { id: 'admin.settings.imports.status.pending', defaultMessage: 'Queued' },
  dry_run: { id: 'admin.settings.imports.status.dryRun', defaultMessage: 'Validating' },
  importing: { id: 'admin.settings.imports.status.importing', defaultMessage: 'Importing' },
  exporting: { id: 'admin.settings.imports.status.exporting', defaultMessage: 'Exporting' },
  completed: { id: 'admin.settings.imports.status.completed', defaultMessage: 'Completed' },
  failed: { id: 'admin.settings.imports.status.failed', defaultMessage: 'Failed' },
})

/** The record kinds a workspace export counts, by the export's own key. */
const ENTITY = {
  posts: defineMessage<{ count: number }>({
    id: 'admin.settings.imports.entity.posts',
    defaultMessage: '{count, plural, one {# post} other {# posts}}',
  }),
  boards: defineMessage<{ count: number }>({
    id: 'admin.settings.imports.entity.boards',
    defaultMessage: '{count, plural, one {# board} other {# boards}}',
  }),
  statuses: defineMessage<{ count: number }>({
    id: 'admin.settings.imports.entity.statuses',
    defaultMessage: '{count, plural, one {# status} other {# statuses}}',
  }),
  tags: defineMessage<{ count: number }>({
    id: 'admin.settings.imports.entity.tags',
    defaultMessage: '{count, plural, one {# tag} other {# tags}}',
  }),
  users: defineMessage<{ count: number }>({
    id: 'admin.settings.imports.entity.users',
    defaultMessage: '{count, plural, one {# user} other {# users}}',
  }),
  kb_articles: defineMessage<{ count: number }>({
    id: 'admin.settings.imports.entity.kbArticles',
    defaultMessage: '{count, plural, one {# help center article} other {# help center articles}}',
  }),
  conversations: defineMessage<{ count: number }>({
    id: 'admin.settings.imports.entity.conversations',
    defaultMessage: '{count, plural, one {# conversation} other {# conversations}}',
  }),
  post_votes: defineMessage<{ count: number }>({
    id: 'admin.settings.imports.entity.postVotes',
    defaultMessage: '{count, plural, one {# post vote} other {# post votes}}',
  }),
  companies: defineMessage<{ count: number }>({
    id: 'admin.settings.imports.entity.companies',
    defaultMessage: '{count, plural, one {# company} other {# companies}}',
  }),
  post_comments: defineMessage<{ count: number }>({
    id: 'admin.settings.imports.entity.postComments',
    defaultMessage: '{count, plural, one {# post comment} other {# post comments}}',
  }),
  changelog_entries: defineMessage<{ count: number }>({
    id: 'admin.settings.imports.entity.changelogEntries',
    defaultMessage: '{count, plural, one {# changelog entry} other {# changelog entries}}',
  }),
}

const WORDS = {
  more: defineMessage<{ shown: string; rest: number }>({
    id: 'admin.settings.imports.entity.more',
    defaultMessage: '{shown} +{rest} more',
  }),
  bytes: defineMessage<{ size: string }>({
    id: 'admin.settings.imports.size.bytes',
    defaultMessage: '{size} B',
  }),
  kilobytes: defineMessage<{ size: string }>({
    id: 'admin.settings.imports.size.kilobytes',
    defaultMessage: '{size} KB',
  }),
  megabytes: defineMessage<{ size: string }>({
    id: 'admin.settings.imports.size.megabytes',
    defaultMessage: '{size} MB',
  }),
}

/** "1.2 MB" in the page's language. */
export function formatBytesIn(intl: IntlShape, bytes: number): string {
  const size = (value: number) =>
    intl.formatNumber(value, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  if (bytes < 1024) return intl.formatMessage(WORDS.bytes, { size: intl.formatNumber(bytes) })
  if (bytes < 1024 * 1024) return intl.formatMessage(WORDS.kilobytes, { size: size(bytes / 1024) })
  return intl.formatMessage(WORDS.megabytes, { size: size(bytes / (1024 * 1024)) })
}

/** "1,204 posts · 86 companies · 5,632 post votes +4 more" in the page's language. */
export function summarizeEntityCountsIn(intl: IntlShape, counts: Record<string, number>): string {
  const entries = Object.entries(counts)
  if (entries.length === 0) return '-'
  const shown = entries.slice(0, 3).map(([key, count]) => {
    const message = (ENTITY as Record<string, (typeof ENTITY)[keyof typeof ENTITY]>)[key]
    return message
      ? intl.formatMessage(message, { count })
      : `${intl.formatNumber(count)} ${key.replace(/_/g, ' ')}`
  })
  const rest = entries.length - shown.length
  return rest > 0
    ? intl.formatMessage(WORDS.more, { shown: shown.join(' · '), rest })
    : shown.join(' · ')
}

const REFUSAL: Record<ImportRefusal['code'], MessageDescriptor> = {
  NOT_ALLOWED: {
    id: 'admin.settings.imports.refusal.notAllowed',
    defaultMessage: 'Only admins can import data',
  },
  TOO_LARGE: {
    id: 'admin.settings.imports.refusal.tooLarge',
    defaultMessage: 'File size exceeds 10MB limit',
  },
  REQUEST_TOO_LARGE: {
    id: 'admin.settings.imports.refusal.requestTooLarge',
    defaultMessage: 'Request body exceeds 10MB limit',
  },
  NO_FILE: { id: 'admin.settings.imports.refusal.noFile', defaultMessage: 'No file provided' },
  NOT_CSV: { id: 'admin.settings.imports.refusal.notCsv', defaultMessage: 'File must be a CSV' },
  BOARD_ID_INVALID: {
    id: 'admin.settings.imports.refusal.boardIdInvalid',
    defaultMessage: 'Invalid board ID format',
  },
  BOARD_NOT_FOUND: {
    id: 'admin.settings.imports.refusal.boardNotFound',
    defaultMessage: 'Board not found',
  },
  NO_BOARDS: {
    id: 'admin.settings.imports.refusal.noBoards',
    defaultMessage: 'No boards found. Create a board first.',
  },
  UNREADABLE: {
    id: 'admin.settings.imports.refusal.parseError',
    defaultMessage: 'CSV parsing error: {detail}',
  },
  MISSING_COLUMNS: {
    id: 'admin.settings.imports.refusal.missingColumns',
    defaultMessage: 'Missing required columns: {columns}',
  },
  EMPTY: { id: 'admin.settings.imports.refusal.empty', defaultMessage: 'CSV file is empty' },
  TOO_MANY_ROWS: {
    id: 'admin.settings.imports.refusal.tooManyRows',
    defaultMessage: 'File exceeds maximum of {max} rows',
  },
}

/**
 * The import endpoint's refusal in the teammate's language, or the English
 * it sent when it carries no code this page knows, or `fallback`.
 */
export function importRefusalText(intl: IntlShape, body: unknown, fallback: string): string {
  const refusal = (body ?? {}) as Partial<ImportRefusal>
  const message = refusal.code ? REFUSAL[refusal.code] : undefined
  if (message) {
    return intl.formatMessage(message, {
      columns: intl.formatList(refusal.columns ?? [], { type: 'unit' }),
      max: intl.formatNumber(refusal.maxRows ?? 0),
      detail: refusal.detail ?? '',
    })
  }
  return refusal.error ?? fallback
}
