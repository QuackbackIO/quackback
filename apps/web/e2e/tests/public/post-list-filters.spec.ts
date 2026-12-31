import { test, expect, type Page } from '@playwright/test'
import { serverFnId } from '../../support/server-fns'
import { waitForHydration } from '../../utils/helpers'

async function whileFeedIsLoading(page: Page, check: () => Promise<void>) {
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  // Start intercepting before navigation so a preload cannot win the race.
  let requested = false
  await page.route((url) => {
    if (!url.pathname.startsWith('/_serverFn/')) return false
    const id = url.pathname.slice('/_serverFn/'.length)
    // Production hashes function names. Vite sends a base64url JSON descriptor.
    if (/^[0-9a-f_]+$/.test(id)) return id === serverFnId('fetchPortalData')
    return Buffer.from(id, 'base64url').toString('utf8').includes('fetchPortalData_createServerFn_handler')
  }, async (route) => {
    requested = true
    await held
    await route.continue()
  })
  try {
    await page.goto('/changelog', { waitUntil: 'domcontentloaded' })
    const feedback = page.getByRole('link', { name: 'Feedback' }).first()
    await waitForHydration(feedback)
    await feedback.click()
    await expect.poll(() => requested).toBe(true)
    await expect(page.getByTestId('portal-feed-skeleton')).toBeVisible()
    await check()
  } finally {
    release()
  }
}

test.describe('Public Post List — chip filters', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    await page.waitForLoadState('networkidle')
  })

  test('shows no status chip at the default scope', async ({ page }) => {
    await expect(page.getByRole('region', { name: 'Active filters' })).toHaveCount(0)
  })

  test('More filters → 10+ votes filters posts and adds a chip', async ({ page }) => {
    await page.getByRole('button', { name: /^more filters$/i }).click()
    await page.getByRole('button', { name: '10+', exact: true }).click()

    await expect(page).toHaveURL(/[?&]minVotes=10/, { timeout: 5000 })
    await expect(page.getByText(/min votes:/i)).toBeVisible()
  })

  test('a chip opens its pills to change the filter in place', async ({ page }) => {
    await page.goto(`/?status=${encodeURIComponent(JSON.stringify(['open']))}`)
    await page.waitForLoadState('networkidle')
    const chips = page.getByRole('region', { name: 'Active filters' })
    await chips.getByRole('button', { name: /^Status:/ }).click()
    const editor = page.getByRole('dialog', { name: 'Status' })
    await editor.getByRole('button', { name: /^Planned/ }).click()

    await expect(page).toHaveURL(/planned/, { timeout: 5000 })
    await expect(editor).toBeVisible()
    await expect(editor.getByRole('button', { name: /^Planned/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
  })

  test('while the feed loads, the compose card, sorting and search are already there', async ({
    page,
  }) => {
    await whileFeedIsLoading(page, async () => {
      await expect(page.getByPlaceholder("What's on your mind?")).toBeVisible()
      await expect(page.getByRole('searchbox', { name: 'Search posts' })).toBeVisible()
      await page.getByRole('button', { name: 'Top', exact: true }).click()
      await expect(page).toHaveURL(/[?&]sort=top/)
      await expect(page.getByRole('button', { name: 'All boards' })).toHaveAttribute(
        'aria-pressed',
        'true'
      )
    })
    await expect(page.locator('[data-post-id]').first()).toBeVisible()
    await expect(page.getByTestId('portal-feed-skeleton')).toHaveCount(0)
  })

  test('what is typed while the feed loads carries into the loaded feed', async ({ page }) => {
    await whileFeedIsLoading(page, async () => {
      await page.getByRole('searchbox', { name: 'Search posts' }).fill('zap')
      await page.getByPlaceholder("What's on your mind?").fill('Dark mode')
    })

    await expect(page).toHaveURL(/[?&]search=zap/, { timeout: 5000 })
    await expect(page.getByRole('searchbox', { name: 'Search posts' })).toHaveValue('zap')
    await expect(page.getByPlaceholder("What's on your mind?")).toHaveValue('Dark mode')
  })

  test('Clear all wipes filters', async ({ page }) => {
    await page.getByRole('button', { name: /^more filters$/i }).click()
    await page.getByRole('button', { name: '10+', exact: true }).click()
    await expect(page).toHaveURL(/[?&]minVotes=10/, { timeout: 5000 })
    await page.getByRole('button', { name: '7 days', exact: true }).click()
    await expect(page).toHaveURL(/[?&]dateFrom=/, { timeout: 5000 })

    await page.getByRole('button', { name: /clear all/i }).click()

    await expect(page).not.toHaveURL(/minVotes/)
    await expect(page).not.toHaveURL(/dateFrom/)
    await expect(page.getByRole('region', { name: 'Active filters' })).toHaveCount(0)
  })

  test('search finds a complete post that the default view hides', async ({ page }) => {
    // The route reads status as a JSON array, the way the app writes it.
    await page.goto(`/?status=${encodeURIComponent(JSON.stringify(['complete']))}`)
    const firstTitle = page.locator('[data-post-id] h3').first()
    await expect(firstTitle).toBeVisible()
    const title = (await firstTitle.innerText()).trim()

    await page.goto('/')
    await page.waitForLoadState('networkidle')
    await page.getByRole('searchbox', { name: 'Search posts' }).fill(title)

    await expect(page).toHaveURL(/[?&]search=/, { timeout: 5000 })
    await expect(page.getByRole('link', { name: title, exact: true })).toBeVisible()
    // Search looks past the default scope without any status picked.
    await expect(
      page
        .getByRole('group', { name: 'Status', exact: true })
        .getByRole('button', { name: /^Complete/ })
    ).toHaveAttribute('aria-pressed', 'false')
  })
})
