/**
 * Admin right to left in Arabic, on the pages that really are Arabic (area
 * LANG-ADR), Languages plan phase 4: the layout mirrors with no page set by
 * hand, the arrow keys move the way the reader sees (tabs, a segmented
 * control, the calendar), direction icons turn, menus and popovers open on
 * the page side of the rail, and text that is left to right by nature (an
 * email address, a web address, code) stays left to right inside the Arabic.
 *
 * ADM-RTL-1 and ADM-RTL-2 (admin-right-to-left.spec.ts) cover the forced
 * mirror of English pages and the switches.
 */
import type { Locator, Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { catalogue, snap } from '../../support/languages'
import { composer, seedConversation } from '../../support/inbox'
import { mintCustomer } from '../../support/widget-portal'
import { clickUntilVisible } from '../../support/tickets'
import { clientIpFor } from '../../support/webhooks'
import { personContext, setPersonLanguage } from '../../support/languages-people'
import {
  LOCALIZED_ADMIN_PATHS,
  adminPage,
  expectNoSidewaysScroll,
  lineCounts,
  openAdminIn,
} from '../../support/languages-admin'

const ar = catalogue('ar')

const centre = async (locator: Locator) => {
  const box = (await locator.boundingBox())!
  return box.x + box.width / 2
}

const focusedText = (page: Page) => page.evaluate(() => document.activeElement?.textContent ?? '')

/** The x of a text's first and last characters as drawn. */
async function drawnEnds(locator: Locator): Promise<{ first: number; last: number }> {
  return locator.evaluate((node) => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    let first: Text | null = null
    let last: Text | null = null
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!(n.textContent ?? '').trim()) continue
      first ??= n as Text
      last = n as Text
    }
    const at = (t: Text, offset: number) => {
      const range = document.createRange()
      range.setStart(t, offset)
      range.setEnd(t, offset + 1)
      const rect = range.getBoundingClientRect()
      return rect.left + rect.width / 2
    }
    const lastText = last!.textContent!.trimEnd()
    return {
      first: at(first!, first!.textContent!.search(/\S/)),
      last: at(last!, lastText.length - 1),
    }
  })
}

/** Where a text's last character ends on screen. */
async function lastRight(locator: Locator): Promise<number> {
  return locator.evaluate((node) => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    let last: Text | null = null
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if ((n.textContent ?? '').trim()) last = n as Text
    }
    const text = last!.textContent!.trimEnd()
    const range = document.createRange()
    range.setStart(last!, text.length - 1)
    range.setEnd(last!, text.length)
    return range.getBoundingClientRect().right
  })
}

test.describe('the arrow keys follow the reader', () => {
  test(
    'LANG-ADR-1 tabs and a segmented control: Left goes to the item on the left',
    { tag: '@core' },
    async ({ browser, newTeammate }) => {
      const { context, page } = await adminPage(browser, newTeammate, { chosen: 'ar' })
      try {
        await openAdminIn(page, '/admin/notifications', 'ar')
        const tabs = page.getByRole('tab')
        await expect(tabs).toHaveCount(2)
        // Right to left the first tab is the rightmost.
        expect(await centre(tabs.nth(0))).toBeGreaterThan(await centre(tabs.nth(1)))
        await tabs.nth(0).focus()
        await page.keyboard.press('ArrowLeft')
        expect(await focusedText(page)).toBe(await tabs.nth(1).textContent())
        await page.keyboard.press('ArrowRight')
        expect(await focusedText(page)).toBe(await tabs.nth(0).textContent())

        // Quackback AI's tone: three tiles in a row.
        await openAdminIn(page, '/admin/settings/ai/setup', 'ar')
        const tones = page.getByRole('radiogroup', { name: ar['automation.agent.voice.tone'] })
        const radios = tones.getByRole('radio')
        await expect(radios).toHaveCount(3)
        expect(await centre(radios.nth(0))).toBeGreaterThan(await centre(radios.nth(1)))
        // Start from the first tile, whatever the workspace had chosen.
        await radios.nth(0).click()
        await expect(radios.nth(0)).toHaveAttribute('aria-checked', 'true')
        await radios.nth(0).focus()
        await page.keyboard.press('ArrowLeft')
        await expect(radios.nth(1)).toHaveAttribute('aria-checked', 'true')
        await page.keyboard.press('ArrowRight')
        await expect(radios.nth(0)).toHaveAttribute('aria-checked', 'true')
      } finally {
        await context.close()
      }
    }
  )

  test(
    'LANG-ADR-2 the snooze calendar: the week reads right to left, Left goes to the next day, the month arrows point outwards',
    { tag: '@nightly' },
    async ({ browser, newTeammate, marker }) => {
      const conversation = await seedConversation(marker)
      const { context, page } = await adminPage(browser, newTeammate, { chosen: 'ar' })
      try {
        // Mid-month, so the open month has days on both sides of the start day.
        await page.clock.setFixedTime(new Date('2026-11-16T10:00:00Z'))
        await openAdminIn(page, `/admin/inbox?i=${conversation.id}`, 'ar')
        await page
          .getByRole('button', { name: ar['admin.inbox.agentConversationThread.snooze'] })
          .first()
          .click()
        await page
          .getByRole('menu')
          .last()
          .getByRole('menuitem', { name: ar['admin.inbox.agentConversationThread.pickDateTime'] })
          .click()
        const dialog = page.getByRole('dialog', {
          name: ar['admin.inbox.agentConversationThread.snoozeUntil'],
        })
        await dialog
          .getByRole('button')
          .filter({ hasText: /\d|[٠-٩]/ })
          .first()
          .click()
        const grid = page.getByRole('grid').first()
        await expect(grid).toBeVisible()
        // The weekday row is hidden from screen readers (each day button names
        // its date), so it is found by its cells.
        const headers = grid.locator('thead th')
        // The week's first day is the rightmost column.
        expect(await centre(headers.nth(0))).toBeGreaterThan(await centre(headers.nth(6)))

        const days = grid.locator('button:not([disabled])')
        const start = days.nth(1)
        const label = await start.getAttribute('aria-label')
        await start.focus()
        await page.keyboard.press('ArrowLeft')
        const moved = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))
        expect(moved).toBe(await days.nth(2).getAttribute('aria-label'))
        expect(moved).not.toBe(label)

        // Previous month sits on the right and points right; next on the left, pointing left.
        const previous = page.getByRole('button', {
          name: ar['admin.shell.calendar.previousMonth'],
        })
        const next = page.getByRole('button', { name: ar['admin.shell.calendar.nextMonth'] })
        expect(await centre(previous)).toBeGreaterThan(await centre(next))
        const pointsRight = (button: Locator) =>
          button.locator('svg').evaluate((svg) => {
            const path = svg.querySelector('path')!.getAttribute('d') ?? ''
            const right = /m8\.25 4\.5 7\.5 7\.5-7\.5 7\.5/i.test(path)
            const mirrored = getComputedStyle(svg).scale === '-1 1'
            return right !== mirrored
          })
        expect(await pointsRight(previous)).toBe(true)
        expect(await pointsRight(next)).toBe(false)
        await page.waitForTimeout(400)
        await snap(page, 'adr-ar-snooze-calendar')
      } finally {
        await context.close()
      }
    }
  )
})

