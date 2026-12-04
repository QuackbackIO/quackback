/**
 * Turns whatever a failed call threw into words fit to show a person.
 *
 * A message someone wrote for people ("A board with this slug already
 * exists") is shown as written. Everything else, a failure the server hid, a
 * dropped connection, a bug in the browser, is worded here, and the caller's
 * `fallback` names the action that did not happen ("Couldn't create roadmap").
 *
 * Team members get the fuller wording and the reference code. Visitors on the
 * portal and widget get the caller's own line, which is already in their
 * language, and nothing more.
 */
import {
  UNEXPECTED_ERROR_MESSAGE,
  errorReferenceOf,
  splitErrorReference,
} from '@/lib/shared/error-reference'
import { STALE_BUILD_MESSAGE } from '@/lib/shared/stale-build'

export interface ErrorNotice {
  title: string
  description?: string
  /** The code that finds the real error in the server logs. */
  reference?: string
  action?: 'reload' | 'sign-in'
}

export interface ErrorAudience {
  /** A member of the workspace team, as opposed to a portal or widget visitor. */
  team: boolean
  /** Whether the browser believes it has a connection. */
  online: boolean
}

/**
 * The words this module adds. Callers pass them in the page's language (the
 * browser keeps the current set in `lib/client/error-notice-words.ts`); they
 * default to the English. Visitors only ever see the caller's fallback, which
 * is already theirs.
 */
export const ERROR_NOTICE_MESSAGES = {
  unexpected: {
    id: 'admin.shell.errorNotice.unexpected',
    defaultMessage: UNEXPECTED_ERROR_MESSAGE,
  },
  updatedTitle: {
    id: 'admin.shell.errorNotice.updatedTitle',
    defaultMessage: 'Quackback was updated',
  },
  updatedDescription: {
    id: 'admin.shell.errorNotice.updatedDescription',
    defaultMessage: 'Reload to keep working.',
  },
  unreachable: {
    id: 'admin.shell.errorNotice.unreachable',
    defaultMessage: "Couldn't reach the server",
  },
  offline: { id: 'admin.shell.errorNotice.offline', defaultMessage: "You're offline" },
  connectionDescription: {
    id: 'admin.shell.errorNotice.connectionDescription',
    defaultMessage: 'Check your connection and try again.',
  },
  signedOutTitle: {
    id: 'admin.shell.errorNotice.signedOutTitle',
    defaultMessage: "You've been signed out",
  },
  signedOutDescription: {
    id: 'admin.shell.errorNotice.signedOutDescription',
    defaultMessage: 'Sign in again to continue.',
  },
  denied: {
    id: 'admin.shell.errorNotice.denied',
    defaultMessage: "You don't have permission to do that",
  },
  invalidDetails: {
    id: 'admin.shell.errorNotice.invalidDetails',
    defaultMessage: "Some details aren't valid. Check the form and try again.",
  },
  reference: { id: 'admin.shell.errorNotice.reference', defaultMessage: 'Ref {reference}' },
  reload: { id: 'admin.shell.errorNotice.reload', defaultMessage: 'Reload' },
  signIn: { id: 'admin.shell.errorNotice.signIn', defaultMessage: 'Sign in' },
  copy: { id: 'admin.shell.errorNotice.copy', defaultMessage: 'Copy' },
  saveFailed: { id: 'admin.shell.errorNotice.saveFailed', defaultMessage: "Couldn't save" },
  saveTryAgain: {
    id: 'admin.shell.errorNotice.saveTryAgain',
    defaultMessage: "Couldn't save. Try again.",
  },
  saveFailedReason: {
    id: 'admin.shell.errorNotice.saveFailedReason',
    defaultMessage: "Couldn't save. {reason}",
  },
} as const

