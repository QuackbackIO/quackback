import { test, expect } from '@playwright/test'

// The connected flow, with real event updates and board filters, runs
// against the local provider fake in platform/notification-routing.spec.ts.
test('Slack settings show the connection state and setup guide', async ({ page }) => {
  await page.goto('/admin/settings/integrations/slack')
  const guide = page.getByRole('link', { name: /learn how to set up Slack/i })
  await expect(guide).toHaveAttribute('href', /\/docs\/integrations\/slack$/)
  const connect = page.getByRole('heading', { name: 'Connect your Slack workspace' })
  const router = page.getByRole('region', { name: 'Notification channel routing' })
  await expect(connect.or(router)).toBeVisible()
  if (await connect.isVisible()) {
    await expect(router).toHaveCount(0)
    await expect(
      page.getByText('Authorize Quackback to post messages to your Slack workspace.')
    ).toBeVisible()
  } else {
    await expect(
      router.getByRole('button', { name: /add (your first )?channel/i }).first()
    ).toBeVisible()
  }
})
