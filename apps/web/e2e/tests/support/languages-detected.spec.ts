/**
 * The detected language end to end (area LANG-DET): a sign-in records the
 * browser's language, never the location, only for a language the product
 * has; the sign-in link and the password reset follow the person's chosen
 * language, then their detected one, then the main language, never the
 * browser of the request that asked for them; the alert about a new sign-in
 * leaves the detected language out; a widget identify records the host
 * page's locale and never a teammate's; and the REST identify records a
 * caller's language as detected only.
 *
 * Languages plan, phase 2 (P2.1, P2.2 and section 4's email order). Existing
 * coverage beside it: person-language.spec.ts (CUS-LANG-P3) and
 * tests/platform/rest-people.spec.ts (identify language).
 */
import type { Browser } from '@playwright/test'
import { toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { mailText } from '../../support/email-journeys'
import { apiFor, clientIp, createKey, expectJson, mcpCall } from '../../support/api-client'
import { mintCustomer, openWidget, signSsoToken, widgetSecret } from '../../support/widget-portal'
import { expectDocIn, snap } from '../../support/languages'
import { enableMagicLinkMethod } from '../../utils/db-helpers'
import {
  acceptLanguage,
  emailWords,
  literal,
  mailIds,
  newestMail,
  personContext,
  requestPasswordReset,
  requestSignIn,
  setPersonLanguage,
  signInLinkOf,
  storedLanguage,
} from '../../support/languages-people'

test.describe.configure({ timeout: 90_000 })

const WORKSPACE = 'Acme Corp'

/** The sign-in mail's subject in `locale`, with any six-digit code. */
function signInSubject(locale: string): RegExp {
  const [before, after] = emailWords(locale, 'email.magicLink.subjectNamed', {
    workspace: WORKSPACE,
  }).split('{code}')
  return new RegExp(`^${literal(before!).source}\\d{6}${literal(after!).source}$`)
}

/** Open a sign-in link from a browser set to `tag`, sending a country header too. */
async function openSignInLink(browser: Browser, link: string, tag: string, country = 'DE') {
  const context = await browser.newContext({
    locale: tag,
    // Its own client address: sign-in links are limited per address.
    extraHTTPHeaders: {
      'Accept-Language': acceptLanguage(tag),
      'cf-ipcountry': country,
      'x-e2e-client-ip': clientIp(),
    },
  })
  const page = await context.newPage()
  await page.goto(link)
  await page.waitForURL((url) => !url.pathname.startsWith('/verify-magic-link'), {
    timeout: 20_000,
  })
  // Leaving the link page is not enough: a refused link leaves it too.
  const session = await page.request.get('/api/auth/get-session')
  const body = (await session.json()) as { user?: { email?: string } } | null
  expect(body?.user?.email, `a session from ${link}`).toBeTruthy()
  return { context, page }
}

test.describe('the language a sign-in records', () => {
  test.beforeAll(() => {
    // Sign-in by emailed link and code; it stays on (a fresh seed has it off).
    enableMagicLinkMethod()
  })

  test(
    'LANG-DET-1 a Spanish request gets the sign-in link in the main language; a Ukrainian browser signing in from a German address is recorded as Ukrainian, and the next link reads Ukrainian',
    { tag: '@core' },
    async ({ browser, playwright, customerEmail }) => {
      const customer = await mintCustomer({ email: customerEmail })
      await requestSignIn(playwright, customerEmail, 'es-ES')
      // No choice and nothing detected yet: the main language, English, and
      // not the Spanish browser that asked.
      const mail = await newestMail(customerEmail, signInSubject('en'))
      const text = mailText(mail)
      expect(text).toContain(
        emailWords('en', 'email.magicLink.headingNamed', { workspace: WORKSPACE })
      )
      expect(text).not.toContain(emailWords('es', 'email.magicLink.expiry'))
      expect(mail.HTML).toMatch(/<html[^>]*lang="en"/)

      const before = await storedLanguage(customer.userUuid)
      expect(before.detected).toBeNull()
      const { context } = await openSignInLink(browser, signInLinkOf(mail), 'uk-UA', 'DE')
      try {
        await expect.poll(async () => (await storedLanguage(customer.userUuid)).detected).toBe('uk')
        const after = await storedLanguage(customer.userUuid)
        // The detected language is not a choice.
        expect(after.chosen).toBeNull()
        expect(after.detectedAt).not.toBeNull()
      } finally {
        await context.close()
      }
      // The next link, asked for from the Spanish browser again, reads in the
      // detected Ukrainian.
      const seen = await mailIds(customerEmail)
      await requestSignIn(playwright, customerEmail, 'es-ES')
      const ukrainian = await newestMail(customerEmail, signInSubject('uk'), seen)
      expect(mailText(ukrainian)).toContain(emailWords('uk', 'email.magicLink.expiry'))
      expect(ukrainian.HTML).toMatch(/<html[^>]*lang="uk"/)
    }
  )

  test(
    'LANG-DET-2 a browser language the product lacks leaves the stored one; Brazilian Portuguese is stored with its region; a repeat does not write',
    { tag: '@nightly' },
    async ({ browser, playwright, customerEmail }) => {
      const customer = await mintCustomer({ email: customerEmail })
      await setPersonLanguage(customer.userUuid, { detected: 'uk' })
      const signIn = async (tag: string) => {
        await supportDb()`DELETE FROM verification WHERE identifier LIKE ${`%${customerEmail}%`}`
        await requestSignIn(playwright, customerEmail, tag)
        const mail = await newestMail(customerEmail, /\d{6}/)
        const { context } = await openSignInLink(browser, signInLinkOf(mail), tag, 'BR')
        await context.close()
      }
      await signIn('ja-JP')
      expect((await storedLanguage(customer.userUuid)).detected).toBe('uk')

      await signIn('pt-BR')
      await expect
        .poll(async () => (await storedLanguage(customer.userUuid)).detected)
        .toBe('pt-br')
      const first = (await storedLanguage(customer.userUuid)).detectedAt
      await signIn('pt-BR')
      // Written only when it changes.
      expect((await storedLanguage(customer.userUuid)).detectedAt).toEqual(first)
    }
  )

  test(
    "LANG-DET-3 the sign-in link follows the person's own choice, then the detected language, never the browser; the alert about a new device leaves the detected language out",
    { tag: '@core' },
    async ({ browser, playwright, customerEmail }) => {
      const customer = await mintCustomer({ email: customerEmail })
      const signIn = async (tag: string, linkLocale: string) => {
        const seen = await mailIds(customerEmail)
        await requestSignIn(playwright, customerEmail, tag)
        const mail = await newestMail(customerEmail, signInSubject(linkLocale), seen)
        const after = await mailIds(customerEmail)
        const { context } = await openSignInLink(browser, signInLinkOf(mail), tag)
        await context.close()
        return after
      }
      // Chosen Polish beats the request's French browser. The first device
      // brings no alert.
      await setPersonLanguage(customer.userUuid, { chosen: 'pl' })
      await signIn('fr-FR', 'pl')
      // A second device: the alert reads in the chosen language.
      const seen = await signIn('fr-FR', 'pl')
      const polish = await newestMail(
        customerEmail,
        literal(emailWords('pl', 'email.security.signInSubject')),
        seen
      )
      expect(mailText(polish)).toContain(emailWords('pl', 'email.security.signInHeading'))

      // No choice, detected French: the link reads French whatever the Thai
      // request asks, and the alert skips the detected language (the sign-in
      // just recorded Thai) for the main one, English.
      await setPersonLanguage(customer.userUuid, { chosen: null, detected: 'fr' })
      const before = await signIn('th-TH', 'fr')
      const english = await newestMail(
        customerEmail,
        literal(emailWords('en', 'email.security.signInSubject')),
        before
      )
      expect(mailText(english)).toContain(emailWords('en', 'email.security.signInHeading'))
      expect(english.HTML).toMatch(/<html[^>]*lang="en"/)
    }
  )
  test(
    'LANG-DET-6 a password reset asked for from a Dutch browser reads the main language; a chosen Russian reads Russian',
    { tag: '@nightly' },
    async ({ playwright, customerEmail }) => {
      const customer = await mintCustomer({ email: customerEmail })
      const subject = (locale: string) =>
        literal(emailWords(locale, 'email.passwordReset.subjectNamed', { workspace: WORKSPACE }))
      const ask = async (tag: string) => {
        const seen = await mailIds(customerEmail)
        await requestPasswordReset(playwright, customerEmail, tag)
        return seen
      }
      const english = await newestMail(customerEmail, subject('en'), await ask('nl-NL'))
      expect(mailText(english)).toContain(emailWords('en', 'email.passwordReset.cta'))
      expect(english.HTML).toMatch(/<html[^>]*lang="en"/)

      await setPersonLanguage(customer.userUuid, { chosen: 'ru' })
      const russian = await newestMail(customerEmail, subject('ru'), await ask('nl-NL'))
      expect(mailText(russian)).toContain(emailWords('ru', 'email.passwordReset.cta'))
    }
  )
})

test.describe('the language an identify records', () => {
  test(
    "LANG-DET-4 the widget records a Traditional Chinese host locale, and never writes a teammate's row",
    { tag: '@nightly' },
    async ({ browser, request, customerEmail, newTeammate }) => {
      const customer = await mintCustomer({ email: customerEmail })
      const secret = await widgetSecret(request)
      const context = await browser.newContext({
        extraHTTPHeaders: { 'Accept-Language': 'th-TH,th;q=0.9' },
      })
      try {
        const page = await context.newPage()
        const ssoToken = signSsoToken({ id: customer.email, email: customer.email }, secret)
        const widget = await openWidget(page, { ssoToken, locale: 'zh-TW' })
        await expect(widget.locator('html')).toHaveAttribute('lang', 'zh-TW', { timeout: 20_000 })
        await expect
          .poll(async () => (await storedLanguage(customer.userUuid)).detected)
          .toBe('zh-tw')
        await snap(page, 'det-widget-zh-tw-host-locale')
      } finally {
        await context.close()
      }

      const mate = await newTeammate({ roleKey: 'admin' })
      const mateUser = toUuid(mate.userId as `user_${string}`)
      const hosted = await browser.newContext()
      try {
        const page = await hosted.newPage()
        const identified = page.waitForResponse(
          (res) => res.url().includes('/api/widget/identify') && res.request().method() === 'POST',
          { timeout: 30_000 }
        )
        const ssoToken = signSsoToken({ id: mate.email, email: mate.email }, secret)
        const widget = await openWidget(page, { ssoToken, locale: 'ar' })
        await expect(widget.locator('html')).toHaveAttribute('lang', 'ar', { timeout: 20_000 })
        await expect(widget.locator('html')).toHaveAttribute('dir', 'rtl')
        expect((await identified).status()).toBe(200)
        expect((await storedLanguage(mateUser)).detected).toBeNull()
      } finally {
        await hosted.close()
      }
    }
  )

  test(
    'LANG-DET-5 the REST identify records region tags as the product language, keeps an unknown tag out, and never sets a choice',
    { tag: '@core' },
    async ({ playwright, baseURL, people, marker }) => {
      const { key } = createKey({
        creatorEmail: people.people.admin.email,
        kind: 'workspace',
      })
      const api = await apiFor(playwright, baseURL, key)
      const email = `${marker}-identify@customers.example`
      const identify = async (body: Record<string, unknown>, status = 200) =>
        (
          await expectJson(
            await api.post('/api/v1/users/identify', { data: { email, ...body } }),
            status
          )
        ).data
      try {
        const made = await identify({ name: 'Demo User', language: 'th-TH' }, 201)
        expect(made.language).toEqual({
          language: 'th',
          source: 'detected',
          chosen: null,
          detected: 'th',
        })
        const userUuid = (
          await supportDb()`SELECT id FROM "user" WHERE lower(email) = ${email.toLowerCase()}`
        )[0].id as string
        const first = (await storedLanguage(userUuid)).detectedAt

        // The same language again does not write.
        await identify({ language: 'th' })
        expect((await storedLanguage(userUuid)).detectedAt).toEqual(first)

        // An unknown tag is ignored; a chosen-language field is dropped.
        const unknown = await identify({ language: 'xx-YY', preferredLanguage: 'de' })
        expect(unknown.language).toEqual({
          language: 'th',
          source: 'detected',
          chosen: null,
          detected: 'th',
        })

        // The person's own choice stays when a caller sends another language.
        await setPersonLanguage(userUuid, { chosen: 'uk' })
        const kept = await identify({ language: 'zh-Hant-TW' })
        expect(kept.language).toEqual({
          language: 'uk',
          source: 'chosen',
          chosen: 'uk',
          detected: 'zh-tw',
        })

        const read = (await expectJson(await api.get(`/api/v1/users/${made.principalId}`), 200))
          .data
        expect(read.language).toEqual({
          language: 'uk',
          source: 'chosen',
          chosen: 'uk',
          detected: 'zh-tw',
        })
      } finally {
        await api.dispose()
      }
    }
  )
})

test.describe('the language an API key or MCP sets', () => {
  test(
    "LANG-DET-7 REST sets a customer's language as chosen and the portal and the reset email read it; MCP clears it back to the detected language",
    { tag: '@core' },
    async ({ browser, playwright, baseURL, people, customerEmail }) => {
      const customer = await mintCustomer({ email: customerEmail })
      await setPersonLanguage(customer.userUuid, { chosen: null, detected: 'fr' })
      const { key } = createKey({ creatorEmail: people.people.admin.email })
      const api = await apiFor(playwright, baseURL, key)
      const subject = (locale: string) =>
        literal(emailWords(locale, 'email.passwordReset.subjectNamed', { workspace: WORKSPACE }))
      const resetIn = async (locale: string) => {
        const seen = await mailIds(customerEmail)
        await requestPasswordReset(playwright, customerEmail, 'nl-NL')
        const mail = await newestMail(customerEmail, subject(locale), seen)
        expect(mailText(mail), locale).toContain(emailWords(locale, 'email.passwordReset.cta'))
        expect(mail.HTML, locale).toMatch(new RegExp(`<html[^>]*lang="${locale}"`))
      }
      // A signed-in browser records its language as the detected one, so the
      // portal is opened from the French browser that detected French.
      const portal = await personContext(browser, customer, 'fr-FR')
      const page = await portal.newPage()
      const portalIn = async (locale: string) => {
        await page.goto('/')
        await expectDocIn(page, locale)
      }
      try {
        await portalIn('fr')
        const set = (
          await expectJson(
            await api.patch(`/api/v1/users/${customer.principalId}`, {
              data: { language: 'de' },
            }),
            200
          )
        ).data
        expect(set.language).toEqual({
          language: 'de',
          source: 'chosen',
          chosen: 'de',
          detected: 'fr',
        })
        expect((await storedLanguage(customer.userUuid)).chosen).toBe('de')
        // German over the detected French, and never the Dutch browser asking.
        await resetIn('de')
        await portalIn('de')

        // A tag the product does not have is refused, and changes nothing.
        await expectJson(
          await api.patch(`/api/v1/users/${customer.principalId}`, { data: { language: 'eo' } }),
          400
        )
        expect((await storedLanguage(customer.userUuid)).chosen).toBe('de')

        const cleared = await mcpCall(api, 'set_person_language', {
          principalId: customer.principalId,
          language: null,
        })
        expect(cleared.json).toEqual({
          principalId: customer.principalId,
          language: { language: 'fr', source: 'detected', chosen: null, detected: 'fr' },
        })
        await resetIn('fr')
        await portalIn('fr')
      } finally {
        await portal.close()
        await api.dispose()
      }
    }
  )
})