/**
 * Refusals the server explains by code, worded in the page's language. The
 * English is the server's own sentence for that code, except for a code the
 * server sends with more than one sentence (a plan refusal), whose English is
 * one sentence that holds for all of them. A code not listed here
 * shows the server's sentence as written. A `{name}` in the words is filled
 * from the refusal's own values (a plan cap's size); when the refusal does not
 * carry that value, the words are not used and the server's sentence shows.
 */
export const ERROR_CODE_MESSAGES = {
  NOTIFICATION_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.notificationNotFound',
    defaultMessage: 'Notification not found',
  },
  CLOUD_UNAVAILABLE: {
    id: 'admin.shell.errorNotice.code.cloudUnavailable',
    defaultMessage: 'Quackback Cloud is temporarily unavailable. Please try again.',
  },
  DOMAIN_NOT_PUBLIC: {
    id: 'admin.shell.errorNotice.code.domainNotPublic',
    defaultMessage: 'Must be a public FQDN (e.g. "acme.com")',
  },
  EMAIL_TAKEN: {
    id: 'admin.shell.errorNotice.code.emailTaken',
    defaultMessage: 'A user with this email already exists',
  },
  USER_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.userNotFound',
    defaultMessage: 'User not found',
  },
  INVALID_EMAIL: {
    id: 'admin.shell.errorNotice.code.invalidEmail',
    defaultMessage: 'Enter a valid email address',
  },
  CONVERSATION_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.conversationNotFound',
    defaultMessage: 'Conversation not found',
  },
  TICKET_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.ticketNotFound',
    defaultMessage: 'Ticket not found',
  },
  MESSAGE_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.messageNotFound',
    defaultMessage: 'Message not found',
  },
  MACRO_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.macroNotFound',
    defaultMessage: 'Macro not found',
  },
  INVALID_ASSIGNEE: {
    id: 'admin.shell.errorNotice.code.invalidAssignee',
    defaultMessage: 'Can only assign to a team member',
  },
  INVALID_WATCHER: {
    id: 'admin.shell.errorNotice.code.invalidWatcher',
    defaultMessage: 'Can only add team members as watchers',
  },
  LINK_FAILED: {
    id: 'admin.shell.errorNotice.code.linkFailed',
    defaultMessage: 'Could not link the issue. Please try again.',
  },
  REPLY_ALL_ATTACHMENTS: {
    id: 'admin.shell.errorNotice.code.replyAllAttachments',
    defaultMessage: 'Reply all cannot include attachments',
  },
  TAG_NOT_ARCHIVED: {
    id: 'admin.shell.errorNotice.code.tagNotArchived',
    defaultMessage: 'Archive the tag before deleting it permanently',
  },
  SUPPORT_INBOX_NOT_ENABLED: {
    id: 'admin.shell.errorNotice.code.supportInboxNotEnabled',
    defaultMessage: 'Support inbox is not enabled',
  },
  POST_NOT_PENDING: {
    id: 'admin.shell.errorNotice.code.postNotPending',
    defaultMessage: 'Post is not awaiting review',
  },
  COMMENT_NOT_PENDING: {
    id: 'admin.shell.errorNotice.code.commentNotPending',
    defaultMessage: 'Comment is not awaiting review',
  },
  INVALID_MERGE: {
    id: 'admin.shell.errorNotice.code.invalidMerge',
    defaultMessage: 'A post cannot be merged into itself',
  },
  NOT_MERGED: {
    id: 'admin.shell.errorNotice.code.notMerged',
    defaultMessage: 'This post is not currently merged into another post',
  },
  INVALID_OWNER: {
    id: 'admin.shell.errorNotice.code.invalidOwner',
    defaultMessage: 'A post owner must be a teammate',
  },
  INVALID_ROADMAP_BUCKET: {
    id: 'admin.shell.errorNotice.code.invalidRoadmapBucket',
    defaultMessage: 'Invalid roadmap date bucket',
  },
  ALREADY_MERGED: {
    id: 'admin.shell.errorNotice.code.alreadyMerged',
    defaultMessage: 'This post is already merged into another post. Reload and try again.',
  },
  INVALID_MERGE_TARGET: {
    id: 'admin.shell.errorNotice.code.invalidMergeTarget',
    defaultMessage: 'These posts cannot be merged this way. Reload and try again.',
  },
  ARCHIVE_SELECTION_UNAVAILABLE: {
    id: 'admin.shell.errorNotice.code.archiveSelectionUnavailable',
    defaultMessage: 'An issue chosen for archiving is no longer linked. Reload and try again.',
  },
  INVALID_ROADMAP_FILTER: {
    id: 'admin.shell.errorNotice.code.invalidRoadmapFilter',
    defaultMessage: "The roadmap's filter is not valid",
  },
  NOT_DELETED: {
    id: 'admin.shell.errorNotice.code.notDeleted',
    defaultMessage: 'Comment is not deleted',
  },
  RESTORE_EXPIRED: {
    id: 'admin.shell.errorNotice.code.restoreExpired',
    defaultMessage: 'Posts can only be restored within 30 days of deletion',
  },
  STATUS_CHANGE_FORBIDDEN: {
    id: 'admin.shell.errorNotice.code.statusChangeForbidden',
    defaultMessage: "You do not have permission to change this post's status",
  },
  CANNOT_PIN: {
    id: 'admin.shell.errorNotice.code.cannotPin',
    defaultMessage: 'This comment cannot be pinned',
  },
  DUPLICATE_NAME: {
    id: 'admin.shell.errorNotice.code.duplicateName',
    defaultMessage: 'That name is already in use',
  },
  DUPLICATE_SLUG: {
    id: 'admin.shell.errorNotice.code.duplicateSlug',
    defaultMessage: 'That name or URL is already in use',
  },
  CONNECTOR_URL_INVALID: {
    id: 'admin.shell.errorNotice.code.connectorUrlInvalid',
    defaultMessage: 'Enter an HTTPS MCP server URL',
  },
  CONNECTOR_BEARER_REQUIRED: {
    id: 'admin.shell.errorNotice.code.connectorBearerRequired',
    defaultMessage: 'Enter a bearer token for this server.',
  },
  CONNECTOR_DUPLICATE_SLUG: {
    id: 'admin.shell.errorNotice.code.connectorDuplicateSlug',
    defaultMessage: 'Another connector already uses a similar name. Choose a distinct name.',
  },
  CONNECTOR_OAUTH_READY: {
    id: 'admin.shell.errorNotice.code.connectorOauthReady',
    defaultMessage: 'This connector is already authorized.',
  },
  CONNECTOR_URL_REJECTED: {
    id: 'admin.shell.errorNotice.code.connectorUrlRejected',
    defaultMessage: 'That address cannot be reached from this workspace.',
  },
  CONNECTOR_URL_UNRESOLVED: {
    id: 'admin.shell.errorNotice.code.connectorUrlUnresolved',
    defaultMessage: 'The MCP server URL could not be resolved.',
  },
  CONNECTOR_DISCOVER_FAILED: {
    id: 'admin.shell.errorNotice.code.connectorDiscoverFailed',
    defaultMessage: 'Could not connect to that MCP server.',
  },
  SKILL_DUPLICATE_NAME: {
    id: 'admin.shell.errorNotice.code.skillDuplicateName',
    defaultMessage: 'Another skill already uses this name. Choose a distinct name.',
  },
  INVITE_NOT_PENDING: {
    id: 'admin.shell.errorNotice.code.inviteNotPending',
    defaultMessage: 'This invitation is no longer pending. Refresh and try again.',
  },
  INVITE_EXPIRED: {
    id: 'admin.shell.errorNotice.code.inviteExpired',
    defaultMessage: 'This invitation has expired.',
  },
  COMPANY_DOMAIN_EXISTS: {
    id: 'admin.shell.errorNotice.code.companyDomainExists',
    defaultMessage: 'A company with that domain already exists',
  },
  COMPANY_EXTERNAL_ID_EXISTS: {
    id: 'admin.shell.errorNotice.code.companyExternalIdExists',
    defaultMessage: 'That external ID is already in use',
  },
  CANNOT_BLOCK_TEAM: {
    id: 'admin.shell.errorNotice.code.cannotBlockTeam',
    defaultMessage: 'Team members cannot be blocked.',
  },
  CANNOT_BLOCK_SERVICE: {
    id: 'admin.shell.errorNotice.code.cannotBlockService',
    defaultMessage: 'Service principals cannot be blocked.',
  },
  EMAIL_IN_USE: {
    id: 'admin.shell.errorNotice.code.emailInUse',
    defaultMessage: 'Email already in use',
  },
  MANAGED_SETTING: {
    id: 'admin.shell.errorNotice.code.managedSetting',
    defaultMessage: 'This AI agent setting is managed by your deployment configuration.',
  },
  TIER_LIMIT_EXCEEDED: {
    id: 'admin.shell.errorNotice.code.tierLimitExceeded',
    defaultMessage: "Your plan doesn't allow this. Upgrade to continue.",
  },
  CUSTOM_ROLES_LOCKED: {
    id: 'admin.shell.errorNotice.code.customRolesLocked',
    defaultMessage: 'Custom roles are locked on your plan.',
  },
  INTEGRATIONS_PAUSED: {
    id: 'admin.shell.errorNotice.code.integrationsPaused',
    defaultMessage: "Integrations are paused on your plan, so you can't create issues right now.",
  },
  HC_LOCALE_LIMIT: {
    id: 'admin.shell.errorNotice.code.helpCenterLanguageLimit',
    defaultMessage:
      "You've reached your plan's help center languages limit ({max}). Upgrade to add more.",
  },
} as const

