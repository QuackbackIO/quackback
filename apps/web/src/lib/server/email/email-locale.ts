/**
 * The language an email is written in, and its words in that language.
 *
 * Every email follows one order (`emailLocaleOf`): the language the person
 * chose, then the language detected at their latest sign-in or widget
 * identify, then the main language, then English. Nothing else decides it:
 * not the browser of the request an email answers, not the sign-in
 * provider's language, not the reader's country. The words come from the
 * app's own catalogues, so an email speaks the language the product does;
 * words people wrote are passed through as written.
 */
import { createIntl } from 'react-intl'
import type { PrincipalId, UserId } from '@quackback/ids'
import type { EmailLocale } from '@quackback/email'
import {
  DEFAULT_LOCALE,
  loadMessages,
  normalizeLocale,
  type SupportedLocale,
} from '@/lib/shared/i18n'
import { htmlLangDir } from '@/lib/shared/document-locale'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'email-locale' })

const locales = new Map<SupportedLocale, Promise<EmailLocale>>()

/** An email's words in one language, formatted from the app's catalogue. */
export function emailLocaleFor(locale: SupportedLocale): Promise<EmailLocale> {
  let cached = locales.get(locale)
  if (!cached) {
    cached = loadMessages(locale).then((messages) => {
      const intl = createIntl({ locale, messages, onError: () => {} })
      const { lang, dir } = htmlLangDir(locale)
      return {
        lang,
        dir,
        t: (message, values) => intl.formatMessage(message, values),
      } satisfies EmailLocale
    })
    // A failed load is not kept, so the next email tries again.
    cached.catch(() => locales.delete(locale))
    locales.set(locale, cached)
  }
  return cached
}

/** Who the email is for: a principal, a user, or an address that may have an account. */
export interface EmailReader {
  principalId?: PrincipalId | string | null
  userId?: UserId | string | null
  email?: string | null
}

interface LocaleOptions {
  /** Leave out the detected language (alerts about a sign-in). */
  skipDetected?: boolean
}

interface ReaderFacts {
  chosen: string | null
  detected: string | null
}

/**
 * The language of an email: the first of the person's chosen language, their
 * detected language and the main language that the product has, else English.
 */
export function emailLocaleOf(input: {
  chosen?: string | null
  detected?: string | null
  mainLanguage?: string | null
}): SupportedLocale {
  for (const candidate of [input.chosen, input.detected, input.mainLanguage]) {
    const locale = candidate ? normalizeLocale(candidate) : null
    if (locale) return locale
  }
  return DEFAULT_LOCALE
}

async function readerFacts(reader: EmailReader): Promise<ReaderFacts | null> {
  const { db, eq, principal, user, sql } = await import('@/lib/server/db')
  const columns = {
    chosen: user.preferredLanguage,
    detected: user.detectedLocale,
  }
  const where = reader.principalId
    ? eq(principal.id, reader.principalId as PrincipalId)
    : reader.userId
      ? eq(user.id, reader.userId as UserId)
      : reader.email
        ? sql`lower(${user.email}) = ${reader.email.trim().toLowerCase()}`
        : null
  if (!where) return null
  const [row] = await db
    .select(columns)
    .from(user)
    .leftJoin(principal, eq(principal.userId, user.id))
    .where(where)
    .limit(1)
  return row ?? null
}

/**
 * The language for an email to `reader` ({@link emailLocaleOf}). An address
 * with no account gets the main language. Never throws: a person who cannot
 * be read gets the main language, and settings that cannot be read leave the
 * person's own steps, then English.
 */
export async function recipientLocale(
  reader: EmailReader,
  opts: LocaleOptions = {}
): Promise<SupportedLocale> {
  try {
    const { getLanguageConfig } = await import('@/lib/server/domains/settings/settings.service')
    const [language, facts] = await Promise.all([
      getLanguageConfig().catch((error: unknown) => {
        log.warn({ err: error }, 'language settings unreadable for an email')
        return null
      }),
      readerFacts(reader).catch((error: unknown) => {
        log.warn({ err: error }, "email reader's language unreadable")
        return null
      }),
    ])
    return emailLocaleOf({
      chosen: facts?.chosen,
      // A sign-in alert skips it: the sign-in it reports may have just
      // written someone else's browser language there.
      detected: opts.skipDetected ? null : facts?.detected,
      mainLanguage: language?.mainLanguage,
    })
  } catch (error) {
    log.warn({ err: error }, 'email language unreadable; using English')
    return DEFAULT_LOCALE
  }
}

/** {@link recipientLocale}, as the words an email is written with. */
export async function recipientEmailLocale(
  reader: EmailReader,
  opts: LocaleOptions = {}
): Promise<EmailLocale> {
  return emailLocaleFor(await recipientLocale(reader, opts))
}

/**
 * {@link recipientLocale} for many people at once, by principal id, in one
 * query: for counting a broadcast's readers by language before it is sent.
 * People who cannot be read get the main language, as one email would.
 */
export async function recipientLocalesBatch(
  principalIds: readonly string[]
): Promise<Map<string, SupportedLocale>> {
  const { getLanguageConfig } = await import('@/lib/server/domains/settings/settings.service')
  const language = await getLanguageConfig().catch((error: unknown) => {
    log.warn({ err: error }, 'language settings unreadable for email languages')
    return null
  })
  const result = new Map<string, SupportedLocale>()
  if (principalIds.length === 0) return result
  const { db, eq, inArray, principal, user } = await import('@/lib/server/db')
  const rows = await db
    .select({
      principalId: principal.id,
      chosen: user.preferredLanguage,
      detected: user.detectedLocale,
    })
    .from(principal)
    .innerJoin(user, eq(principal.userId, user.id))
    .where(inArray(principal.id, principalIds as PrincipalId[]))
  const facts = new Map(rows.map((row) => [String(row.principalId), row]))
  for (const id of principalIds) {
    const row = facts.get(id)
    result.set(
      id,
      emailLocaleOf({
        chosen: row?.chosen,
        detected: row?.detected,
        mainLanguage: language?.mainLanguage,
      })
    )
  }
  return result
}
