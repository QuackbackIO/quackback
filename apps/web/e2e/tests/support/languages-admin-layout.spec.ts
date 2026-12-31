/**
 * The nightly admin layout check (area LANG-ADL), Languages plan phase 4:
 * open every admin page in German (long words) and in Arabic, and fail on a
 * page that scrolls sideways or a rail item, settings link, tab or table
 * header that runs past two lines, and on an item of the rail's menus (the
 * same on every page, so opened once) past two lines. In Arabic a page not translated yet
 * is English left to right, so it is also checked mirrored by hand, the way
 * it will read once its area is translated.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of every page.
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { catalogue, snap } from '../../support/languages'
import {
  adminPage,
  expectAdminIn,
  isLocalizedAdminPath,
  lineCounts,
} from '../../support/languages-admin'

/**
 * Every admin page with an address of its own. Billing is left out: on a
 * self-hosted workspace it has no page.
 */
const PAGES = [
  '',
  'analytics',
  'changelog',
  'feedback',
  'feedback/moderation',
  'help-center',
  'inbox',
  'notifications',
  'roadmap',
  'search?q=billing',
  'status',
  'users',
  'settings/ai/actions',
  'settings/ai/setup',
  'settings/ai/skills',
  'settings/ai/training',
  'settings/boards',
  'settings/changelog',
  'settings/channels',
  'settings/channels/email',
  'settings/channels/github',
  'settings/channels/messenger',
  'settings/companies',
  'settings/conversation-data',
  'settings/developers',
  'settings/domains',
  'settings/email',
  'settings/general',
  'settings/help-center',
  'settings/imports',
  'settings/integrations',
  'settings/labs',
  'settings/macros',
  'settings/members',
  'settings/members/roles/new',
  'settings/moderation',
  'settings/notifications',
  'settings/office-hours',
  'settings/people',
  'settings/portal',
  'settings/security/audit-log',
  'settings/security/authentication',
  'settings/sla',
  'settings/statuses',
  'settings/status',
  'settings/tags',
  'settings/ticket-statuses',
  'settings/ticket-types',
  'settings/widget',
  'settings/widget/install',
  'settings/workflows',
].map((path) => `/admin/${path}`.replace(/\/$/, ''))

const LABELS = [
  '[data-admin-rail-item]',
  '[data-admin-rail] nav a',
  'nav a',
  '[role="tab"]',
  'th',
  '[role="columnheader"]',
].join(', ')

/** Items of the rail's Help and account menus that run past two lines. */
async function menuFaults(page: Page, menus: string[]): Promise<string[]> {
  const faults: string[] = []
  for (const name of menus) {
    await page.locator('[data-admin-rail]').getByRole('button', { name }).click()
    const menu = page.getByRole('menu').last()
    await expect(menu.getByRole('menuitem').first()).toBeVisible()
    const items = await lineCounts(page, '[role="menu"] [role="menuitem"]')
    expect(items.length, `items in the ${name} menu`).toBeGreaterThan(0)
    for (const { text, lines } of items) {
      if (lines > 2) faults.push(`menu item "${text}" runs to ${lines} lines`)
    }
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
  }
  return faults
}

async function layoutFaults(page: Page): Promise<string[]> {
  const faults: string[] = []
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  )
  if (overflow > 0) faults.push(`scrolls sideways by ${overflow}px`)
  for (const { text, lines } of await lineCounts(page, LABELS)) {
    if (lines > 2) faults.push(`"${text}" runs to ${lines} lines`)
  }
  return faults
}

for (const locale of ['de', 'ar'] as const) {
  test(
    `LANG-ADL-1-${locale} every admin page in ${locale}: no sideways scroll, no label past two lines`,
    { tag: '@nightly' },
    async ({ browser, newTeammate }) => {
      test.setTimeout(600_000)
      const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
      const faults: Record<string, string[]> = {}
      try {
        await page.goto('/admin/notifications', { timeout: 60_000 })
        await expectAdminIn(page, locale, true)
        const menus = await menuFaults(page, [catalogue(locale)['admin.help.label'], mate.name])
        if (menus.length) faults['rail menus'] = menus
        for (const path of PAGES) {
          await page.goto(path, { timeout: 60_000 })
          const final = new URL(page.url()).pathname
          await expectAdminIn(page, locale, isLocalizedAdminPath(final))
          await page.waitForLoadState('networkidle')
          const found = await layoutFaults(page)
          const name = final.replace(/^\/admin\/?/, '').replace(/\//g, '-') || 'home'
          await snap(page, `adl-${locale}-${name}`)
          if (locale === 'ar' && !isLocalizedAdminPath(final)) {
            await page.evaluate(() => {
              document.documentElement.dir = 'rtl'
            })
            found.push(...(await layoutFaults(page)).map((fault) => `mirrored: ${fault}`))
            await snap(page, `adl-${locale}-${name}-mirrored`)
          }
          if (found.length) faults[path] = found
        }
      } finally {
        await context.close()
      }
      expect(faults).toEqual({})
    }
  )
}
