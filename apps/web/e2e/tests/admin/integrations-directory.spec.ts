import { expect, test } from '@playwright/test'
import { waitForHydration } from '../../utils/helpers'

const path = '/admin/settings/integrations'

for (const width of [1440, 390]) {
  test.describe(`Integrations directory at ${width}px`, () => {
    test.use({ viewport: { width, height: 650 } })

    test('finds status providers and keeps work filters on refresh', async ({ page }) => {
      await page.goto(path)
      const search = page.getByRole('searchbox', { name: 'Search apps or areas' })
      const tiles = page.locator('[data-settings-tile]')
      await waitForHydration(search)
      await search.fill('Status')
      await expect(tiles).toHaveCount(4)
      for (const name of ['Slack', 'Discord', 'Microsoft Teams', 'ntfy']) {
        await expect(tiles.getByText(name, { exact: true })).toBeVisible()
      }

      await search.fill('feedback')
      const work = page.getByRole('button', { name: 'Work tracking 11' })
      await work.click()
      await expect(tiles).toHaveCount(11)
      await page.reload()
      await expect(search).toHaveValue('feedback')
      await expect(work).toHaveAttribute('aria-pressed', 'true')
      await expect(tiles).toHaveCount(11)
    })

    test('restores the focused tile, scroll and filters on breadcrumb and browser back', async ({
      page,
    }) => {
      await page.goto(path)
      const search = page.getByRole('searchbox', { name: 'Search apps or areas' })
      const body = page.locator('[data-settings-page-body]')
      const viewport = page
        .locator('[data-slot="scroll-area-viewport"]')
        .filter({ has: body })
        .last()
      const scrollTop = () => viewport.evaluate((el) => el.scrollTop)
      // Webhook apps can open without platform OAuth credentials in the test workspace.
      const app = body.getByRole('link', { name: /n8n/ })
      await waitForHydration(search)
      await search.fill('feedback')
      await expect(body.locator('[data-settings-tile]')).toHaveCount(18)
      await app.scrollIntoViewIfNeeded()
      await app.focus()
      const before = await scrollTop()
      await app.press('Enter')
      await body.getByRole('link', { name: 'Integrations', exact: true }).click()
      await expect(app).toBeFocused()
      await expect(search).toHaveValue('feedback')
      await expect.poll(scrollTop).toBeCloseTo(before, 0)

      const automation = page.getByRole('button', { name: 'Automation 3' })
      await automation.click()
      await expect(automation).toHaveAttribute('aria-pressed', 'true')
      await app.press('Enter')
      await expect(body.getByRole('link', { name: 'Integrations', exact: true })).toBeVisible()
      await page.goBack()
      await expect(app).toBeFocused()
      await expect(search).toHaveValue('feedback')
      await expect(automation).toHaveAttribute('aria-pressed', 'true')
    })
  })
}
