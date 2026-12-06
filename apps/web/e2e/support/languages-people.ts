/**
 * Helpers for the people and email languages specs
 * (tests/support/languages-person|detected|emails|settings-api.spec.ts): a
 * person's stored languages, a portal page in a browser language, a sign-in
 * link asked for in a browser language, and the words an email should carry,
 * read from the product's own catalogue.
 *
 *   const customer = await mintCustomer({ email })
 *   await setPersonLanguage(customer.userUuid, { chosen: 'ar' })
 *   const mail = await waitForMailMatching({ to: email, body: reply })
 *   expect(mailText(mail)).toContain(emailWords('ar', 'email.conversation.view'))
 */
import { createHmac, randomInt } from 'node:crypto'
import {
  expect,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type PlaywrightWorkerArgs,
} from '@playwright/test'
import { pollFor, supportDb } from './db'
import { supportEnv } from './env'
import { catalogue, RTL_LOCALES } from './languages'
import { getMail, linksIn, mailTo, type MailpitMessage } from './mailpit'
import { mintSessionToken, type MintedCustomer } from './widget-portal'
import { fnOk, startEmailConversation, type SeededPerson } from './sla-csat'
import { CLIENT_IP_HEADER } from './webhooks'

export interface StoredLanguage {
  chosen: string | null
  detected: string | null
  detectedAt: Date | null
}

/** A person's chosen and detected language, as stored. */
export async function storedLanguage(userUuid: string): Promise<StoredLanguage> {
  const [row] = await supportDb()`SELECT preferred_language, detected_locale, detected_locale_at
    FROM "user" WHERE id = ${userUuid}`
  return {
    chosen: (row?.preferred_language as string | null) ?? null,
    detected: (row?.detected_locale as string | null) ?? null,
    detectedAt: (row?.detected_locale_at as Date | null) ?? null,
  }
}

/**
 * Store a person's chosen, detected and/or sign-in provider language
 * (`account`, the provider's `locale` claim); undefined leaves it.
 */
export async function setPersonLanguage(
  userUuid: string,
  opts: { chosen?: string | null; detected?: string | null; account?: string | null }
): Promise<void> {
  const sql = supportDb()
  if (opts.account !== undefined) {
    await sql`UPDATE "user" SET locale = ${opts.account} WHERE id = ${userUuid}`
  }
  if (opts.chosen !== undefined) {
    await sql`UPDATE "user" SET preferred_language = ${opts.chosen} WHERE id = ${userUuid}`
  }
  if (opts.detected !== undefined) {
    await sql`UPDATE "user" SET detected_locale = ${opts.detected},
      detected_locale_at = ${opts.detected ? new Date() : null} WHERE id = ${userUuid}`
  }
}

/** The user behind a principal. */
export async function userOfPrincipal(principalUuid: string): Promise<string> {
  const [row] = await supportDb()`SELECT user_id FROM principal WHERE id = ${principalUuid}`
  if (!row?.user_id) throw new Error(`principal ${principalUuid} has no user`)
  return row.user_id as string
}

/** An Accept-Language header asking for `tag` first. */
export function acceptLanguage(tag: string): string {
  return `${tag},${tag.split('-')[0]};q=0.9`
}

/** A browser context signed in as this customer, its browser set to `tag`. */
export async function personContext(
  browser: Browser,
  person: Pick<MintedCustomer, 'userUuid'>,
  tag: string,
  opts: { clientIp?: string } = {}
): Promise<BrowserContext> {
  const env = supportEnv()
  const token = await mintSessionToken(person.userUuid)
  const signature = createHmac('sha256', env.app.SECRET_KEY).update(token).digest('base64')
  const context = await browser.newContext({
    baseURL: env.baseUrl,
    locale: tag,
    extraHTTPHeaders: {
      'Accept-Language': acceptLanguage(tag),
      // Its own address for per-address limits (TRUSTED_CLIENT_IP_HEADER).
      ...(opts.clientIp ? { [CLIENT_IP_HEADER]: opts.clientIp } : {}),
    },
  })
  await context.addCookies([
    {
      name: 'better-auth.session_token',
      value: encodeURIComponent(`${token}.${signature}`),
      domain: new URL(env.baseUrl).hostname,
      path: '/',
      httpOnly: true,
      secure: false,
    },
  ])
  return context
}

/**
 * A catalogue message as an email words it: `{name}` placeholders filled in
 * and ICU's doubled apostrophes read as one.
 */
export function emailWords(
  locale: string,
  key: string,
  values: Record<string, string | number> = {}
): string {
  const text = catalogue(locale)[key]
  if (text === undefined) throw new Error(`No ${key} in ${locale}.json`)
  return text
    .replace(/\{(\w+)\}/g, (all, name: string) =>
      values[name] === undefined ? all : String(values[name])
    )
    .replace(/''/g, "'")
}