/** The refusal values a code's words may name; each is kept as `{name}` until filled. */
export const ERROR_CODE_VALUE_NAMES = ['max'] as const

export type ErrorNoticeWord = keyof typeof ERROR_NOTICE_MESSAGES
export type ErrorCode = keyof typeof ERROR_CODE_MESSAGES
export type ErrorNoticeWords = Record<ErrorNoticeWord, string> & {
  /** The refusals worded by code; without them the server's sentence shows. */
  codes?: Partial<Record<ErrorCode, string>>
}

export const ENGLISH_NOTICE_WORDS = Object.fromEntries(
  Object.entries(ERROR_NOTICE_MESSAGES).map(([word, message]) => [word, message.defaultMessage])
) as Record<ErrorNoticeWord, string> as ErrorNoticeWords

/** "Ref ABC123" in the given words. */
export function referenceLabel(
  reference: string,
  words: ErrorNoticeWords = ENGLISH_NOTICE_WORDS
): string {
  return words.reference.replace('{reference}', reference)
}

const RUNTIME_ERROR_NAMES = new Set(['TypeError', 'ReferenceError', 'RangeError', 'SyntaxError'])

// How browsers word a request that never got an answer.
const NO_ANSWER = /failed to fetch|networkerror|load failed|fetch failed|network request failed/i

