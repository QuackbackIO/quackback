import { test, expect, type Page } from '@playwright/test'
import { waitForHydration } from '../../utils/helpers'
import { setSupportSurfaces, setThemeMode, setWidgetSurfaces } from '../../utils/db-helpers'

/**
 * The Widget settings preview follows what is being edited and has no state
 * controls of its own: the Launcher card's fields show their moment above the
 * real launcher, the cards that change the open widget open it, and the
 * preview's own launcher opens and closes it. The theme button shows only
 * for a theme with both modes.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each state.
 */
test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1680, height: 1000 }, colorScheme: 'dark' })

const GREETING = 'Need a hand? We usually reply in a few minutes.'

let previousThemeMode = 'none'
let previousGreeting = ''
let previousUpdates: 'Dot' | 'Card' = 'Dot'
let previousReplies = 'Preview'

const panel = (page: Page) => page.locator('iframe[src^="/widget"]')
const launcher = (page: Page) => page.getByRole('button', { name: /^(Open|Close) help/ })
const replyCard = (page: Page) => page.locator('[data-quackback-reply-preview]')
const updateCard = (page: Page) => page.locator('[data-quackback-whats-new]')
const greetingBubble = (page: Page) => page.getByText(GREETING, { exact: true })

/**
 * The open panel has rendered its Home content, not just its loading state.
 * Switching the theme reloads the frame, so wait on the frame for that theme.
 */
async function panelReady(page: Page) {
  const src = (await panel(page).getAttribute('src')) ?? ''
  // Match the loaded document's URL, not the element: a frame that is still
  // showing the previous theme's page must not count.
  await expect
    .poll(
      async () => {
        const frame = page.frames().find((f) => f.url().endsWith(src))
        if (!frame) return false
        return frame
          .getByText('How can we help?')
          .isVisible()
          .catch(() => false)
      },
      { timeout: 20_000 }
    )
    .toBe(true)
}

async function snap(page: Page, name: string) {
  const dir = process.env.E2E_GALLERY_DIR
  if (!dir) return
  // Let the launcher's entrance and card transitions settle.
  await page.waitForTimeout(600)
  await page.screenshot({ path: `${dir}/${name}.png` })
}

async function openWidgetSettings(page: Page) {
  await page.goto('/admin/settings/widget')
  await waitForHydration(page.getByRole('radio', { name: 'Card' }))
  await expect(launcher(page)).toBeVisible()
}

/** Pick a tile and wait for its save to land (tiles lock while saving). */
async function pickTile(page: Page, name: string) {
  const tile = page.getByRole('radio', { name, exact: true })
  await tile.click()
  await expect(tile).toHaveAttribute('aria-checked', 'true')
  await expect(tile).not.toHaveAttribute('data-disabled', '', { timeout: 15_000 })
}

async function setGreeting(page: Page, value: string) {
  const field = page.getByLabel('Launcher greeting')
  await field.fill(value)
  await field.blur()
  await expect(field).toBeEnabled()
}

