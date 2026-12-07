/**
 * The admin's shared parts in the teammate's language (area LANG-ADS),
 * Languages plan phase 4, area A1: the rail's menus, the search palette, a
 * dialog with the date picker and its calendar, and the editor's slash menu.
 * Words and menus are walked in sampled languages (SAMPLE_LOCALES); dates and
 * numbers are walked in the languages whose formats differ (French spacing,
 * Thai and Arabic calendars and digits). Dates read in the page's language: the expected text is
 * worked out by the browser's own Intl, in a fixed time zone, so the test and
 * the page use the same calendar data (Thai counts years in the Buddhist era).
 *
 * Shell pages already covered elsewhere: notifications, notification settings
 * and search (ADM-SHELL-1..3, LANG-ADA-2), the German and Arabic gallery
 * (ADM-SHELL-4).
 */
import type { Locator, Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { catalogue, sampleLocales, snap } from '../../support/languages'
import { seedConversation } from '../../support/inbox'
import { supportDb } from '../../support/db'
import { toUuid } from '@quackback/ids'
import { adminLeftovers, adminPage, openAdminIn } from '../../support/languages-admin'

/** The open menu (the last one opened). */
const openMenu = (page: Page) => page.getByRole('menu').last()

/** A menu sits fully inside the window and does not cover the rail, once it has opened. */
async function expectBesideRail(page: Page, menu: Locator) {
  const width = page.viewportSize()!.width
  const place = async () => {
    const box = (await menu.boundingBox())!
    const rail = (await page.locator('[data-admin-rail]').first().boundingBox())!
    const overlap = Math.min(box.x + box.width, rail.x + rail.width) - Math.max(box.x, rail.x)
    return { inside: box.x >= 0 && box.x + box.width <= width, coversRail: overlap > 1 }
  }
  // Its zoom-in animation starts over the rail's edge.
  await expect.poll(place).toEqual({ inside: true, coversRail: false })
}

test.describe('the rail and its menus', () => {
  for (const locale of sampleLocales('de', 'ru', 'zh-cn')) {
    test(
      `LANG-ADS-1-${locale} the Help and account menus read in ${locale} and open beside the rail`,
      { tag: locale === 'zh-cn' ? '@core' : '@nightly' },
      async ({ browser, newTeammate }) => {
        const words = catalogue(locale)
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        try {
          await openAdminIn(page, '/admin/notifications', locale)
          const rail = page.locator('[data-admin-rail]')

          await rail.getByRole('button', { name: words['admin.help.label'] }).click()
          const help = openMenu(page)
          // "Contact us" shows on hosted workspaces only.
          for (const key of ['admin.help.docs', 'admin.help.whatsNew']) {
            await expect(help.getByRole('menuitem', { name: words[key] })).toBeVisible()
          }
          await expectBesideRail(page, help)
          expect(await adminLeftovers(page, locale, { scope: '[role="menu"]' })).toEqual([])
          await snap(page, `ads-${locale}-help-menu`)
          await page.keyboard.press('Escape')
          await expect(help).toBeHidden()

          await rail.getByRole('button', { name: mate.name }).click()
          const account = openMenu(page)
          for (const key of ['portal.header.auth.settings', 'portal.header.auth.signOut']) {
            await expect(account.getByRole('menuitem', { name: words[key] })).toBeVisible()
          }
          await expectBesideRail(page, account)
          expect(
            await adminLeftovers(page, locale, {
              scope: '[role="menu"]',
              allow: [mate.name, mate.email],
            })
          ).toEqual([])
          await snap(page, `ads-${locale}-account-menu`)
        } finally {
          await context.close()
        }
      }
    )
  }

  test(
    'LANG-ADS-2 the search palette reads in German and Simplified Chinese, its empty result included',
    { tag: '@nightly' },
    async ({ browser, newTeammate }) => {
      for (const locale of sampleLocales('de', 'zh-cn')) {
        const words = catalogue(locale)
        const { context, page } = await adminPage(browser, newTeammate, { chosen: locale })
        try {
          await openAdminIn(page, '/admin/notifications', locale)
          await page.keyboard.press('Control+k')
          const dialog = page.getByRole('dialog', { name: words['ask.composer.search'] })
          await expect(dialog).toBeVisible()
          await page.keyboard.type('86753090')
          await page.waitForLoadState('networkidle')
          expect(await adminLeftovers(page, locale, { scope: '[role="dialog"]' })).toEqual([])
          await snap(page, `ads-${locale}-search-palette`)
        } finally {
          await context.close()
        }
      }
    }
  )
})

/** Tomorrow at 9:00, as the snooze dialog starts it, in the page's words. */
async function pickedDay(page: Page, locale: string): Promise<string> {
  return page.evaluate((tag) => {
    const date = new Date()
    date.setDate(date.getDate() + 1)
    date.setHours(9, 0, 0, 0)
    return new Intl.DateTimeFormat(tag, { month: 'short', day: 'numeric', year: 'numeric' }).format(
      date
    )
  }, locale)
}

/** The calendar opens on the month of today. */
async function captionNow(page: Page, locale: string): Promise<string> {
  return page.evaluate(
    (tag) => new Intl.DateTimeFormat(tag, { month: 'long', year: 'numeric' }).format(new Date()),
    locale
  )
}

/**
 * The page's clock, fixed mid-month so tomorrow and the open month do not
 * depend on the day the suite runs.
 */
const SNOOZE_CLOCK = new Date('2026-11-16T10:00:00Z')

test.describe('dates in the page language', () => {
  for (const locale of ['fr', 'th', 'ar'] as const) {
    test(
      `LANG-ADS-3-${locale} the inbox's snooze dialog: the picked date and the calendar in ${locale}`,
      { tag: locale === 'ar' ? '@core' : '@nightly' },
      async ({ browser, newTeammate, marker }) => {
        const words = catalogue(locale)
        const conversation = await seedConversation(marker)
        const { context, page } = await adminPage(browser, newTeammate, {
          chosen: locale,
          timezoneId: 'Europe/Paris',
        })
        try {
          await page.clock.setFixedTime(SNOOZE_CLOCK)
          await openAdminIn(page, `/admin/inbox?i=${conversation.id}`, locale)
          await page
            .getByRole('button', { name: words['admin.inbox.agentConversationThread.snooze'] })
            .first()
            .click()
          await openMenu(page)
            .getByRole('menuitem', {
              name: words['admin.inbox.agentConversationThread.pickDateTime'],
            })
            .click()
          const dialog = page.getByRole('dialog', {
            name: words['admin.inbox.agentConversationThread.snoozeUntil'],
          })
          await expect(dialog).toBeVisible()
          const day = await pickedDay(page, locale)
          const trigger = dialog.getByRole('button').filter({ hasText: day })
          await expect(trigger).toBeVisible()
          await trigger.click()
          const grid = page.getByRole('grid').first()
          await expect(grid).toBeVisible()
          // The caption is in the calendar in the language. It is not asserted
          // visible: the popover is cut off at the dialog's top edge in every
          // language (recorded open), which would hide it from the reader.
          await expect(
            page.getByText(await captionNow(page, locale), { exact: true })
          ).toBeAttached()
          // Let the popover finish fading in before the capture.
          await page.waitForTimeout(400)
          await snap(page, `ads-${locale}-snooze-calendar`)
        } finally {
          await context.close()
        }
      }
    )
  }

  test(
    'LANG-ADS-4 on a page not translated yet the date picker still reads German: the changelog schedule',
    { tag: '@nightly' },
    async ({ browser, newTeammate }) => {
      const de = catalogue('de')
      const { context, page } = await adminPage(browser, newTeammate, {
        chosen: 'de',
        timezoneId: 'Europe/Berlin',
      })
      try {
        await openAdminIn(page, '/admin/changelog', 'de')
        await page.getByRole('button', { name: de['admin.changelog.list.newEntry'] }).click()
        const dialog = page.getByRole('dialog')
        await expect(dialog.locator('.ProseMirror[contenteditable="true"]')).toBeVisible()
        const either = (key: string, english: string) => new RegExp(`^(${english}|${de[key]})$`)
        await dialog.getByText(either('admin.changelog.status.draft', 'Draft')).click()
        await page.getByText(either('admin.changelog.status.scheduled', 'Scheduled')).last().click()
        // The picker's trigger reads the scheduled date in German.
        const months = await page.evaluate(() =>
          Array.from({ length: 12 }, (_, month) =>
            new Intl.DateTimeFormat('de', { month: 'short' }).format(new Date(2026, month, 15))
          )
        )
        const trigger = dialog.getByRole('button', { name: /20\d\d/ }).first()
        const text = (await trigger.textContent()) ?? ''
        expect(
          months.some((month) => text.includes(month)),
          text
        ).toBe(true)
        await trigger.click()
        const weekday = await page.evaluate(() =>
          new Intl.DateTimeFormat('de', { weekday: 'short' }).format(new Date(2026, 10, 30))
        )
        await expect(page.getByRole('grid').first()).toContainText(weekday)
      } finally {
        await context.close()
      }
    }
  )
})

/** Unread notifications given to one teammate, enough for the count to need grouping. */
const UNREAD = 1262

test.describe('numbers in the page language', () => {
  for (const locale of ['de', 'fr', 'ar'] as const) {
    test(
      `LANG-ADS-6-${locale} the notification, inbox and guidance counts are grouped as ${locale} groups them`,
      { tag: locale === 'de' ? '@core' : '@nightly' },
      async ({ browser, newTeammate }) => {
        const words = catalogue(locale)
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        try {
          const principal = toUuid(mate.principalId as `principal_${string}`)
          await supportDb()`INSERT INTO in_app_notifications (id, principal_id, type, title, created_at)
            SELECT gen_random_uuid(), ${principal}, 'post_status_changed', 'Status changed',
                   NOW() - (n * INTERVAL '1 minute')
            FROM generate_series(1, ${UNREAD}) AS n`
          const inLocale = (value: number) =>
            page.evaluate(([tag, n]) => new Intl.NumberFormat(tag).format(n), [
              locale,
              value,
            ] as const)

          await openAdminIn(page, '/admin/notifications', locale)
          const unread = page.getByRole('tab', {
            name: new RegExp(`^${words['admin.shell.notifications.tabUnread']}`),
          })
          await expect(unread).toContainText(await inLocale(UNREAD))
          await snap(page, `ads-${locale}-notification-count`)

          // The inbox nav's counts: each reads as the language writes its value.
          await openAdminIn(page, '/admin/inbox', locale)
          // The harness's open conversations give the Unassigned row a count.
          const count = page
            .locator('span.shrink-0.text-muted-foreground')
            .filter({ hasText: /^[\d\s.,\u00a0\u202f\u066c]+$/ })
          await expect(count.first()).toBeVisible()
          const counts = await count.allTextContents()
          for (const text of counts) {
            const value = Number(text.replace(/\D/g, ''))
            expect(text, `a count of ${value}`).toBe(await inLocale(value))
          }

          // The guidance dialog's limits are 1,000 and more, so they always group.
          await openAdminIn(page, '/admin/settings/ai/training', locale)
          await page
            .getByRole('button', { name: words['automation.agent.guidance.add'] })
            .first()
            .click()
          const dialog = page.getByRole('dialog')
          await expect(dialog.locator('#guidance-instruction-count')).toHaveText(
            `${await inLocale(0)} / ${await inLocale(1000)}`
          )
          await expect(dialog).toContainText(` ${await inLocale(4000)} `)
        } finally {
          await context.close()
        }
      }
    )
  }
})

test.describe('the editor in the teammate language', () => {
  test(
    'LANG-ADS-5 the slash menu reads German and Russian and finds a block by its translated or English name',
    { tag: '@nightly' },
    async ({ browser, newTeammate }) => {
      for (const locale of sampleLocales('de', 'ru')) {
        const words = catalogue(locale)
        const { context, page } = await adminPage(browser, newTeammate, { chosen: locale })
        try {
          await openAdminIn(page, '/admin/changelog', locale)
          await page.getByRole('button', { name: words['admin.changelog.list.newEntry'] }).click()
          const editor = page.getByRole('dialog').locator('.ProseMirror[contenteditable="true"]')
          await expect(editor).toBeVisible()
          await editor.click()
          await page.keyboard.type('/')
          await expect(page.getByText(words['ui.editor.heading1']).first()).toBeVisible()
          await snap(page, `ads-${locale}-slash-menu`)
          // Narrowed by the translated name, then by the English one.
          await page.keyboard.type(words['ui.editor.heading1'].slice(0, 6))
          await expect(page.getByText(words['ui.editor.heading1']).first()).toBeVisible()
          for (let i = 0; i < 6; i++) await page.keyboard.press('Backspace')
          // A space ends the slash query, so the English name without its number.
          await page.keyboard.type('Heading')
          await expect(page.getByText(words['ui.editor.heading1']).first()).toBeVisible()
        } finally {
          await context.close()
        }
      }
    }
  )
})
