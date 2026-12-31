import { test, expect } from '@playwright/test'

// The connected flow, with real event updates and board filters, runs
// against the local provider fake in platform/notification-routing.spec.ts.
test('Discord settings show the connection state and setup guide', async ({ page }) => {
  await page.goto('/admin/settings/integrations/discord')
  const guide = page.getByRole('link', { name: /learn how to set up Discord/i })
  await expect(guide).toHaveAttribute('href', /\/docs\/integrations\/discord$/)
  const connect = page.getByRole('heading', { name: 'Connect your Discord server' })
  const router = page.getByRole('region', { name: 'Notification channel routing' })
  await expect(connect.or(router)).toBeVisible()
  if (await connect.isVisible()) {
    await expect(router).toHaveCount(0)
    await expect(
      page.getByText('Click Connect Discord to add the Quackback bot to your Discord server.')
    ).toBeVisible()
  } else {
    await expect(
      router.getByRole('button', { name: /add (your first )?channel/i }).first()
    ).toBeVisible()
  }
})
