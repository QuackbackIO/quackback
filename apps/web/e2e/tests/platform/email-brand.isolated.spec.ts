/**
 * Emails use the workspace brand: the button, links and header follow the
 * portal theme's main colour, worked out as hex that reads on the white email
 * card. A workspace with no brand keeps the default gold and amber look. The
 * theme is workspace-wide, so these run only in the isolated job
 * (E2E_SUPPORT_ISOLATED=1, one worker, own database) and put it back.
 * A failed brand read is covered by unit tests (email-branding.test.ts).
 *
 * Every email takes its square logo from the same place: the new sign-in alert
 * shows the very image (same URL) the other emails do.
 *
 * A logo too pale to read on the white card (a white wordmark made for a
 * coloured portal header) is passed over: the header shows the workspace name.
 *
 * Journeys: EML-BRAND-1, EML-BRAND-2, EML-BRAND-3, EML-BRAND-4, EML-BRAND-5,
 * EML-BRAND-7, EML-BRAND-10, EML-BRAND-11.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { APIRequestContext } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { personApi } from '../../support/server-fns'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { WORKSPACE, anonApi, resetLink, signIn, signUp } from '../../product/auth'
import { pollFor } from '../../support/db'
import { getMail, mailTo } from '../../support/mailpit'
import {
  DEFAULT_LOOK,
  imageSources,
  buttonStyle,
  contrast,
  cssValue,
  inviteMail,
  fallbackLinkStyle,
  storedLogoTone,
  uploadWordmark,
  withBrand,
} from '../../product/email-brand'
import type { ThemeConfig } from '../../../src/lib/shared/theme/types'

test.describe.configure({ timeout: 60_000 })

let admin: APIRequestContext

test.beforeEach(async ({ playwright }) => {
  test.skip(!ISOLATED, ISOLATED_SKIP)
  admin = await personApi(playwright, 'admin')
})
test.afterEach(async () => {
  if (ISOLATED) await admin.dispose()
})

const BLUE: ThemeConfig = { themeMode: 'light', light: { primary: '#2563eb' } }

/**
 * What the email draws for each theme, as fixed values so a change to the
 * colour rules shows up here: blue-600 already reads with near-white words and
 * on white, so it is kept; pale yellow takes near-black words and a darkened
 * link; the oklch green arrives as its hex.
 */
const BLUE_EMAIL = { fill: '#2563eb', ink: '#fafafa', link: '#2563eb' }
const PALE_YELLOW_EMAIL = { fill: '#fde68a', ink: '#0a0a0a', link: '#8a7404' }
const OKLCH_GREEN_EMAIL = { fill: '#008a0b', ink: '#ffffff' }

test(
  'EML-BRAND-1 a branded workspace sends its button and links in the brand colours',
  { tag: ['@core', '@isolated'] },
  async ({ marker }) => {
    const email = `${marker}@customers.example`
    const mail = await withBrand({ theme: BLUE }, () => inviteMail(admin, email))

    const button = buttonStyle(mail.HTML)
    expect(cssValue(button, 'background-color')).toBe(BLUE_EMAIL.fill)
    expect(cssValue(button, 'color')).toBe(BLUE_EMAIL.ink)
    // The portal's buttons are pills unless the theme chooses corners.
    expect(cssValue(button, 'border-radius')).toBe('9999px')
    const invite = fallbackLinkStyle(mail.HTML)
    expect(cssValue(invite, 'color')).toBe(BLUE_EMAIL.link)
    expect(mail.HTML.toLowerCase()).not.toContain(DEFAULT_LOOK.fill)
    expect(mail.HTML.toLowerCase()).not.toContain(DEFAULT_LOOK.link)
  }
)

