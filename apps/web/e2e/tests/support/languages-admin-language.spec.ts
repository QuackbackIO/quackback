/**
 * Which language a teammate's admin reads in, end to end (area LANG-ADM),
 * Languages plan phase 4: a teammate's own choice from Preferences wins over
 * their browser; with Automatic the browser decides (region tags included),
 * then the workspace's main language, then English; a choice the product
 * does not have falls through.
 *
 * Only the admin pages whose every string is translated carry the teammate's
 * lang and dir; every other page keeps lang="en" dir="ltr" around a rail in
 * the teammate's language (the rail says its own language), and moving
 * between the two in the browser flips the document both ways.
 *
 * The Preferences page itself (choosing and going back to Automatic) is
 * LANG-PER-5 (languages-person.spec.ts); these set the stored choice directly.
 */
import { test, expect } from '../../support/fixtures'
import { catalogue, htmlLang, snap } from '../../support/languages'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import { clickUntil } from '../../support/inbox'
import {
  adminPage,
  expectAdminIn,
  expectNoSidewaysScroll,
  openAdminIn,
} from '../../support/languages-admin'

test.describe('the teammate language in admin', () => {
  test(
    'LANG-ADM-1 a French choice wins over a German browser: the admin pages read French with a French rail',
    { tag: '@core' },
    async ({ browser, newTeammate }) => {
      const fr = catalogue('fr')
      const { context, page } = await adminPage(browser, newTeammate, {
        chosen: 'fr',
        browserTag: 'de-DE',
      })
      try {
        await openAdminIn(page, '/admin/notifications', 'fr')
        await expect(
          page.getByRole('heading', { name: fr['admin.shell.notifications.title'] })
        ).toBeVisible()
        await expect(
          page.getByRole('tab', { name: fr['admin.shell.notifications.tabUnread'] })
        ).toBeVisible()
        await expect(
          page.getByRole('button', { name: fr['admin.shell.notifications.markAllRead'] })
        ).toBeVisible()
        await expectNoSidewaysScroll(page)
        await snap(page, 'adm-fr-notifications')

        await openAdminIn(page, '/admin/settings/notifications', 'fr')
        await expect(
          page.getByText(fr['portal.settings.notifications.channel.email']).first()
        ).toBeVisible()

        // Not translated yet: English document, French rail that says so.
        // Ticket types read in French too.
        await openAdminIn(page, '/admin/settings/ticket-types', 'fr')
        await expect(
          page.locator('[data-admin-rail]').getByRole('link', { name: fr['admin.nav.roadmap'] })
        ).toBeVisible()
        await expect(
          page.getByText(fr['admin.settings.tickets.types.pageDescription'])
        ).toBeVisible()
        await snap(page, 'adm-fr-ticket-types')
      } finally {
        await context.close()
      }
    }
  )

  test(
    'LANG-ADM-2 Automatic follows the browser, region tags included; a language the product lacks reads English',
    { tag: '@nightly' },
    async ({ browser, newTeammate }) => {
      const cases: [string, string][] = [
        ['es-ES', 'es'],
        ['th-TH', 'th'],
        ['uk-UA', 'uk'],
        ['pt-BR', 'pt-br'],
        // Portugal has its own catalogue; another region reads Brazilian Portuguese.
        ['pt-PT', 'pt-pt'],
        ['pt-AO', 'pt-br'],
        ['zh-TW', 'zh-tw'],
        // Hong Kong writes Traditional characters; Singapore Simplified.
        ['zh-HK', 'zh-tw'],
        ['zh-SG', 'zh-cn'],
        ['ja-JP', 'en'],
      ]
      const { mate, context } = await adminPage(browser, newTeammate, { chosen: null })
      await context.close()
      for (const [tag, locale] of cases) {
        const ctx = await browser.newContext({
          storageState: mate.storageState,
          locale: tag,
          extraHTTPHeaders: { 'Accept-Language': `${tag},${tag.split('-')[0]};q=0.9` },
        })
        try {
          const page = await ctx.newPage()
          await openAdminIn(page, '/admin/notifications', locale)
          await expect(page.locator('html'), tag).toHaveAttribute('lang', htmlLang(locale))
          await expect(
            page.getByRole('heading', {
              name: catalogue(locale)['admin.shell.notifications.title'],
              exact: true,
            })
          ).toBeVisible()
        } finally {
          await ctx.close()
        }
      }
    }
  )

  test(
    'LANG-ADM-3 a stored choice the product does not have falls through to the browser; a bare "pt" reads Brazilian Portuguese',
    { tag: '@nightly' },
    async ({ browser, newTeammate }) => {
      for (const [stored, tag, locale] of [
        ['ja', 'uk-UA', 'uk'],
        ['xx-YY', 'fr-FR', 'fr'],
        ['pt', 'en-US', 'pt-br'],
      ] as const) {
        const { context, page } = await adminPage(browser, newTeammate, {
          chosen: stored,
          browserTag: tag,
        })
        try {
          await openAdminIn(page, '/admin/notifications', locale)
        } finally {
          await context.close()
        }
      }
    }
  )

  test(
    'LANG-ADM-4 an Arabic teammate moving in the app: Ticket types, the inbox, General and Ticket types again all read right to left in one document',
    { tag: '@core' },
    async ({ browser, newTeammate }) => {
      const ar = catalogue('ar')
      const { context, page } = await adminPage(browser, newTeammate, { chosen: 'ar' })
      const railRight = async () => {
        const box = (await page.locator('[data-admin-rail]').first().boundingBox())!
        return box.x + box.width / 2 > page.viewportSize()!.width / 2
      }
      try {
        await openAdminIn(page, '/admin/settings/ticket-types', 'ar')
        expect(await railRight()).toBe(true)
        await snap(page, 'adm-ar-ticket-types-rtl')

        await page.evaluate(() => {
          ;(window as { sameDocument?: boolean }).sameDocument = true
        })
        const support = page
          .locator('[data-admin-rail]')
          .getByRole('link', { name: ar['admin.nav.support'] })
        await clickUntil(support, () =>
          expect(page).toHaveURL(/\/admin\/inbox/, { timeout: 3_000 })
        )
        await expectAdminIn(page, 'ar', true)
        await expect.poll(railRight).toBe(true)
        await expectNoSidewaysScroll(page)
        await snap(page, 'adm-ar-inbox-after-move')

        const settings = page
          .locator('[data-admin-rail]')
          .getByRole('link', { name: ar['admin.nav.settings'] })
        await clickUntil(settings, () =>
          expect(page).toHaveURL(/\/admin\/settings/, { timeout: 3_000 })
        )
        // Settings opens on General, which reads in Arabic too.
        await expectAdminIn(page, 'ar', true)
        await expect.poll(railRight).toBe(true)

        // Through Support's settings to its Ticket types tab, still right to left.
        await clickUntil(page.locator('a[href="/admin/settings/channels"]').first(), () =>
          expect(page).toHaveURL(/\/admin\/settings\/channels/, { timeout: 3_000 })
        )
        await expectAdminIn(page, 'ar', true)
        const types = page.locator('a[href="/admin/settings/ticket-types"]').first()
        await clickUntil(types, () =>
          expect(page).toHaveURL(/\/admin\/settings\/ticket-types/, { timeout: 3_000 })
        )
        await expectAdminIn(page, 'ar', true)
        await expect.poll(railRight).toBe(true)
        // Both moves stayed in the same document.
        expect(await page.evaluate(() => (window as { sameDocument?: boolean }).sameDocument)).toBe(
          true
        )
      } finally {
        await context.close()
      }
    }
  )
})

