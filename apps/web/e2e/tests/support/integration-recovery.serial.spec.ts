import { test, expect } from '../../support/fixtures'
import { removeIntegration, seedIntegration } from '../../product/integrations'

for (const part of ['config', 'connection-actions']) {
  test(
    `INT-RETRY-${part} Try again loads Linear ${part} once per click without reloading the page`,
    { tag: '@core' },
    async ({ asPerson }) => {
      const page = await asPerson('admin')
      const tracker = await seedIntegration('linear', { channelId: 'team-retry' })
      try {
        const chunk = new RegExp(`/assets/linear-${part}-[\\w-]+\\.js(?:\\?.*)?$`)
        let offline = true
        let requests = 0
        await page.route(chunk, (route) => {
          requests++
          if (offline)
            return route.fulfill({ status: 503, headers: { 'cache-control': 'no-store' } })
          return route.continue()
        })

        await page.goto('/admin/settings/integrations/linear')
        const retry = page.getByRole('button', { name: 'Try again', exact: true })
        await expect(retry).toBeVisible()
        expect(requests).toBe(1)

        let reloaded = false
        page.on('request', (request) => {
          if (request.isNavigationRequest() && request.frame() === page.mainFrame()) reloaded = true
        })

        // The file is still unavailable on the first retry. Wait for that error
        // before reconnecting so a render loop cannot hide a failed retry.
        await Promise.all([
          page.waitForResponse((r) => chunk.test(r.url()) && r.status() === 503, {
            timeout: 10_000,
          }),
          retry.click(),
        ])
        await expect(retry).toBeVisible()
        expect(requests).toBe(2)

        offline = false
        await Promise.all([
          page.waitForResponse((r) => chunk.test(r.url()) && r.ok(), { timeout: 10_000 }),
          retry.click(),
        ])
        await page.getByRole('button', { name: 'Connection settings', exact: true }).click()
        await expect(page.getByText('Integration enabled', { exact: true })).toBeVisible()
        await page.getByRole('button', { name: 'Disconnect', exact: true }).click()
        await expect(
          page.getByRole('heading', { name: 'Disconnect Linear?', exact: true })
        ).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(retry).toHaveCount(0)
        expect(requests).toBe(3)
        expect(reloaded).toBe(false)
      } finally {
        await removeIntegration(tracker)
      }
    }
  )
}
