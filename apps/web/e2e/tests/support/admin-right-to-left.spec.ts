/**
 * Admin right to left (area ADM-RTL): with the page set right to left, the
 * admin mirrors. The rail moves to the right, a column header that sat on
 * the left moves to the right with its column, and chevrons that point to
 * the next page turn round. Left to right, the same page reads as before.
 *
 * The Members page reads in Arabic and right to left for this teammate; the
 * test sets the direction itself to compare both ways on the same page.
 *
 * Set E2E_GALLERY_DIR to also save a screenshot of each result there.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { catalogue } from '../../support/languages'

async function snap(page: Page, name: string): Promise<void> {
  const dir = process.env.E2E_GALLERY_DIR
  if (!dir) return
  mkdirSync(dir, { recursive: true })
  await page.screenshot({ path: join(dir, `${name}.png`) })
}

async function setDirection(page: Page, dir: 'ltr' | 'rtl'): Promise<void> {
  await page.evaluate((value) => {
    document.documentElement.dir = value
  }, dir)
}

/** The teammate chooses English, so every admin page reads left to right. */
async function readsEnglish(userId: string): Promise<void> {
  await supportDb()`UPDATE "user" SET preferred_language = 'en'
    WHERE id = ${toUuid(userId as `user_${string}`)}`
}

/** Where a box sits across the page: its left and right edges. */
async function edges(page: Page, selector: string): Promise<{ left: number; right: number }> {
  const box = await page.locator(selector).first().boundingBox()
  if (!box) throw new Error(`${selector} is not on the page`)
  return { left: box.x, right: box.x + box.width }
}

test.describe('admin mirrors right to left', () => {
  test(
    'ADM-RTL-1 an Arabic teammate: the rail, the Name column and the next chevrons mirror; left to right is unchanged',
    { tag: '@core' },
    async ({ browser, newTeammate }) => {
      const mate = await newTeammate({ roleKey: 'admin' })
      await supportDb()`UPDATE "user" SET preferred_language = 'ar'
        WHERE id = ${toUuid(mate.userId as `user_${string}`)}`
      const context = await browser.newContext({
        storageState: mate.storageState,
        viewport: { width: 1440, height: 900 },
      })
      try {
        const page = await context.newPage()
        await page.goto('/admin/settings/members')
        const header = page.getByRole('columnheader', {
          name: catalogue('ar')['admin.settings.workspace.membersTab.columnName'],
        })
        await expect(header).toBeVisible({ timeout: 20_000 })
        await setDirection(page, 'ltr')
        const width = page.viewportSize()!.width

        // Left to right: the rail on the left, the Name header at its cell's left.
        const rail = await edges(page, '[data-admin-rail]')
        expect(rail.left).toBeLessThan(width / 2)
        const cell = (await header.boundingBox())!
        const textLtr = await header.evaluate((node) => {
          const range = document.createRange()
          range.selectNodeContents(node)
          return range.getBoundingClientRect().left
        })
        expect(textLtr - cell.x).toBeLessThan(cell.width / 2)

        await setDirection(page, 'rtl')
        await snap(page, 'rtl-members')
        // The rail moves to the right.
        expect((await edges(page, '[data-admin-rail]')).right).toBeGreaterThan(width / 2)
        // The Name header follows its column to the right side of its cell.
        const rtlCell = (await header.boundingBox())!
        const textRtl = await header.evaluate((node) => {
          const range = document.createRange()
          range.selectNodeContents(node)
          return range.getBoundingClientRect().right
        })
        expect(rtlCell.x + rtlCell.width - textRtl).toBeLessThan(rtlCell.width / 2)

        // A chevron to the next page points the other way, on a page in
        // English (the teammate switched to English) so the forced direction
        // is the only one in play.
        await readsEnglish(mate.userId)
        await page.goto('/admin/settings/email')
        await setDirection(page, 'rtl')
        const chevron = page.locator('svg[class*="rtl:-scale-x-100"]').first()
        await expect(chevron).toBeAttached({ timeout: 20_000 })
        expect(await chevron.evaluate((node) => getComputedStyle(node).scale)).toBe('-1 1')
        await setDirection(page, 'ltr')
        expect(await chevron.evaluate((node) => getComputedStyle(node).scale)).toBe('none')
      } finally {
        await context.close()
      }
    }
  )

  test(
    'ADM-RTL-2 a switch keeps its thumb inside the track, on and off, in both directions',
    { tag: '@core' },
    async ({ browser, newTeammate }) => {
      const mate = await newTeammate({ roleKey: 'admin' })
      await supportDb()`UPDATE "user" SET preferred_language = 'ar'
        WHERE id = ${toUuid(mate.userId as `user_${string}`)}`
      const context = await browser.newContext({
        storageState: mate.storageState,
        viewport: { width: 1440, height: 900 },
      })
      /** Each switch's track and thumb edges, and whether it is on. */
      const switches = (page: Page) =>
        page.locator('[data-slot="switch"]').evaluateAll((nodes) =>
          nodes.map((node) => {
            const track = node.getBoundingClientRect()
            const thumb = node.firstElementChild!.getBoundingClientRect()
            return {
              on: node.hasAttribute('data-checked'),
              inside: thumb.left >= track.left - 0.5 && thumb.right <= track.right + 0.5,
              atEnd:
                getComputedStyle(node).direction === 'rtl'
                  ? track.left + track.width / 2 > thumb.left + thumb.width / 2
                  : track.left + track.width / 2 < thumb.left + thumb.width / 2,
            }
          })
        )
      try {
        const page = await context.newPage()
        // A page that is already right to left for an Arabic teammate.
        await page.goto('/admin/settings/copilot')
        await expect(page.locator('html')).toHaveAttribute('dir', 'rtl', { timeout: 20_000 })
        await expect(page.locator('[data-slot="switch"]').first()).toBeVisible({ timeout: 20_000 })
        // The thumb's move is animated; wait for it to settle.
        await page.waitForTimeout(400)
        await snap(page, 'rtl-switch-copilot')
        const rtl = await switches(page)
        expect(rtl.some(({ on }) => on)).toBe(true)
        for (const result of rtl)
          expect(result).toEqual({ ...result, inside: true, atEnd: result.on })

        // A page in English (the teammate switched to English) reads left to
        // right, then mirrored.
        await readsEnglish(mate.userId)
        await page.goto('/admin/settings/email')
        await expect(page.locator('html')).toHaveAttribute('dir', 'ltr', { timeout: 20_000 })
        await expect(page.locator('[data-slot="switch"]').first()).toBeVisible({ timeout: 20_000 })
        for (const dir of ['ltr', 'rtl'] as const) {
          await setDirection(page, dir)
          await page.waitForTimeout(400)
          await snap(page, `${dir}-switch-email`)
          const results = await switches(page)
          expect(results.some(({ on }) => on)).toBe(true)
          for (const result of results) {
            expect(result).toEqual({ ...result, inside: true, atEnd: result.on })
          }
        }
      } finally {
        await context.close()
      }
    }
  )
})