test(
  'EML-BRAND-2 a workspace with no brand keeps the default gold and amber look',
  { tag: ['@core', '@isolated'] },
  async ({ marker }) => {
    const email = `${marker}@customers.example`
    const mail = await withBrand({ theme: { themeMode: 'user' } }, () => inviteMail(admin, email))

    const button = buttonStyle(mail.HTML)
    expect(cssValue(button, 'background-color')).toBe(DEFAULT_LOOK.fill)
    expect(cssValue(button, 'color')).toBe(DEFAULT_LOOK.ink)
    expect(cssValue(button, 'border-radius')).toBe('8px')
    const invite = fallbackLinkStyle(mail.HTML)
    expect(cssValue(invite, 'color')).toBe(DEFAULT_LOOK.link)
    // No logo: the workspace name, as in a branded workspace, not the default logo.
    expect(mail.HTML).not.toContain(DEFAULT_LOOK.logo)
    expect(mail.HTML).toMatch(new RegExp(`<p[^>]*font-weight:700[^>]*>${WORKSPACE}</p>`))
  }
)

test(
  'EML-BRAND-3 a branded workspace with no logo shows its name instead of the default logo',
  { tag: ['@nightly', '@isolated'] },
  async ({ marker }) => {
    const email = `${marker}@customers.example`
    const mail = await withBrand({ theme: BLUE, logoKey: null }, () => inviteMail(admin, email))

    expect(mail.HTML).not.toContain(DEFAULT_LOOK.logo)
    const name = mail.HTML.match(/<p[^>]*style="([^"]*)"[^>]*>([^<]*)<\/p>/g)?.find((p) =>
      p.includes(`>${WORKSPACE}</p>`)
    )
    expect(name, 'the workspace name in the header').toBeDefined()
    expect(name).toContain('font-weight:700')
    expect(name).toContain('text-align:center')
    // It labels nothing: the header is text, not an image.
    expect(mail.HTML).not.toMatch(/<img[^>]*alt="Quackback"/)
  }
)

test(
  'EML-BRAND-4 a dark-only portal sends the colour its visitors see, readable on white',
  { tag: ['@nightly', '@isolated'] },
  async ({ marker }) => {
    // A dark portal's main colour is often pale: the email still has to read.
    const theme: ThemeConfig = {
      themeMode: 'dark',
      light: { primary: '#2563eb' },
      dark: { primary: '#fde68a' },
    }
    const email = `${marker}@customers.example`
    const mail = await withBrand({ theme }, () => inviteMail(admin, email))

    const button = buttonStyle(mail.HTML)
    const fill = cssValue(button, 'background-color')!
    const ink = cssValue(button, 'color')!
    expect(fill).toBe(PALE_YELLOW_EMAIL.fill)
    expect(ink).toBe(PALE_YELLOW_EMAIL.ink)
    expect(contrast(fill, ink)).toBeGreaterThanOrEqual(4.5)
    const invite = fallbackLinkStyle(mail.HTML)
    const link = cssValue(invite, 'color')!
    expect(link).toBe(PALE_YELLOW_EMAIL.link)
    expect(contrast(link, '#ffffff')).toBeGreaterThanOrEqual(4.5)
  }
)

test(
  'EML-BRAND-5 a theme stored in oklch with corners reaches the email as hex and corners',
  { tag: ['@nightly', '@isolated'] },
  async ({ marker }) => {
    const theme: ThemeConfig = {
      themeMode: 'light',
      buttonShape: 'corners',
      light: { primary: 'oklch(0.55 0.2 145)', radius: '0.25rem' },
    }
    const email = `${marker}@customers.example`
    const mail = await withBrand({ theme }, () => inviteMail(admin, email))

    expect(mail.HTML).not.toContain('oklch(')
    const button = buttonStyle(mail.HTML)
    expect(cssValue(button, 'background-color')).toBe(OKLCH_GREEN_EMAIL.fill)
    expect(cssValue(button, 'color')).toBe(OKLCH_GREEN_EMAIL.ink)
    expect(contrast(OKLCH_GREEN_EMAIL.fill, OKLCH_GREEN_EMAIL.ink)).toBeGreaterThanOrEqual(4.5)
    expect(cssValue(button, 'border-radius')).toBe('4px')
  }
)