// How browsers word a page asking for a file an update has since replaced.
const REPLACED_BY_UPDATE =
  /dynamically imported module|importing a module script failed|unable to preload css/i

function messageOf(error: unknown): string {
  if (typeof error === 'string') return error
  if (error !== null && typeof error === 'object' && 'message' in error) {
    return typeof error.message === 'string' ? error.message : ''
  }
  return ''
}

function codeOf(error: unknown): string {
  if (error !== null && typeof error === 'object' && 'code' in error) {
    return typeof error.code === 'string' ? error.code : ''
  }
  return ''
}

/**
 * True for a refusal the server explains by a code listed in
 * ERROR_CODE_MESSAGES: its sentence is written for the person who acted.
 */
export function hasWordedCode(error: unknown): boolean {
  return Object.hasOwn(ERROR_CODE_MESSAGES, codeOf(error))
}

function valuesOf(error: unknown): Record<string, unknown> {
  if (error !== null && typeof error === 'object' && 'values' in error) {
    const values = error.values
    if (values !== null && typeof values === 'object') return values as Record<string, unknown>
  }
  return {}
}

/**
 * Fills each `{name}` in a code's words from the refusal's values. Words that
 * name a value the refusal did not send are not used.
 */
function fillValues(words: string, error: unknown): string | null {
  const values = valuesOf(error)
  let missing = false
  const filled = words.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = values[name]
    if (typeof value === 'string' || typeof value === 'number') return String(value)
    missing = true
    return ''
  })
  return missing ? null : filled
}

