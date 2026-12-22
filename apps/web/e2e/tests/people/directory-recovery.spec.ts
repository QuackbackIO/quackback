import { test, expect } from '../../support/fixtures'
import { waitForHydration } from '../../utils/helpers'

test.describe('directory and profile in the admin', () => {
  test(
    'Try again reloads the Users directory after a temporary download failure',
    { tag: '@core' },
    async ({ asPerson }) => {
      const page = await asPerson('admin')
      await page.goto('/admin')
      const users = page
        .locator('aside[data-admin-rail]')
        .getByRole('link', { name: 'Users', exact: true })
      await waitForHydration(users)

      // The Users loader imports its query definitions on the first visit.
      let unavailable = true
      let requests = 0
      await page.route('**/assets/users-page-*.js', (route) => {
        requests++
        if (unavailable) {
          return route.fulfill({ status: 503, headers: { 'cache-control': 'no-store' } })
        }
        return route.continue()
      })
      await users.press('Enter')
      await expect(page.getByText('Failed to load users', { exact: true })).toBeVisible()
      expect(requests).toBeGreaterThan(0)

      const before = requests
      let reloaded = false
      page.on('request', (req) => {
        if (req.isNavigationRequest() && req.frame() === page.mainFrame()) reloaded = true
      })
      unavailable = false
      await page.getByRole('button', { name: 'Try again', exact: true }).click()
      await expect(page.getByText('All users', { exact: true }).first()).toBeVisible()
      await expect(page.getByText('Failed to load users', { exact: true })).toHaveCount(0)
      expect(requests).toBe(before + 1)
      expect(reloaded).toBe(false)
    }
  )
})
