import { test, expect, type Page } from '@playwright/test'
import { waitForHydration } from '../../utils/helpers'

// The first open loads the dialog and its strings, which a cold dev server compiles.
const FIRST_OPEN = { timeout: 15_000 }
const paletteScript = /\/search-palette-dialog(?:-[^/]+\.js|\.tsx)(?:\?|$)/

const searchRow = (page: Page) => page.getByRole('button', { name: 'Search', exact: true }).first()

test.describe('search', () => {
  test('the first shortcut can arrive while the search button is hydrating', async ({ page }) => {
    await page.addInitScript(() => {
      const shortcut = () => {
        const row = document.querySelector('[data-tour="search"]')
        if (!row || !Object.keys(row).some((key) => key.startsWith('__reactProps'))) {
          requestAnimationFrame(shortcut)
          return
        }
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true })
        )
      }
      requestAnimationFrame(shortcut)
    })
    await page.goto('/admin')
    await expect(page.getByRole('dialog').getByRole('combobox')).toBeFocused(FIRST_OPEN)
    await page.keyboard.press('Escape')
    await expect(searchRow(page)).toBeEnabled()
  })

  test('a delayed palette gives immediate feedback and Escape cancels the open', async ({
    page,
  }) => {
    const gate = Promise.withResolvers<void>()
    await page.route(paletteScript, async (route) => {
      await gate.promise
      return route.continue()
    })
    await page.goto('/admin')
    const button = searchRow(page)
    await button.click()
    const dialog = page.getByRole('dialog')
    try {
      await expect(dialog.getByRole('status')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await expect(button).toBeFocused()
      await page.keyboard.press('Control+k')
      await expect(dialog.getByRole('status')).toBeVisible()
      await page.keyboard.press('Control+k')
      await expect(dialog).toBeHidden()
      await expect(button).toBeFocused()
    } finally {
      gate.resolve()
    }
    await page.keyboard.press('Control+k')
    await expect(dialog.getByRole('combobox')).toBeFocused(FIRST_OPEN)
  })

  test('failed search download retries without replacing the page', async ({ page }) => {
    let requests = 0
    await page.route(paletteScript, (route) => {
      if (++requests === 1) return route.fulfill({ status: 503, body: 'Unavailable' })
      return route.continue()
    })
    await page.goto('/admin/feedback')
    const button = searchRow(page)
    await waitForHydration(button)
    await page.evaluate(() => (document.body.dataset.firstPage = 'yes'))
    await page.keyboard.press('Control+k')
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Retry' }).click({ timeout: 5000 })
    await expect(dialog.getByRole('combobox')).toBeFocused(FIRST_OPEN)
    await expect(page.locator('body')).toHaveAttribute('data-first-page', 'yes')
    expect(requests).toBe(2)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await page.keyboard.press('Control+k')
    await expect(dialog.getByRole('combobox')).toBeFocused()
    expect(requests).toBe(2)
  })

  test('a missing search asset offers a reload without navigating automatically', async ({
    page,
  }) => {
    await page.route(paletteScript, (route) => route.fulfill({ status: 404, body: 'Missing' }))
    await page.goto('/admin')
    const button = searchRow(page)
    await waitForHydration(button)
    await page.evaluate(() => (document.body.dataset.firstPage = 'yes'))
    await button.click()
    const dialog = page.getByRole('dialog')
    const reload = dialog.getByRole('button', { name: 'Reload' })
    await expect(reload).toBeVisible()
    await expect(page.locator('body')).toHaveAttribute('data-first-page', 'yes')
    await reload.click()
    await expect(page.locator('body')).not.toHaveAttribute('data-first-page', 'yes')
    await expect(searchRow(page)).toBeEnabled()
  })

  test('searches and navigates', async ({ page }) => {
    await page.goto('/admin')
    const trigger = searchRow(page)
    await waitForHydration(trigger)
    await page.keyboard.press('Control+k')
    const dialog = page.getByRole('dialog')
    const input = dialog.getByRole('combobox')
    await expect(input).toBeFocused(FIRST_OPEN)
    await input.fill('logo')
    const portal = dialog.getByRole('option', { name: 'Portal', exact: true })
    await expect(portal).toBeVisible()
    await expect(dialog.getByRole('option', { name: /Copilot/ })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(dialog).not.toBeVisible()
    await trigger.click()
    await expect(dialog.getByRole('combobox')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog).not.toBeVisible()
    await expect(trigger).toBeFocused()
    await trigger.click()
    await dialog.getByRole('combobox').fill('logo')
    await dialog.getByRole('option', { name: 'Portal', exact: true }).click()
    await expect(page).toHaveURL(/\/admin\/settings\/portal/)
  })

  test('the palette opens from a product page and navigates with the keyboard', async ({
    page,
  }) => {
    await page.goto('/admin/feedback')
    await waitForHydration(searchRow(page))
    await page.keyboard.press('Control+k')
    const dialog = page.getByRole('dialog')
    const input = dialog.getByRole('combobox')
    await expect(input).toBeFocused(FIRST_OPEN)
    await input.fill('tags')
    const tags = dialog.getByRole('option', { name: 'Tags', exact: true })
    await expect(tags).toBeVisible()
    // Since #901 the first row is "Search for …" and Enter there opens the
    // results page, so arrow down to Tags before pressing Enter.
    await expect(async () => {
      await input.press('ArrowDown')
      await expect(tags).toHaveAttribute('aria-selected', 'true', { timeout: 500 })
    }).toPass({ timeout: 5000 })
    await input.press('Enter')
    await expect(page).toHaveURL(/\/admin\/settings\/tags/)
    await expect(dialog).not.toBeVisible()
  })

  test('the tour ends on the sidebar Search row without leaving Home', async ({ page }) => {
    await page.goto('/admin')
    const help = page.getByRole('button', { name: 'Help', exact: true }).first()
    await waitForHydration(help)
    await expect(page.locator('[data-tour="search"]')).toHaveCount(1)
    await help.focus()
    await page.keyboard.press('ArrowDown')
    await page.getByRole('menuitem', { name: 'Replay the tour', exact: true }).focus()
    await page.keyboard.press('Enter')
    const coachmark = page.getByRole('dialog')
    await expect(coachmark).toBeFocused(FIRST_OPEN)
    for (let stop = 0; stop < 5; stop++) {
      if (await coachmark.getByText('Search.', { exact: true }).isVisible()) {
        await expect(page).toHaveURL(/\/admin\/?$/)
        await page.keyboard.press('Escape')
        await expect(coachmark).not.toBeVisible()
        return
      }
      await page.keyboard.press('ArrowRight')
      await expect(coachmark).toBeFocused()
    }
    throw new Error('The tour did not reach the Search row')
  })
})
