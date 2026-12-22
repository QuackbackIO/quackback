import { test, expect } from '../../support/fixtures'
import { mintCustomer } from '../../support/widget-portal'
import { waitForHydration } from '../../utils/helpers'

test(
  'Try again opens the selected profile after an interrupted download',
  { tag: '@core' },
  async ({ asPerson, marker }) => {
    const person = await mintCustomer({
      email: `${marker}-profile@customers.example`,
      name: `Person ${marker}`,
    })
    const page = await asPerson('admin')
    await page.goto(`/admin/users?search=${encodeURIComponent(marker)}`)
    const row = page.getByRole('heading', { name: person.name, level: 3, exact: true })
    await waitForHydration(row)

    let unavailable = true
    let requests = 0
    await page.route('**/assets/user-detail-*.js', (route) => {
      requests++
      if (unavailable) {
        return route.fulfill({ status: 503, headers: { 'cache-control': 'no-store' } })
      }
      return route.continue()
    })

    await row.click()
    await expect(page.getByText('Failed to load users', { exact: true })).toBeVisible()
    expect(requests).toBe(1)
    let reloaded = false
    page.on('request', (req) => {
      if (req.isNavigationRequest() && req.frame() === page.mainFrame()) reloaded = true
    })
    unavailable = false
    await page.getByRole('button', { name: 'Try again', exact: true }).click()
    await expect(page.getByRole('link', { name: 'View public profile' })).toHaveAttribute(
      'href',
      `/u/${person.principalId}`
    )
    expect(requests).toBe(2)
    expect(reloaded).toBe(false)

    await page.getByText('Back to users', { exact: true }).click()
    await expect(row).toBeVisible()
    expect(new URL(page.url()).searchParams.get('search')).toBe(marker)
  }
)
