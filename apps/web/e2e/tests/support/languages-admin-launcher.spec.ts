/**
 * The launcher, the Emails search, the Messenger's incident banner and its
 * rating faces in the teammate's or visitor's language (area
 * LANG-ADMIN-LAUNCHER), Languages plan phase 4, area A12.
 *
 * LANG-ADMIN-LAUNCHER-1: the widget settings' Launcher card, then a new
 * changelog entry's On the launcher choice (Card or Dot, with its line) and,
 * once the workspace shows only a dot, its read-only Dot row, read in German,
 * Arabic (right to left) and Simplified Chinese: no English from the catalogue, no raw
 * message ids, no unfilled placeholders and, in Arabic and Chinese, no stray Latin words;
 * the page carries the teammate's lang and dir and never scrolls sideways.
 * Picking Dot changes the line under the choice.
 *
 * LANG-ADMIN-LAUNCHER-2: Settings > Email's Emails tab search names what it
 * finds, and what it does not, in the language.
 *
 * LANG-ADMIN-LAUNCHER-3: with an open incident, the Messenger's home shows
 * the incident banner in the visitor's language, with the incident's title
 * as the workspace wrote it; and a closed conversation's rating faces carry
 * their words in the visitor's language, and a tap records the rating.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and state.
 */
import type { APIRequestContext, Page } from '@playwright/test'
import { toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { isolatedSettingsBaseline, patchSettings } from '../../support/isolated-settings'
import { supportDb } from '../../support/db'
import { catalogue, openWidgetAt, snap, visitorContext, words } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { ticketApi } from '../../support/tickets'
import { SUPPORT_PEOPLE } from '../../support/people'
import {
  apiAs,
  fnOk,
  seedPerson,
  startPortalConversation,
  waitForRating,
} from '../../support/sla-csat'
import {
  adminLeftovers,
  adminPage,
  expectNoSidewaysScroll,
  openAdminIn,
} from '../../support/languages-admin'

const LOCALES = ['de', 'ar', 'zh-cn'] as const

/**
 * The Messenger's starting away message, stored as written until the
 * workspace edits it (as LANG-SWEEP-ADMIN and LANG-ADMIN-CHANNELS treat it).
 */
const AWAY_MESSAGE = "We're away right now. Leave a message and we'll get back to you by email."

/** Product names the catalogue keeps in Latin letters in every language. */
const PRODUCT_NAMES = ['Messenger', 'Markdown', 'SDK', 'Quackback']

/** The example teammate a setting's hint names, kept as written in every language. */
const EXAMPLE_NAMES = ['Alex']

async function expectReads(
  page: Page,
  locale: string,
  allow: (string | RegExp)[],
  where: string,
  scope?: string
): Promise<void> {
  await page.waitForLoadState('networkidle')
  const found = await adminLeftovers(page, locale, { allow, scope })
  expect(found, `${locale} ${where}`).toEqual([])
  await expectNoSidewaysScroll(page)
}

async function created(res: Awaited<ReturnType<APIRequestContext['post']>>): Promise<string> {
  const text = await res.text()
  expect(res.ok(), text).toBe(true)
  return (JSON.parse(text) as { data: { id: string } }).data.id
}

test.describe('the launcher and the Messenger in each language', { tag: '@isolated' }, () => {
  const baseline = isolatedSettingsBaseline()
  test.beforeEach(async () => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
    await baseline.apply()
  })
  test.afterEach(() => baseline.restore())

  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-LAUNCHER-1-${locale} the Launcher card and a changelog entry's On the launcher choice read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(180_000)
        const w = catalogue(locale)
        await patchSettings({
          widget_config: {
            enabled: true,
            'tabs.changelog': true,
            'changelog.announceOnLauncher': true,
          },
        })
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        // The launcher greeting's placeholder shows the {name} a host app fills.
        const allow = [workspace, mate.name, mate.email, ...PRODUCT_NAMES, ...EXAMPLE_NAMES]
        try {
          await openAdminIn(page, '/admin/settings/widget', locale)
          await expect(page.getByText(w['settings.widget.launcher.title']).first()).toBeVisible({
            timeout: 20_000,
          })
          const found = (await adminLeftovers(page, locale, { allow })).filter(
            // The greeting's placeholder names the {name} the host app fills in.
            (f) => !(f.kind === 'placeholder' && f.text.includes('{name}'))
          )
          expect(found, `${locale} widget settings`).toEqual([])
          await expectNoSidewaysScroll(page)
          await snap(page, `launcher-${locale}-widget-settings`)

          // A new changelog entry: On the launcher, Card or Dot.
          await openAdminIn(page, '/admin/changelog', locale)
          await page
            .getByRole('button', { name: w['admin.changelog.list.newEntry'] })
            .first()
            .click()
          const dialog = page.getByRole('dialog')
          await expect(
            dialog.getByText(w['admin.changelog.sidebar.onTheLauncher'], { exact: true })
          ).toBeVisible({
            timeout: 20_000,
          })
          await expect(
            dialog.getByRole('radio', {
              name: w['settings.widget.launcher.updates.card'],
              exact: true,
            })
          ).toBeVisible()
          await expect(
            dialog.getByText(w['admin.changelog.sidebar.launcherCardHelp'])
          ).toBeVisible()
          await expectReads(page, locale, allow, 'new entry, launcher card', '[role="dialog"]')
          await snap(page, `launcher-${locale}-entry-card`)
          await dialog
            .getByRole('radio', { name: w['settings.widget.launcher.updates.dot'], exact: true })
            .click()
          await expect(dialog.getByText(w['admin.changelog.sidebar.launcherDotHelp'])).toBeVisible()
          await expectReads(page, locale, allow, 'new entry, launcher dot', '[role="dialog"]')
          await page.keyboard.press('Escape')

          // A workspace that only marks the launcher: the row says Dot, read-only.
          await patchSettings({ widget_config: { 'changelog.announceOnLauncher': false } })
          await openAdminIn(page, '/admin/changelog', locale)
          await page
            .getByRole('button', { name: w['admin.changelog.list.newEntry'] })
            .first()
            .click()
          const dotOnly = page.getByRole('dialog')
          await expect(
            dotOnly.getByText(w['admin.changelog.sidebar.onTheLauncher'], { exact: true })
          ).toBeVisible({
            timeout: 20_000,
          })
          await expect(
            dotOnly.getByText(w['settings.widget.launcher.updates.dot'], { exact: true })
          ).toBeVisible()
          await expect(dotOnly.getByRole('radio')).toHaveCount(0)
          await expectReads(page, locale, allow, 'new entry, dot only', '[role="dialog"]')
          await snap(page, `launcher-${locale}-entry-dot`)
        } finally {
          await context.close()
        }
      }
    )

    test(`LANG-ADMIN-LAUNCHER-2-${locale} the Emails tab search names what it finds in ${locale}`, async ({
      browser,
      newTeammate,
    }) => {
      test.setTimeout(120_000)
      const w = catalogue(locale)
      const workspace = await workspaceName()
      const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
      const allow = [workspace, mate.name, mate.email, ...PRODUCT_NAMES, ...EXAMPLE_NAMES]
      try {
        await openAdminIn(page, '/admin/settings/email', locale)
        const search = page.getByRole('searchbox', {
          name: w['admin.settings.workspace.email.tab.searchEmails'],
        })
        await expect(search).toBeVisible({ timeout: 20_000 })
        await expectReads(page, locale, allow, 'emails tab')
        await snap(page, `launcher-${locale}-emails-tab`)

        const nothing = 'zzqx'
        await search.fill(nothing)
        await expect(
          page.getByText(
            words(locale, 'admin.settings.workspace.email.tab.noMatch', { query: nothing })
          )
        ).toBeVisible()
        await expectReads(page, locale, [...allow, nothing], 'emails search, no match')
        await snap(page, `launcher-${locale}-emails-no-match`)

        await search.fill('')
        await expect(
          page.getByText(
            words(locale, 'admin.settings.workspace.email.tab.noMatch', { query: nothing })
          )
        ).toHaveCount(0)
      } finally {
        await context.close()
      }
    })

    test(
      `LANG-ADMIN-LAUNCHER-3-${locale} the Messenger's incident banner and rating faces read in ${locale}`,
      { tag: '@core' },
      async ({ browser, marker, playwright, baseURL }) => {
        test.setTimeout(180_000)
        const w = catalogue(locale)
        await patchSettings({
          feature_flags: { statusPage: true },
          metadata: { 'statusSettings.enabled': true, 'statusSettings.audience': 'public' },
        })
        const sql = supportDb()
        const api = await ticketApi(playwright, baseURL)
        const serviceId = await created(
          await api.post('/api/v1/status/services', { data: { name: `Service ${marker}` } })
        )
        const incidentTitle = `Checkout is slow for some people ${marker}.`
        const incidentId = await created(
          await api.post('/api/v1/status/incidents', {
            data: {
              kind: 'incident',
              title: incidentTitle,
              status: 'investigating',
              affectedComponents: [
                { componentId: serviceId, componentStatus: 'degraded_performance' },
              ],
              body: `We are looking into it ${marker}.`,
              notifySubscribers: false,
            },
          })
        )
        await api.dispose()

        const workspace = await workspaceName()
        const visitor = await visitorContext(browser, locale)
        const page = await visitor.newPage()
        const admin = await apiAs(playwright, 'admin')
        const customer = await seedPerson(marker, 'customer')
        const customerApi = await apiAs(playwright, customer)
        try {
          const widget = await openWidgetAt(page, { view: 'home' })
          const banner = widget.getByRole('region', { name: w['widget.status.banner.label'] })
          await expect(banner).toBeVisible({ timeout: 30_000 })
          await expect(banner.getByText(w['widget.status.banner.view'])).toBeVisible()
          await expect(banner.getByText(incidentTitle)).toBeVisible()
          const bannerText = (await banner.innerText()).replace(incidentTitle, ' ')
          for (const english of ['Service status', 'View status', 'Updated']) {
            if (w['widget.status.banner.label'] !== english) {
              expect(bannerText, `${locale} banner`).not.toContain(english)
            }
          }
          await snap(page, `launcher-${locale}-messenger-banner`)

          // A closed conversation's rating faces, in the visitor's language.
          const conversation = await startPortalConversation(customerApi, customer, `Q ${marker}`)
          await fnOk(admin, 'sendAgentMessageFn', {
            conversationId: conversation.id,
            content: `Answer ${marker}`,
          })
          await fnOk(admin, 'setConversationStatusFn', {
            conversationId: conversation.id,
            status: 'closed',
          })
          const customerContext = await browser.newContext({
            storageState: customer.statePath,
            locale,
            extraHTTPHeaders: { 'Accept-Language': `${locale},${locale.split('-')[0]};q=0.9` },
          })
          try {
            const portal = await customerContext.newPage()
            await sql`UPDATE "user" SET preferred_language = ${locale} WHERE id = ${toUuid(customer.userId as `user_${string}`)}`
            await portal.goto(`/support/${conversation.id}`)
            // Each face is a button named by its word, low to high.
            for (const key of [
              'widget.csat.rating.veryBad',
              'widget.csat.rating.bad',
              'widget.csat.rating.okay',
              'widget.csat.rating.good',
              'widget.csat.rating.great',
            ]) {
              await expect(portal.getByRole('button', { name: w[key], exact: true })).toBeVisible({
                timeout: 20_000,
              })
            }
            const button = portal.getByRole('button', {
              name: w['widget.csat.rating.bad'],
              exact: true,
            })
            await expectReads(
              portal,
              locale,
              [
                `Q ${marker}`,
                `Answer ${marker}`,
                customer.name,
                workspace,
                // The teammate who replied.
                SUPPORT_PEOPLE.admin.name,
                // The Messenger's away message, a stored setting.
                AWAY_MESSAGE,
                ...PRODUCT_NAMES,
              ],
              'rating faces',
              'main'
            )
            await snap(portal, `launcher-${locale}-rating-faces`)
            await button.click()
            expect((await waitForRating(conversation.uuid)).csat_rating).toBe(2)
          } finally {
            await customerContext.close()
          }
        } finally {
          await visitor.close()
          await Promise.all([admin.dispose(), customerApi.dispose()])
          await sql`UPDATE status_incidents SET deleted_at = NOW() WHERE id = ${toUuid(incidentId as `status_incident_${string}`)}`
          await sql`UPDATE status_components SET deleted_at = NOW() WHERE id = ${toUuid(serviceId as `status_component_${string}`)}`
        }
      }
    )
  }
})