test.describe('text that stays left to right', () => {
  test(
    'LANG-ADR-3 an email address, a web address and code keep their own direction inside Arabic',
    { tag: '@core' },
    async ({ browser, newTeammate, marker }) => {
      const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: 'ar' })
      try {
        // The rail's account button: the English name ends beside the avatar
        // on the right, like every other rail label.
        await openAdminIn(page, '/admin/notifications', 'ar')
        const account = page.locator('[data-admin-rail]').getByRole('button', { name: mate.name })
        const railAvatar = (await account.locator('[data-slot="avatar"]').first().boundingBox())!
        const railGap = railAvatar.x - (await lastRight(account.getByText(mate.name)))
        expect(railGap, 'the rail name sits beside its avatar').toBeLessThanOrEqual(16)

        // The account menu: a long address is cut at its end, not its start,
        // and the name ends beside the avatar on the right.
        await account.click()
        const menu = page.getByRole('menu').last()
        const email = menu.getByText(mate.email)
        await expect(email).toBeVisible()
        expect(await email.evaluate((node) => getComputedStyle(node).direction)).toBe('ltr')
        const start = await email.evaluate((node) => {
          const range = document.createRange()
          range.setStart(node.firstChild!, 0)
          range.setEnd(node.firstChild!, 1)
          return range.getBoundingClientRect().left - node.getBoundingClientRect().left
        })
        expect(start, 'the address starts inside its box').toBeGreaterThanOrEqual(-1)
        const menuAvatar = (await menu.locator('[data-slot="avatar"]').first().boundingBox())!
        const menuGap = menuAvatar.x - (await lastRight(menu.getByText(mate.name, { exact: true })))
        expect(menuGap, 'the menu name sits beside its avatar').toBeLessThanOrEqual(16)
        await snap(page, 'adr-ar-account-menu-email')
        await page.keyboard.press('Escape')

        // A web address field: the trailing slash stays at the end.
        await openAdminIn(page, '/admin/settings/ai/actions', 'ar')
        await page.getByRole('button', { name: ar['automation.actions.newServer'] }).click()
        const url = page.getByPlaceholder('https://')
        await url.fill('https://acme.example/mcp/')
        expect(await url.evaluate((node) => getComputedStyle(node).direction)).toBe('ltr')
        await page.waitForTimeout(300)
        await snap(page, 'adr-ar-connector-url')
        await page.keyboard.press('Escape')

        // Code in the composer: a block and an inline span read left to right.
        const conversation = await seedConversation(marker)
        await openAdminIn(page, `/admin/inbox?i=${conversation.id}`, 'ar')
        const editor = composer(page)
        await editor.click()
        await page.keyboard.type('``` ')
        await page.keyboard.type('total = items.length;')
        const block = editor.locator('pre')
        await expect(block).toHaveText('total = items.length;')
        expect(await block.evaluate((node) => getComputedStyle(node).direction)).toBe('ltr')
        const ends = await drawnEnds(block)
        expect(ends.last).toBeGreaterThan(ends.first)

        await page.keyboard.press('Enter')
        await page.keyboard.press('Enter')
        await page.keyboard.press('Enter')
        await page.keyboard.type('شغّل `npm run build/` الآن')
        const inline = editor.locator('p code')
        await expect(inline).toHaveText('npm run build/')
        expect(await inline.evaluate((node) => getComputedStyle(node).direction)).toBe('ltr')
        const inlineEnds = await drawnEnds(inline)
        expect(inlineEnds.last).toBeGreaterThan(inlineEnds.first)
        await snap(page, 'adr-ar-composer-code')

        // An element that names its own direction keeps it (a pre holding
        // translated prose, as Show changes does).
        const directions = await page.evaluate(() => {
          const named = document.createElement('pre')
          named.dir = 'rtl'
          const plain = document.createElement('pre')
          document.body.append(named, plain)
          const result = [getComputedStyle(named).direction, getComputedStyle(plain).direction]
          named.remove()
          plain.remove()
          return result
        })
        expect(directions).toEqual(['rtl', 'ltr'])
      } finally {
        await context.close()
      }
    }
  )
})

