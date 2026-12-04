import { useEffect } from 'react'
import { useIntl } from 'react-intl'
import {
  ENGLISH_NOTICE_WORDS,
  ERROR_CODE_MESSAGES,
  ERROR_CODE_VALUE_NAMES,
  ERROR_NOTICE_MESSAGES,
  type ErrorCode,
  type ErrorNoticeWord,
  type ErrorNoticeWords,
} from '@/lib/shared/describe-error'
import { DEFAULT_LOCALE } from '@/lib/shared/i18n'

function isEnglish(locale: string): boolean {
  return locale.split('-')[0]!.toLowerCase() === DEFAULT_LOCALE
}

/**
 * The error notices' words in the page's language. Notices are raised from
 * mutation callbacks and other code with no React context around it, so they
 * read the words `ErrorNoticeLanguage` sets here; English until it does.
 */
let words: ErrorNoticeWords = ENGLISH_NOTICE_WORDS

export function errorNoticeWords(): ErrorNoticeWords {
  return words
}

/** Words the notices in a language; returns the call that puts the English back. */
export function setErrorNoticeWords(next: ErrorNoticeWords): () => void {
  words = next
  return () => {
    if (words === next) words = ENGLISH_NOTICE_WORDS
  }
}

/**
 * Words the error notices (`toastError`, `errorText`) in the surrounding
 * IntlProvider's language while mounted. Those notices are raised from
 * mutation callbacks and other code with no React context around it, so they
 * read the words this sets rather than calling `useIntl` themselves. It lives
 * beside the words, in a module the admin and onboarding layouts both load
 * already, so mounting it in both adds no chunk of its own.
 */
export function ErrorNoticeLanguage() {
  const intl = useIntl()
  useEffect(() => {
    const words = {} as ErrorNoticeWords
    for (const [word, message] of Object.entries(ERROR_NOTICE_MESSAGES)) {
      // Placeholders stay in place; `referenceLabel` and the autosave toast fill them in.
      words[word as ErrorNoticeWord] = intl.formatMessage(message, {
        reference: '{reference}',
        reason: '{reason}',
      })
    }
    // In English the server's sentence shows as written: a code can carry
    // more than one sentence ("Ticket 42 not found", "That email is taken"),
    // and the catalogue holds only one of them.
    const codes: Partial<Record<ErrorCode, string>> = {}
    if (!isEnglish(intl.locale)) {
      // A value the refusal names stays as its placeholder; describeError fills it.
      const placeholders = Object.fromEntries(
        ERROR_CODE_VALUE_NAMES.map((name) => [name, `{${name}}`])
      )
      for (const [code, message] of Object.entries(ERROR_CODE_MESSAGES)) {
        codes[code as ErrorCode] = intl.formatMessage(message, placeholders)
      }
    }
    return setErrorNoticeWords({ ...words, codes })
  }, [intl])
  return null
}