/** The workspace's name, as emails word it. */
export async function workspaceName(): Promise<string> {
  const [row] = await supportDb()<{ name: string }[]>`SELECT name FROM settings LIMIT 1`
  if (!row) throw new Error('no settings row')
  return row.name
}

/**
 * An email is written in `locale`: its `<html lang>` carries the product
 * tag (region upper-cased), and an Arabic email reads right to left.
 */
export function expectMailIn(mail: MailpitMessage, locale: string): void {
  const [language, region] = locale.split('-')
  const lang = region ? `${language}-${region.toUpperCase()}` : language!
  expect(mail.HTML, locale).toMatch(new RegExp(`<html[^>]*lang="${lang}"`))
  if (RTL_LOCALES.has(locale)) expect(mail.HTML, locale).toMatch(/<html[^>]*dir="rtl"/)
  else expect(mail.HTML, locale).not.toMatch(/<html[^>]*dir="rtl"/)
}

function clientIp(): string {
  return `10.${randomInt(1, 255)}.${randomInt(0, 256)}.${randomInt(1, 255)}`
}

/**
 * Ask for a portal sign-in link and code for `email` from a browser set to
 * `tag`, as the portal's sign-in form does.
 */
export async function requestSignIn(
  playwright: PlaywrightWorkerArgs['playwright'],
  email: string,
  tag: string
): Promise<void> {
  const env = supportEnv()
  const api = await playwright.request.newContext({
    baseURL: env.baseUrl,
    extraHTTPHeaders: {
      origin: env.baseUrl,
      'x-e2e-client-ip': clientIp(),
      'Accept-Language': acceptLanguage(tag),
    },
  })
  try {
    const res = await api.post('/api/auth/portal-signin', { data: { email } })
    if (res.status() !== 200) {
      throw new Error(`portal-signin answered ${res.status()}: ${await res.text()}`)
    }
  } finally {
    await api.dispose()
  }
}

/** Ask for a password reset for `email` from a browser set to `tag`. */
export async function requestPasswordReset(
  playwright: PlaywrightWorkerArgs['playwright'],
  email: string,
  tag: string
): Promise<void> {
  const env = supportEnv()
  const api = await playwright.request.newContext({
    baseURL: env.baseUrl,
    extraHTTPHeaders: {
      origin: env.baseUrl,
      'x-e2e-client-ip': clientIp(),
      'Accept-Language': acceptLanguage(tag),
    },
  })
  try {
    const res = await api.post('/api/auth/request-password-reset', {
      data: { email, redirectTo: '/auth/reset-password' },
    })
    if (res.status() !== 200) {
      throw new Error(`password reset answered ${res.status()}: ${await res.text()}`)
    }
  } finally {
    await api.dispose()
  }
}

/** Ids of every mail to `address` so far, to wait for a newer one. */
export async function mailIds(address: string): Promise<Set<string>> {
  return new Set((await mailTo(address)).map((m) => m.ID))
}

/**
 * The newest mail to `address` whose subject matches, in full; with `seen`,
 * only one that arrived after those.
 */
export async function newestMail(
  address: string,
  subject: RegExp,
  seen: Set<string> = new Set(),
  timeoutMs = 20_000
): Promise<MailpitMessage> {
  const summary = await pollFor(
    `mail to ${address} with a subject like ${subject}`,
    async () =>
      (await mailTo(address)).find((m) => !seen.has(m.ID) && subject.test(m.Subject)) ?? null,
    { timeoutMs, intervalMs: 250 }
  )
  return getMail(summary.ID)
}

/** The sign-in link in a sign-in mail. */
export function signInLinkOf(mail: MailpitMessage): string {
  const link = linksIn(mail).find((href) => href.includes('/verify-magic-link?token='))
  if (!link) throw new Error(`no sign-in link in mail ${mail.ID}`)
  return link
}

/** A regular expression that matches `text` literally. */
export function literal(text: string): RegExp {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
}

/** Mention a teammate in an internal note on a new email conversation. */
export async function mentionInNote(
  admin: APIRequestContext,
  request: APIRequestContext,
  marker: string,
  mate: Pick<SeededPerson, 'principalId' | 'name'>,
  note: string
): Promise<void> {
  const conversation = await startEmailConversation(request, marker)
  await fnOk(admin, 'addConversationNoteFn', {
    conversationId: conversation.id,
    content: note,
    contentJson: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: `${note} ` },
            { type: 'mention', attrs: { id: mate.principalId, label: mate.name } },
          ],
        },
      ],
    },
  })
}
