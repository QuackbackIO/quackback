import { test, expect, type Page, type Locator } from '@playwright/test'
import { waitForHydration } from '../../utils/helpers'
import { setWidgetSurfaces } from '../../utils/db-helpers'

/**
 * The Launcher card's New updates choice: Card shows the What's new card in
 * the preview's Update moment, Dot only marks the launcher, and the
 * changelog editor follows the choice (Card or Dot per entry under Card, a
 * read-only Dot row under Dot). Each test leaves the workspace on Dot.
 */
test.describe.configure({ mode: 'serial' })

async function openWidgetSettings(page: Page) {
  await page.goto('/admin/settings/widget')
  await waitForHydration(page.getByRole('radio', { name: 'Card' }))
}

/** Pick Dot or Card and wait for the save to land. */
async function chooseUpdates(page: Page, name: 'Dot' | 'Card') {
  const tile = page.getByRole('radio', { name })
  await tile.click()
  await expect(tile).toHaveAttribute('aria-checked', 'true')
  // The tiles are disabled while the save is in flight.
  await expect(tile).not.toHaveAttribute('data-disabled', '')
}

async function openCreateEntry(page: Page): Promise<Locator> {
  await page.goto('/admin/changelog')
  const dialog = page.getByRole('dialog', { name: 'Create changelog entry' })
  const button = page.getByRole('button', { name: /new entry/i })
  await waitForHydration(button)
  await expect(async () => {
    if (!(await dialog.isVisible())) await button.click({ timeout: 2_000 })
    await expect(dialog).toBeVisible({ timeout: 5_000 })
  }).toPass({ timeout: 20_000 })
  return dialog
}

test.describe('Widget settings launcher updates', () => {
  // New updates needs the Changelog tab on; a fresh seed may have it off.
  test.beforeAll(() => setWidgetSurfaces(true))

  test('Card shows the sample update above the launcher in the preview', async ({ page }) => {
    await openWidgetSettings(page)
    await chooseUpdates(page, 'Card')

    // The preview follows the pick: closed, with the update above the launcher.
    await expect(page.locator('iframe[src^="/widget"]')).toBeHidden()
    const card = page.locator('[data-quackback-whats-new]')
    await expect(card).toBeVisible()
    await expect(card).toContainText('Your next update')
    await expect(card).toContainText('2 new updates')

    // Saved: a reload keeps Card.
    await openWidgetSettings(page)
    await expect(page.getByRole('radio', { name: 'Card' })).toHaveAttribute('aria-checked', 'true')

    await chooseUpdates(page, 'Dot')
    await expect(page.locator('[data-quackback-whats-new]')).toBeHidden()
    await expect(page.getByRole('button', { name: 'Open help, new updates' })).toBeVisible()
  })

  test('the changelog editor follows Card and Dot', async ({ page }) => {
    await openWidgetSettings(page)
    // The editor offers the choice only while the widget shows on the site.
    const visible = page.locator('#widget-toggle')
    const wasVisible = (await visible.getAttribute('aria-checked')) === 'true'
    if (!wasVisible) {
      await visible.click()
      await expect(visible).toHaveAttribute('aria-checked', 'true')
      await expect(visible).toBeEnabled()
    }
    await chooseUpdates(page, 'Card')

    let dialog = await openCreateEntry(page)
    const choice = dialog.getByRole('radiogroup', { name: 'On the launcher' })
    await expect(choice.getByRole('radio', { name: 'Card' })).toHaveAttribute(
      'aria-checked',
      'true'
    )
    await expect(
      dialog.getByText('Shown above the launcher until opened or dismissed.')
    ).toBeVisible()
    await choice.getByRole('radio', { name: 'Dot' }).click()
    await expect(dialog.getByText('Marks the launcher, no card.')).toBeVisible()

    await openWidgetSettings(page)
    await chooseUpdates(page, 'Dot')

    dialog = await openCreateEntry(page)
    await expect(dialog.getByText('On the launcher')).toBeVisible()
    await expect(dialog.getByRole('radiogroup', { name: 'On the launcher' })).toHaveCount(0)
    await expect(
      dialog.locator('div:has(> div > span:text-is("On the launcher"))').getByText('Dot', {
        exact: true,
      })
    ).toBeVisible()

    if (!wasVisible) {
      await openWidgetSettings(page)
      await page.locator('#widget-toggle').click()
      await expect(page.locator('#widget-toggle')).toHaveAttribute('aria-checked', 'false')
    }
  })
})