test(
  'EML-BRAND-7 the new sign-in alert shows the same logo as the other emails',
  { tag: ['@nightly', '@isolated'] },
  async ({ playwright, marker }) => {
    const email = `${marker}@customers.example`
    const logoKey = `logos/${marker}.png`
    const firstBrowser = await anonApi(playwright)
    const secondBrowser = await anonApi(playwright)
    try {
      const [signInAlert, reset, invite] = await withBrand({ theme: BLUE, logoKey }, async () => {
        // The first browser makes the account (its device is recorded silently);
        // the second one signing in is the new sign-in.
        expect((await signUp(firstBrowser, email)).status()).toBe(200)
        expect((await signIn(secondBrowser, email)).status()).toBe(200)
        const alert = await pollFor(
          'the new sign-in alert',
          async () =>
            (await mailTo(email)).find((m) => m.Subject === 'New sign-in to your account') ?? null
        )
        await resetLink(firstBrowser, email)
        const resetMail = (await mailTo(email)).find((m) => m.Subject.startsWith('Reset your'))!
        const invited = await inviteMail(admin, `invite-${email}`)
        return [await getMail(alert.ID), await getMail(resetMail.ID), invited]
      })

      const logo = imageSources(invite.HTML)
      expect(logo).toHaveLength(1)
      // The uploaded logo, by the email address rule (not the portal page's URL).
      expect(logo[0]).toContain(`/${logoKey}`)
      expect(new URL(logo[0]).searchParams.get('email')).toBe('1')
      expect(imageSources(signInAlert.HTML)).toEqual(logo)
      expect(imageSources(reset.HTML)).toEqual(logo)
      expect(signInAlert.HTML).toContain(`alt="${WORKSPACE}"`)
    } finally {
      await Promise.all([firstBrowser.dispose(), secondBrowser.dispose()])
    }
  }
)

/** The logo images the unit tests judge, as real files. */
const logoFixture = (name: string) =>
  readFileSync(
    join(import.meta.dirname, '../../../src/lib/server/email/__tests__/fixtures/logos', name)
  )

/** The workspace name as the header's text, in place of the logo. */
const nameHeader = (html: string) =>
  html
    .match(/<p[^>]*style="([^"]*)"[^>]*>([^<]*)<\/p>/g)
    ?.find((p) => p.includes(`>${WORKSPACE}</p>`) && p.includes('font-weight:700'))

test(
  'EML-BRAND-10 a white logo on a transparent ground is left out and the name shows instead',
  { tag: ['@core', '@isolated'] },
  async ({ marker }) => {
    const wordmarkKey = await uploadWordmark(
      admin,
      `${marker}-white.png`,
      logoFixture('white-on-transparent.png')
    )
    const email = `${marker}@customers.example`
    const mail = await withBrand({ theme: BLUE, wordmarkKey }, async () => {
      const sent = await inviteMail(admin, email)
      // The verdict is kept, so later emails do not read the image again.
      await pollFor('the stored verdict', async () =>
        (await storedLogoTone(wordmarkKey)) === 'pale' ? true : null
      )
      return sent
    })

    expect(mail.HTML).not.toContain(wordmarkKey)
    expect(imageSources(mail.HTML)).not.toContain(DEFAULT_LOOK.logo)
    expect(nameHeader(mail.HTML), 'the workspace name in the header').toBeDefined()
  }
)

test(
  'EML-BRAND-11 a dark logo on a transparent ground still shows in the header',
  { tag: ['@nightly', '@isolated'] },
  async ({ marker }) => {
    const wordmarkKey = await uploadWordmark(
      admin,
      `${marker}-dark.png`,
      logoFixture('dark-on-transparent.png')
    )
    const email = `${marker}@customers.example`
    const mail = await withBrand({ theme: BLUE, wordmarkKey }, async () => {
      const sent = await inviteMail(admin, email)
      await pollFor('the stored verdict', async () =>
        (await storedLogoTone(wordmarkKey)) === 'shows' ? true : null
      )
      return sent
    })

    const logo = imageSources(mail.HTML)
    expect(logo).toHaveLength(1)
    expect(logo[0]).toContain(`/${wordmarkKey}`)
    expect(nameHeader(mail.HTML)).toBeUndefined()
  }
)