function nameOf(error: unknown): string {
  return error instanceof Error ? error.name : ''
}

/**
 * A rejected form payload: the framework throws the validator's issue list as
 * JSON text in the message.
 */
function isIssueList(message: string): boolean {
  const text = message.trimStart()
  if (!text.startsWith('[')) return false
  try {
    const parsed: unknown = JSON.parse(text)
    return (
      Array.isArray(parsed) &&
      parsed.length > 0 &&
      parsed.every(
        (issue) =>
          !!issue &&
          typeof issue === 'object' &&
          typeof (issue as { message?: unknown }).message === 'string'
      )
    )
  } catch {
    return false
  }
}

export function describeError(
  error: unknown,
  fallback: string,
  audience: ErrorAudience,
  words: ErrorNoticeWords = ENGLISH_NOTICE_WORDS
): ErrorNotice {
  const reference = errorReferenceOf(error)
  const message = splitErrorReference(messageOf(error)).message.trim()
  const quiet: ErrorNotice = { title: fallback }

  if (reference || message === UNEXPECTED_ERROR_MESSAGE) {
    if (!audience.team) return quiet
    return {
      title: fallback,
      description: words.unexpected,
      ...(reference ? { reference } : {}),
    }
  }

  // The server, or the browser, saying this page was built before an update.
  if (REPLACED_BY_UPDATE.test(message) || message === STALE_BUILD_MESSAGE) {
    if (!audience.team) return quiet
    return {
      title: words.updatedTitle,
      description: words.updatedDescription,
      action: 'reload',
    }
  }

  if (NO_ANSWER.test(message)) {
    if (!audience.team) return quiet
    return {
      title: audience.online ? words.unreachable : words.offline,
      description: words.connectionDescription,
    }
  }

  if (message.startsWith('Authentication required')) {
    if (!audience.team) return quiet
    return {
      title: words.signedOutTitle,
      description: words.signedOutDescription,
      action: 'sign-in',
    }
  }

  if (message.startsWith('Access denied')) {
    return audience.team ? { title: words.denied } : quiet
  }

  if (isIssueList(message)) {
    if (!audience.team) return quiet
    return {
      title: fallback,
      description: words.invalidDetails,
    }
  }

  // A bug in the browser's own code: its message was not written for anyone.
  if (RUNTIME_ERROR_NAMES.has(nameOf(error))) return quiet

  const codeWords = words.codes?.[codeOf(error) as ErrorCode]
  const worded = codeWords ? fillValues(codeWords, error) : null
  if (worded) return { title: worded }
  return message ? { title: message } : quiet
}

/** The notice as one line, for an inline error under a form. */
export function noticeText(
  notice: ErrorNotice,
  words: ErrorNoticeWords = ENGLISH_NOTICE_WORDS
): string {
  if (!notice.description) return notice.title
  const title = /[.!?]$/.test(notice.title) ? notice.title : `${notice.title}.`
  const reference = notice.reference ? ` (${referenceLabel(notice.reference, words)})` : ''
  return `${title} ${notice.description}${reference}`
}
