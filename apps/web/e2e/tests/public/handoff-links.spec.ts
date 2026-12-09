/**
 * An expired or spent sign-in handoff link shows its own message, whatever
 * its returnTo holds. A returnTo the router re-encodes (a space, parentheses,
 * a `javascript:` value) used to crash the page to "Something went wrong"
 * once it hydrated.
 */
import { test, expect } from '@playwright/test'

const RETURN_TOS = ['%2Fok', '%2Fa%20b', '%2Fa(1)', 'javascript:alert(1)']

const PAGES = [
  { path: '/auth/open-handoff', heading: 'This sign-in link is no longer valid' },
  { path: '/auth/origin-transfer', heading: 'Session transfer expired' },
]

for (const { path, heading } of PAGES) {
  for (const returnTo of RETURN_TOS) {
    test(`${path} with returnTo=${returnTo} shows "${heading}"`, async ({ page, baseURL }) => {
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      page.on('console', (message) => {
        if (message.type() === 'error' && message.text().includes('createServerOnlyFn')) {
          errors.push(message.text())
        }
      })

      await page.goto(`${path}?ott=expired&returnTo=${returnTo}`)

      await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading)
      await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible()
      // Hydration has run and had its chance to reload the match.
      await page.waitForLoadState('networkidle')
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading)
      expect(new URL(page.url()).origin).toBe(new URL(baseURL!).origin)
      expect(errors).toEqual([])
    })
  }
}
