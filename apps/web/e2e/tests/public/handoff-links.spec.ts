/**
 * An expired or spent sign-in handoff link shows its own message, whatever
 * its returnTo holds. A returnTo the router re-encodes (a space, parentheses,
 * a `javascript:` value) used to crash the page to "Something went wrong"
 * once it hydrated. So did coming Back to it after signing in, which reloads
 * every cached page in the browser.
 */
import { test, expect, type Page } from '@playwright/test'
import { clearSigninRateLimit } from '../../utils/db-helpers'

const RETURN_TOS = ['%2Fok', '%2Fa%20b', '%2Fa(1)', 'javascript:alert(1)']

const PAGES = [
  { path: '/auth/open-handoff', heading: 'This sign-in link is no longer valid' },
  { path: '/auth/origin-transfer', heading: 'Session transfer expired' },
]

/** Page errors, plus the console error a server-only call logs in the browser. */
function collectErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error' && message.text().includes('createServerOnlyFn')) {
      errors.push(message.text())
    }
  })
  return errors
}

for (const { path, heading } of PAGES) {
  for (const returnTo of RETURN_TOS) {
    test(
      `${path} with returnTo=${returnTo} shows "${heading}"`,
      { tag: '@smoke' },
      async ({ page, baseURL }) => {
        const errors = collectErrors(page)

        await page.goto(`${path}?ott=expired&returnTo=${returnTo}`)

        await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading)
        await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible()
        // Hydration has run and had its chance to reload the match.
        await page.waitForLoadState('networkidle')
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading)
        expect(new URL(page.url()).origin).toBe(new URL(baseURL!).origin)
        expect(errors).toEqual([])
      }
    )
  }
}

test.describe('signing in from an expired handoff link, then going Back', () => {
  test.describe.configure({ mode: 'serial' })
  test.beforeAll(() => {
    // Both tests sign in demo@example.com, and the per-address limiter allows only a few.
    clearSigninRateLimit()
  })

  for (const { path, heading } of PAGES) {
    test(`${path} shows "${heading}" again`, { tag: '@smoke' }, async ({ page }) => {
      const errors = collectErrors(page)

      await page.goto(`${path}?ott=expired&returnTo=%2Fok`)
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading)
      await page.waitForLoadState('networkidle')

      await page.getByRole('link', { name: 'Sign in' }).click()
      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible({ timeout: 10000 })
      await dialog.getByLabel('Email').fill('demo@example.com')
      await dialog.getByRole('button', { name: /continue/i }).click()
      await dialog.getByLabel(/^password$/i).fill('password')
      await dialog.getByRole('button', { name: /^sign in$/i }).click()
      await expect(dialog).toBeHidden({ timeout: 15000 })

      // Back through the sign-in landing to the handoff page.
      for (let step = 0; step < 3 && new URL(page.url()).pathname !== path; step++) {
        await page.goBack()
      }
      expect(new URL(page.url()).pathname).toBe(path)
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading)
      await page.waitForLoadState('networkidle')
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading)
      expect(errors).toEqual([])
    })
  }
})