test.describe('Widget settings preview', () => {
  test.beforeAll(() => {
    // Replies and New updates need Messages and the Changelog tab on.
    setWidgetSurfaces(true)
    setSupportSurfaces(true)
    previousThemeMode = setThemeMode('user')
  })

  test.afterAll(() => {
    setThemeMode(previousThemeMode as 'light' | 'dark' | 'user' | 'none')
  })

  test('records the settings it changes', async ({ page }) => {
    await openWidgetSettings(page)
    previousGreeting = await page.getByLabel('Launcher greeting').inputValue()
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

  test('starts open, with no state controls or caption', async ({ page }) => {
    await openWidgetSettings(page)
    await expect(page.getByText('Live preview')).toBeVisible()
    await expect(panel(page)).toBeVisible()
    for (const name of ['Open', 'Closed', 'Greeting', 'Reply', 'Update', 'Light', 'Dark']) {
      await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0)
    }
    await expect(page.getByText(/One shows at a time/)).toHaveCount(0)
    await expect(page.getByText(/Your theme is (light|dark) only/)).toHaveCount(0)
    await expect(
      page.getByText('Shows after a few seconds, not on phones. Leave blank for none.')
    ).toBeVisible()
    await panelReady(page)
    await snap(page, '01-initial-open')
  })

  test('the greeting field shows the greeting above the closed launcher', async ({ page }) => {
    await openWidgetSettings(page)
    await setGreeting(page, GREETING)
    await page.getByLabel('Launcher greeting').focus()
    await expect(panel(page)).toBeHidden()
    await expect(greetingBubble(page)).toBeVisible()
    await expect(replyCard(page)).toBeHidden()
    await snap(page, '02-greeting-closed')
  })

  test('each Replies tile shows its reply style', async ({ page }) => {
    await openWidgetSettings(page)

    await pickTile(page, 'Preview')
    await expect(panel(page)).toBeHidden()
    await expect(replyCard(page)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Open help, 1 unread' })).toBeVisible()
    await expect(greetingBubble(page)).toBeHidden()
    await snap(page, '03-reply-preview')

    await pickTile(page, 'Full message')
    await expect(replyCard(page)).toBeVisible()
    await expect(replyCard(page).locator('[data-reply-send]')).toBeVisible()
    await snap(page, '04-reply-full')

    await pickTile(page, 'Badge only')
    await expect(replyCard(page)).toBeHidden()
    await expect(page.getByRole('button', { name: 'Open help, 1 unread' })).toBeVisible()
    await snap(page, '05-reply-badge-only')
  })

  test('each New updates tile shows its update style', async ({ page }) => {
    await openWidgetSettings(page)

    await pickTile(page, 'Dot')
    await expect(panel(page)).toBeHidden()
    await expect(updateCard(page)).toBeHidden()
    await expect(page.getByRole('button', { name: 'Open help, new updates' })).toBeVisible()
    await snap(page, '06-update-dot')

    await pickTile(page, 'Card')
    await expect(updateCard(page)).toBeVisible()
    await expect(updateCard(page)).toContainText('Your next update')
    await expect(updateCard(page)).toContainText('2 new updates')
    await snap(page, '07-update-card')
  })

  test('picking the chosen tile again shows its card again after a dismissal', async ({ page }) => {
    await openWidgetSettings(page)
    await pickTile(page, 'Card')
    await expect(updateCard(page)).toBeVisible()
    await updateCard(page)
      .getByRole('button', { name: /dismiss/i })
      .click()
    await expect(updateCard(page)).toBeHidden()
    await page.getByRole('radio', { name: 'Card', exact: true }).click()
    await expect(updateCard(page)).toBeVisible()

    await pickTile(page, 'Preview')
    await expect(replyCard(page)).toBeVisible()
    await replyCard(page)
      .getByRole('button', { name: /dismiss/i })
      .click()
    await expect(replyCard(page)).toBeHidden()
    await page.getByRole('radio', { name: 'Preview', exact: true }).click()
    await expect(replyCard(page)).toBeVisible()
  })

  test('the Tabs and Home cards open the preview', async ({ page }) => {
    await openWidgetSettings(page)
    await page.getByLabel('Launcher greeting').focus()
    await expect(panel(page)).toBeHidden()

    await page.getByRole('heading', { name: 'Tabs', exact: true }).click()
    await expect(panel(page)).toBeVisible()
    await panelReady(page)
    await snap(page, '08-open-after-tabs-card')

    await page.getByLabel('Button label').focus()
    await expect(panel(page)).toBeHidden()
    await page.locator('#home-greeting').focus()
    await expect(panel(page)).toBeVisible()
  })

  test("the preview's launcher opens and closes it", async ({ page }) => {
    await openWidgetSettings(page)
    await expect(panel(page)).toBeVisible()
    await launcher(page).click()
    await expect(panel(page)).toBeHidden()
    await launcher(page).click()
    await expect(panel(page)).toBeVisible()
  })

  test('a theme with both modes offers the Dark preview button', async ({ page }) => {
    await openWidgetSettings(page)
    const toggle = page.getByRole('button', { name: 'Dark preview' })
    await expect(toggle).toBeVisible()
    const startedDark = (await toggle.getAttribute('aria-pressed')) === 'true'
    if (startedDark) await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect(panel(page)).toHaveAttribute('src', '/widget?theme=light')
    await panelReady(page)
    await snap(page, '09-theme-light')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect(panel(page)).toHaveAttribute('src', '/widget?theme=dark')
    await panelReady(page)
    await snap(page, '10-theme-dark')

    // The cards above the closed launcher follow the dark theme too.
    await page.getByRole('radio', { name: 'Card', exact: true }).click()
    await expect(panel(page)).toBeHidden()
    await expect(updateCard(page)).toBeVisible()
    await snap(page, '10b-theme-dark-update-card')
  })

  test('a light only theme has no theme button and previews light', async ({ page }) => {
    setThemeMode('light')
    try {
      await openWidgetSettings(page)
      await expect(page.getByRole('button', { name: 'Dark preview' })).toHaveCount(0)
      await expect(panel(page)).toHaveAttribute('src', '/widget?theme=light')
      await panelReady(page)
      await snap(page, '11-light-only-theme')
    } finally {
      setThemeMode('user')
    }
  })

  test('on a phone the preview header stays one line above the preview', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openWidgetSettings(page)
    const heading = page.getByText('Live preview')
    const toggle = page.getByRole('button', { name: 'Dark preview' })
    await heading.scrollIntoViewIfNeeded()
    const [h, t] = [await heading.boundingBox(), await toggle.boundingBox()]
    expect(h && t && Math.abs(h.y + h.height / 2 - (t.y + t.height / 2)) < 8).toBe(true)
    if (process.env.E2E_GALLERY_DIR) {
      await page.waitForTimeout(600)
      await page.screenshot({ path: `${process.env.E2E_GALLERY_DIR}/12-phone-width.png` })
    }
  })

  test('puts back the settings it changed', async ({ page }) => {
    await openWidgetSettings(page)
    await setGreeting(page, previousGreeting)
    await pickTile(page, previousReplies)
    await pickTile(page, previousUpdates)
  })
})
