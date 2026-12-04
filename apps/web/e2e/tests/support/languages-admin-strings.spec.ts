/**
 * Admin strings end to end (area LANG-ADA), Languages plan phase 4: every
 * translated admin page reads wholly in each sampled language (SAMPLE_LOCALES), with no
 * English from the catalogue, no raw message ids, no unfilled placeholders,
 * and (in Arabic, Russian, Ukrainian, Thai and Chinese) no stray Latin words;
 * each admin page's document carries its own area's strings and no other's.
 *
 * The scan (support/languages-admin.ts) is shown to fail first: on a page not
 * translated yet it finds English, and in Arabic it finds Latin words.
 * Text people wrote and workspace names (marked dir="auto") are data, not
 * leftovers; the workspace name and the teammate are listed as data too.
 */
import type { BrowserContext } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { SAMPLE_LOCALES, catalogue, sampleLocales, snap } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { clickUntil } from '../../support/inbox'
import {
  adminLeftovers,
  adminPage,
  expectAdminIn,
  expectNoSidewaysScroll,
  openAdminIn,
} from '../../support/languages-admin'

/** Other teammates the suite makes, named in notices ("Assigned <name>"). */
const TEAMMATE_NAMES = /Teammate [0-9a-f]{6}/

/** The admin pages translated so far (shell, inbox and the product areas), as each test opens them. */
const TRANSLATED = [
  ['notifications', '/admin/notifications'],
  // A query nothing matches: the page's own words, no workspace data (the
  // query is digits, so it reads the same in every script).
  ['search', '/admin/search?q=86753090'],
  ['notification-settings', '/admin/settings/notifications'],
  ['inbox', '/admin/inbox'],
  ['feedback', '/admin/feedback'],
  ['roadmap', '/admin/roadmap'],
  ['changelog', '/admin/changelog'],
  ['analytics', '/admin/analytics?section=support'],
  ['people', '/admin/users'],
  ['help-center', '/admin/help-center'],
  ['status', '/admin/status'],
] as const

async function documentOf(context: BrowserContext, path: string): Promise<string> {
  const response = await context.request.get(path)
  expect(response.status()).toBe(200)
  return response.text()
}

test.describe('the admin scan for leftovers', () => {
  test(
    'LANG-ADA-1 the scan finds English left on a page, Latin words in Arabic, and nothing in the translated rail',
    { tag: '@core' },
    async ({ browser, newTeammate }) => {
      const workspace = await workspaceName()
      for (const locale of ['de', 'ar'] as const) {
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        try {
          // Every admin page reads in the teammate's language, so the page is
          // given English the catalogue knows, and in Arabic a Latin word.
          await openAdminIn(page, '/admin/settings/ticket-types', locale)
          await page.waitForLoadState('networkidle')
          await page
            .locator('main')
            .first()
            .evaluate((main) => {
              const english = document.createElement('p')
              english.textContent = 'Delete status?'
              const latin = document.createElement('p')
              latin.textContent = 'Lorem ipsum'
              main.append(english, latin)
            })
          const allow = [workspace, mate.name, mate.email]
          const body = await adminLeftovers(page, locale, { allow })
          expect(body.filter(({ kind }) => kind === 'english').length).toBeGreaterThan(0)
          if (locale === 'ar') expect(body.some(({ kind }) => kind === 'latin')).toBe(true)
          expect(await adminLeftovers(page, locale, { scope: '[data-admin-rail]', allow })).toEqual(
            []
          )
        } finally {
          await context.close()
        }
      }
    }
  )
})

test.describe('translated admin pages in the sampled languages', () => {
  for (const locale of SAMPLE_LOCALES.filter((l) => l !== 'en')) {
    test(
      `LANG-ADA-2-${locale} notifications, search, notification settings, the inbox, the product areas, people, the help center and status read wholly in ${locale}`,
      { tag: locale === 'ar' || locale === 'zh-cn' ? '@core' : '@nightly' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(90_000)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        try {
          for (const [name, path] of TRANSLATED) {
            await openAdminIn(page, path, locale)
            // Lists and counts fill in after the first paint.
            await page.waitForLoadState('networkidle')
            const found = await adminLeftovers(page, locale, {
              allow: [workspace, mate.name, mate.email, TEAMMATE_NAMES],
            })
            expect(found, `${locale} ${path}`).toEqual([])
            await expectNoSidewaysScroll(page)
            await snap(page, `ada-${locale}-${name}`)
          }
        } finally {
          await context.close()
        }
      }
    )
  }
})

test.describe('each admin page carries its own area', () => {
  const INBOX_KEY = 'admin.inbox.actions.snooze'
  const PEOPLE_KEY = 'admin.people.new.verifiedHelp'
  const SHELL_KEY = 'admin.shell.notifications.title'

  test(
    'LANG-ADA-3 German and Simplified Chinese: the inbox and People carry only their own strings, the shell pages neither, English pages none',
    { tag: '@core' },
    async ({ browser, newTeammate }) => {
      for (const locale of sampleLocales('de', 'zh-cn')) {
        const { context } = await adminPage(browser, newTeammate, { chosen: locale })
        try {
          const inbox = await documentOf(context, '/admin/inbox')
          expect(inbox).toContain(INBOX_KEY)
          expect(inbox).not.toContain(PEOPLE_KEY)
          const people = await documentOf(context, '/admin/users')
          expect(people).toContain(PEOPLE_KEY)
          expect(people).not.toContain(INBOX_KEY)
          const notifications = await documentOf(context, '/admin/notifications')
          expect(notifications).toContain(SHELL_KEY)
          expect(notifications).not.toContain(INBOX_KEY)
          expect(notifications).not.toContain(PEOPLE_KEY)
          // The translation itself, not only the id.
          expect(notifications).toContain(catalogue(locale)[SHELL_KEY])
        } finally {
          await context.close()
        }
      }
      const { context } = await adminPage(browser, newTeammate, { chosen: null })
      try {
        for (const path of ['/admin/inbox', '/admin/notifications']) {
          const page = await documentOf(context, path)
          expect(page).not.toContain(INBOX_KEY)
          expect(page).not.toContain(SHELL_KEY)
        }
      } finally {
        await context.close()
      }
    }
  )

  test(
    'LANG-ADA-4 a Ukrainian teammate moving from Notifications to the inbox in the app gets the inbox in Ukrainian, with nothing left over',
    { tag: '@nightly' },
    async ({ browser, newTeammate }) => {
      const uk = catalogue('uk')
      const workspace = await workspaceName()
      const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: 'uk' })
      try {
        await openAdminIn(page, '/admin/notifications', 'uk')
        await page.evaluate(() => {
          ;(window as { sameDocument?: boolean }).sameDocument = true
        })
        const support = page
          .locator('[data-admin-rail]')
          .getByRole('link', { name: uk['admin.nav.support'] })
        await clickUntil(support, () =>
          expect(page).toHaveURL(/\/admin\/inbox/, { timeout: 3_000 })
        )
        await expectAdminIn(page, 'uk', true)
        await page.waitForLoadState('networkidle')
        expect(
          await adminLeftovers(page, 'uk', {
            allow: [workspace, mate.name, mate.email, TEAMMATE_NAMES],
          })
        ).toEqual([])
        expect(await page.evaluate(() => (window as { sameDocument?: boolean }).sameDocument)).toBe(
          true
        )
        await snap(page, 'ada-uk-inbox-after-move')
      } finally {
        await context.close()
      }
    }
  )
})