test.describe('the main language and admin', { tag: '@isolated' }, () => {
  test.beforeEach(() => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
  })

  test(
    'LANG-ADM-5 Automatic with a browser language the product lacks reads the main language; any other browser language and a choice still win',
    { tag: '@nightly' },
    async ({ browser, newTeammate }) => {
      const { mate, context } = await adminPage(browser, newTeammate, { chosen: null })
      await context.close()
      await withSettings({ language_config: { mainLanguage: 'es' } }, async () => {
        for (const [tag, locale] of [
          ['ja-JP', 'es'],
          ['fr-FR', 'fr'],
        ] as const) {
          // The browser's locale too: without it the page asks in en-US.
          const ctx = await browser.newContext({
            storageState: mate.storageState,
            locale: tag,
            extraHTTPHeaders: { 'Accept-Language': `${tag},${tag.split('-')[0]};q=0.9` },
          })
          try {
            const page = await ctx.newPage()
            await openAdminIn(page, '/admin/notifications', locale)
          } finally {
            await ctx.close()
          }
        }
        const chosen = await adminPage(browser, newTeammate, {
          chosen: 'zh-cn',
          browserTag: 'ja-JP',
        })
        try {
          await openAdminIn(chosen.page, '/admin/notifications', 'zh-cn')
        } finally {
          await chosen.context.close()
        }
      })
    }
  )
})
