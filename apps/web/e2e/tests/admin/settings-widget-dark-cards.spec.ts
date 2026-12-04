import { test, expect, type Locator, type Page } from '@playwright/test'
import { waitForHydration } from '../../utils/helpers'
import { setSupportSurfaces, setThemeMode, setWidgetSurfaces } from '../../utils/db-helpers'

/**
 * The cards above the launcher in the Widget settings preview follow its
 * theme: dark cards in the dark preview, the white cards in light. The reply
 * preview is one card: the author's avatar and name with the dismiss, the
 * reply, then the reply field under a hairline.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each state.
 */
test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1680, height: 1000 }, colorScheme: 'dark' })

const WHITE = 'rgb(255, 255, 255)'

let previousThemeMode = 'none'
let previousUpdates: 'Dot' | 'Card' = 'Dot'
let previousReplies = 'Preview'

const replyCard = (page: Page) => page.locator('[data-quackback-reply-preview]')
const updateCard = (page: Page) => page.locator('[data-quackback-whats-new]')
// "Dark preview" since the preview lost its state controls, "Dark" before.
const darkButton = (page: Page) => page.getByRole('button', { name: /^Dark( preview)?$/ })
const lightButton = (page: Page) => page.getByRole('button', { name: 'Light', exact: true })

const background = (el: Locator) => el.evaluate((n) => getComputedStyle(n).backgroundColor)

async function snap(page: Page, name: string) {
  const dir = process.env.E2E_GALLERY_DIR
  if (!dir) return
  // Let the card's entrance settle.
  await page.waitForTimeout(600)
  await page.screenshot({ path: `${dir}/${name}.png` })
}

async function openWidgetSettings(page: Page) {
  await page.goto('/admin/settings/widget')
  await waitForHydration(page.getByRole('radio', { name: 'Card' }))
  await expect(page.getByRole('button', { name: /^(Open|Close) help/ })).toBeVisible()
}

/** Pick a tile and wait for its save to land (tiles lock while saving). */
async function pickTile(page: Page, name: string) {
  const tile = page.getByRole('radio', { name, exact: true })
  await tile.click()
  await expect(tile).toHaveAttribute('aria-checked', 'true')
  await expect(tile).not.toHaveAttribute('data-disabled', '', { timeout: 15_000 })
}

/** Put the preview in dark or light, whichever control this page has. */
async function previewTheme(page: Page, mode: 'dark' | 'light') {
  const dark = darkButton(page)
  const pressed = (await dark.getAttribute('aria-pressed')) === 'true'
  if (mode === 'dark' && !pressed) await dark.click()
  if (mode === 'light' && pressed) {
    if ((await lightButton(page).count()) > 0) await lightButton(page).click()
    else await dark.click()
  }
  await expect(dark).toHaveAttribute('aria-pressed', mode === 'dark' ? 'true' : 'false')
}

test.describe('Widget settings preview: dark cards', () => {
  test.beforeAll(() => {
    // Replies and New updates need Messages and the Changelog tab on; the
    // theme needs both modes for the preview to offer dark.
    setWidgetSurfaces(true)
    setSupportSurfaces(true)
    previousThemeMode = setThemeMode('user')
  })

  test.afterAll(() => {
    setThemeMode(previousThemeMode as 'light' | 'dark' | 'user' | 'none')
  })

  test('records the settings it changes', async ({ page }) => {
    await openWidgetSettings(page)
    previousUpdates =
      (await page.getByRole('radio', { name: 'Card' }).getAttribute('aria-checked')) === 'true'
        ? 'Card'
        : 'Dot'
    for (const name of ['Badge only', 'Preview', 'Full message']) {
      if (
        (await page.getByRole('radio', { name, exact: true }).getAttribute('aria-checked')) ===
        'true'
      )
        previousReplies = name
    }
  })

  test('the reply preview is one card, dark in the dark preview and white in light', async ({
    page,
  }) => {
    await openWidgetSettings(page)
    await previewTheme(page, 'dark')

    await pickTile(page, 'Preview')
    const card = replyCard(page)
    await expect(card).toBeVisible()
    await expect(card).toContainText('Alex from')
    // One card: the header row holds the dismiss, the footer the reply field.
    await expect(card.locator('[data-reply-head] button')).toHaveCount(1)
    await expect(card.locator('[data-reply-footer] [data-reply-field]')).toBeVisible()
    await expect(card.locator('[data-reply-field]')).toContainText('Reply to Alex')
    expect(await background(card)).not.toBe(WHITE)
    await snap(page, 'admin-dark-reply-preview')

    await pickTile(page, 'Full message')
    await expect(card).toBeVisible()
    expect(await background(card)).not.toBe(WHITE)
    await snap(page, 'admin-dark-reply-full')

    await previewTheme(page, 'light')
    await pickTile(page, 'Full message')
    await expect(card).toBeVisible()
    expect(await background(card)).toBe(WHITE)
    await snap(page, 'admin-light-reply-full')

    await pickTile(page, 'Preview')
    await expect(card).toBeVisible()
    expect(await background(card)).toBe(WHITE)
    await snap(page, 'admin-light-reply-preview')
  })

  test('the update card is dark in the dark preview', async ({ page }) => {
    await openWidgetSettings(page)
    await previewTheme(page, 'dark')
    await pickTile(page, 'Card')
    const card = updateCard(page)
    await expect(card).toBeVisible()
    expect(await background(card)).not.toBe(WHITE)
    await snap(page, 'admin-dark-update-card')

    await previewTheme(page, 'light')
    await pickTile(page, 'Card')
    await expect(card).toBeVisible()
    expect(await background(card)).toBe(WHITE)
  })

  test('puts the settings back', async ({ page }) => {
    await openWidgetSettings(page)
    await pickTile(page, previousReplies)
    await pickTile(page, previousUpdates)
  })
})
