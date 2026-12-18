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
import type { ErrorCode } from '@/lib/shared/error-code-messages'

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

export type ErrorNoticeWord = keyof typeof ERROR_NOTICE_MESSAGES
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
  return words.reference.replace('{reference}', () => reference)
}

const RUNTIME_ERROR_NAMES = new Set(['TypeError', 'ReferenceError', 'RangeError', 'SyntaxError'])

// How browsers word a request that never got an answer.
const NO_ANSWER = /failed to fetch|networkerror|load failed|fetch failed|network request failed/i

// These are failed JavaScript imports. A fresh React.lazy handle can retry
// them in place. Preload and stale build errors can still require a new page.
export function isDynamicImportError(message: string): boolean {
  return /dynamically imported module|importing a module script failed/i.test(message)
}

// A new document can pick up the current asset URLs if this build has gone away.
export function isModuleLoadError(message: string): boolean {
  return (
    isDynamicImportError(message) ||
    /unable to preload css/i.test(message) ||
    message === STALE_BUILD_MESSAGE
  )
}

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
  if (isModuleLoadError(message)) {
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