test.describe('every Arabic page lays out right to left', () => {
  test(
    'LANG-ADR-4 the translated pages: the rail on the right, the notifications popover beside it, no sideways scroll, no label past two lines',
    { tag: '@nightly' },
    async ({ browser, newTeammate }) => {
      test.setTimeout(120_000)
      const { context, page } = await adminPage(browser, newTeammate, { chosen: 'ar' })
      try {
        // Plan & billing opens only with plan billing on; the billing spec reads it.
        for (const path of LOCALIZED_ADMIN_PATHS.filter((p) => p !== '/admin/settings/billing')) {
          await openAdminIn(page, path, 'ar')
          await page.waitForLoadState('networkidle')
          const rail = (await page.locator('[data-admin-rail]').first().boundingBox())!
          expect(rail.x + rail.width, path).toBeGreaterThan(page.viewportSize()!.width / 2)
          await expectNoSidewaysScroll(page)
          const long = (
            await lineCounts(
              page,
              '[data-admin-rail-item], nav a, th, [role="columnheader"], [role="tab"]'
            )
          ).filter(({ lines }) => lines > 2)
          expect(long, path).toEqual([])
          await snap(page, `adr-ar${path.replace(/\//g, '-')}`)
        }

        // The rail's notifications popover opens on the page side.
        await openAdminIn(page, '/admin/notifications', 'ar')
        await page
          .locator('[data-admin-rail]')
          .getByRole('button', { name: new RegExp(`^${ar['portal.notifications.title']}`) })
          .click()
        const popover = page.locator('[data-slot="popover-content"], [role="dialog"]').last()
        await expect(popover).toBeVisible()
        // Measured once its slide-in has finished.
        await page.waitForTimeout(400)
        const box = (await popover.boundingBox())!
        const rail = (await page.locator('[data-admin-rail]').first().boundingBox())!
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(rail.x + 1)
        await snap(page, 'adr-ar-notifications-popover')
      } finally {
        await context.close()
      }
    }
  )
})

test.describe('an email field with a written placeholder', () => {
  test(
    'LANG-ADR-5 an Arabic placeholder sits on the page side of an empty email field; the address reads left to right',
    { tag: '@nightly' },
    async ({ browser, marker }) => {
      const customer = await mintCustomer({ email: `${marker}@customers.example` })
      await setPersonLanguage(customer.userUuid, { chosen: 'ar' })
      // Its own address: "Change" sends a code, limited per address an hour.
      const context = await personContext(browser, customer, 'ar', {
        clientIp: clientIpFor(marker),
      })
      try {
        const page = await context.newPage()
        await page.goto('/settings/profile')
        await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
        const direction = (field: Locator) =>
          field.evaluate((node) => getComputedStyle(node).direction)

        // The current address (a value over an Arabic placeholder) reads left to right.
        const current = page.locator('input#email')
        await expect(current).toHaveValue(customer.email)
        expect(await direction(current)).toBe('ltr')

        const next = page.getByRole('textbox', { name: ar['portal.settings.email.newAddress'] })
        // The page is server-rendered: a click before hydration opens nothing.
        await clickUntilVisible(
          page.getByRole('button', { name: ar['portal.settings.email.change'], exact: true }),
          next
        )
        // Empty, its Arabic placeholder takes the page's direction...
        expect(await direction(next)).toBe('rtl')
        await snap(page, 'adr-ar-portal-email-placeholder')
        // ...and the address typed into it reads left to right.
        await next.fill('new.address@customers.example')
        expect(await direction(next)).toBe('ltr')
      } finally {
        await context.close()
      }
    }
  )
})
