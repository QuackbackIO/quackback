/**
 * The support channel settings in the teammate's language (area
 * LANG-ADMIN-CHANNELS), Languages plan phase 4, area A8: the Channels hub,
 * the email channel (support inbox, replies, spam filter, trusted senders,
 * auto-acknowledgement and email activity), the messenger and GitHub read in
 * German and Arabic (right to left) with the checks of the workspace
 * settings specs: no English, no raw ids or placeholders, no Latin leftovers
 * in Arabic, no sideways scroll, labels within two lines, and the
 * teammate's lang and dir on the page.
 *
 * Addresses, domains, repository and account names, the kind of email as the
 * log records it, and what the workspace wrote (team name, messages) stay as
 * written.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and state.
 */
import { test, expect } from '../../support/fixtures'
import { catalogue, snap, sampleLocales } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { adminPage, openAdminIn } from '../../support/languages-admin'
import {
  AUDIT_ONE_WORD_CODES,
  AUDIT_RECORDS,
  MADE_NAMES,
  expectReads,
} from '../../support/languages-admin-workspace'
import { supportDb } from '../../support/db'

const LOCALES = sampleLocales('de', 'ar')

/** Addresses, hosts and handles the pages show as they are. */
const AS_WRITTEN = [
  /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g,
  /\b[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|io|dev|app|test|example|local|localhost|invalid)\b/g,
  /@[\w-]+/g,
  /\{\{first_name\}\}/g,
  /\bGitHub\b|\bMessenger\b|\bGmail\b|\bYahoo\b|\bDKIM\b|\bDMARC\b|\bCNAME\b/g,
  // The kind of email as the activity log records it (VerifyAddressEmail).
  /\b(?:[A-Z][a-z]+){2,}\b/g,
]

/**
 * The welcome and offline messages a workspace starts with, which the
 * messenger page shows in its fields until the workspace writes its own.
 */
const STARTING_MESSAGES = [
  'Hi! 👋 How can we help you today?',
  "We're away right now. Leave a message and we'll get back to you by email.",
]

/** What the workspace wrote that the channel pages show. */
async function writtenTexts(): Promise<string[]> {
  const sql = supportDb()
  const [settings] = await sql<{ widget: string | null; portal: string | null }[]>`
    SELECT widget_config AS widget, portal_config AS portal FROM settings LIMIT 1`
  const widget = JSON.parse(settings?.widget ?? '{}') as {
    messenger?: { teamName?: string; welcomeMessage?: string; offlineMessage?: string }
  }
  return [
    widget.messenger?.teamName ?? '',
    widget.messenger?.welcomeMessage ?? '',
    widget.messenger?.offlineMessage ?? '',
  ].filter(Boolean)
}

test.describe('support channel settings in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-CHANNELS-1-${locale} the channel pages read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(150_000)
        const words = catalogue(locale)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [
          workspace,
          mate.name,
          mate.email,
          MADE_NAMES,
          ...AUDIT_RECORDS,
          ...AS_WRITTEN,
          ...STARTING_MESSAGES,
          ...(await writtenTexts()),
        ]
        try {
          await openAdminIn(page, '/admin/settings/channels', locale)
          await expect(
            page.getByText(words['admin.settings.channelPages.hub.widgetAndPortal']!)
          ).toBeVisible({ timeout: 20_000 })
          await expect(page.locator('html')).toHaveAttribute('lang', locale)
          await expectReads(page, locale, allow, 'channels hub')
          await snap(page, `channels-${locale}-hub`)

          await openAdminIn(page, '/admin/settings/channels/email', locale)
          await expect(
            page.getByText(words['admin.settings.channelPages.email.emailActivity']!, {
              exact: true,
            })
          ).toBeVisible({ timeout: 20_000 })
          await expect(page.locator('html')).toHaveAttribute('lang', locale)
          // The email log shows each record's kind as recorded ("reply").
          await expectReads(page, locale, [...allow, ...AUDIT_ONE_WORD_CODES], 'email channel')
          await snap(page, `channels-${locale}-email`)

          // A trusted sender that is not an address or a domain is refused in
          // the language, before anything is saved.
          const sender = page.getByPlaceholder(
            words['admin.settings.channelPages.trustedSenders.janeAcmeComOr']!
          )
          if (await sender.count()) {
            await sender.fill('not a sender')
            await page
              .getByRole('button', {
                name: words['admin.settings.channelPages.trustedSenders.add'],
                exact: true,
              })
              .click()
            await expect(
              page.getByText(words['admin.settings.channelPages.trustedSenders.invalid']!)
            ).toBeVisible()
            // The email log is still on the page, so its kinds ("reply") are allowed here too.
            await expectReads(
              page,
              locale,
              [...allow, ...AUDIT_ONE_WORD_CODES, 'not a sender'],
              'trusted sender check'
            )
            await snap(page, `channels-${locale}-trusted-sender-check`)
          }

          await openAdminIn(page, '/admin/settings/channels/messenger', locale)
          await expect(
            page.getByText(words['admin.settings.channelPages.messenger.usualReplyTime']!, {
              exact: true,
            })
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'messenger channel')
          await snap(page, `channels-${locale}-messenger`)

          // Another language's welcome and offline texts open in place; nothing is saved
          // until a field is left.
          await page.getByRole('button', { name: 'Deutsch', exact: true }).click()
          await expect(page.locator('#messenger-welcome-locale')).toBeVisible()
          await expectReads(page, locale, allow, 'messenger translations')
          await snap(page, `channels-${locale}-messenger-translations`)

          await openAdminIn(page, '/admin/settings/channels/github', locale)
          await expect(page.locator('html')).toHaveAttribute('lang', locale, { timeout: 20_000 })
          await expect(page.getByRole('main').first()).toBeVisible()
          const [repo] = await supportDb()<{ name: string | null }[]>`
            SELECT config->>'repo' AS name FROM integrations
            WHERE integration_type = 'github' LIMIT 1`.catch(() => [])
          await expectReads(
            page,
            locale,
            [...allow, ...(repo?.name ? [repo.name] : [])],
            'github channel'
          )
          await snap(page, `channels-${locale}-github`)
        } finally {
          await context.close()
        }
      }
    )
  }

  test(
    'LANG-ADMIN-CHANNELS-2 an English teammate sees the channel pages as before',
    { tag: '@core' },
    async ({ browser, newTeammate }) => {
      const { context, page } = await adminPage(browser, newTeammate, { chosen: 'en' })
      try {
        await page.goto('/admin/settings/channels')
        await expect(page.getByText('Widget and portal')).toBeVisible({ timeout: 20_000 })
        await expect(page.locator('html')).toHaveAttribute('lang', 'en')
        await page.goto('/admin/settings/channels/email')
        await expect(page.getByText('Email activity', { exact: true })).toBeVisible({
          timeout: 20_000,
        })
        await page.goto('/admin/settings/channels/messenger')
        await expect(page.getByText('Usual reply time', { exact: true })).toBeVisible({
          timeout: 20_000,
        })
      } finally {
        await context.close()
      }
    }
  )
})
