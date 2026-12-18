/**
 * Module pages and the Notifications page point at Settings › Email.
 *
 * Journeys:
 * - EML-LINKS-1 (@core) "All emails >" on the Changelog email card lands on
 *   Settings › Email (Emails tab) with the Changelog group in view.
 * - EML-LINKS-2 (@nightly) the admin Notifications page says these are the
 *   teammate's own and links to Settings › Email, and keeps Pause all email.
 * - EML-LINKS-3 (@nightly) a customer's preferences page has no such link and
 *   keeps Pause all email.
 */
import { test, expect } from '../../support/fixtures'
import { portalCustomer } from '../../product/feedback-portal'
import { waitForHydration } from '../../utils/helpers'

test.describe.configure({ timeout: 90_000 })

test(
  'EML-LINKS-1 All emails on the Changelog card lands on the Changelog group of the Emails tab',
  { tag: '@core' },
  async ({ asPerson }) => {
    const admin = await asPerson('admin')
    await admin.goto('/admin/settings/changelog')
    const link = admin.getByRole('link', { name: /All emails/ })
    await waitForHydration(link)
    await expect(admin.getByRole('switch', { name: 'Send changelog emails' })).toBeVisible()

    await link.click()
    await expect(admin).toHaveURL(/\/admin\/settings\/email\?tab=emails#group-changelog$/)
    const group = admin.locator('#group-changelog')
    await expect(group.getByRole('heading', { name: 'Changelog', exact: true })).toBeInViewport()
  }
)

test(
  'EML-LINKS-2 the admin Notifications page says these are your own and links to Settings › Email',
  { tag: '@nightly' },
  async ({ asPerson }) => {
    const admin = await asPerson('admin')
    await admin.goto('/admin/settings/notifications')
    const intro = admin.getByTestId('notifications-intro')
    await expect(intro).toContainText('These are your own notifications.')
    await expect(admin.getByRole('switch', { name: 'Pause all email notifications' })).toBeVisible()
    await waitForHydration(intro.getByRole('link', { name: 'Settings › Email' }))
    await intro.getByRole('link', { name: 'Settings › Email' }).click()
    await expect(admin).toHaveURL(/\/admin\/settings\/email\?tab=emails/)
  }
)

test(
  'EML-LINKS-3 the customer preferences page has no link to Settings › Email',
  { tag: '@nightly' },
  async ({ browser, marker }) => {
    const customer = await portalCustomer(browser, marker)
    const page = customer.page
    await page.goto('/settings/preferences')
    await expect(page.getByRole('switch', { name: 'Pause all email notifications' })).toBeVisible()
    await expect(page.getByText('These are your own notifications.')).toHaveCount(0)
    await expect(page.getByRole('link', { name: /Settings › Email/ })).toHaveCount(0)
  }
)
