import { expect, type Page } from '@playwright/test'

/** The setting each Launcher card tile saves, as it appears in the request. */
const SETTING: Record<string, string> = {
  Dot: 'announceOnLauncher',
  Card: 'announceOnLauncher',
  'Badge only': 'replyAlerts',
  Preview: 'replyAlerts',
  'Full message': 'replyAlerts',
}

/**
 * Pick a Launcher card tile (Replies or New updates) and wait for its save to
 * land. The tiles never lock while saving, so the save response is the
 * signal. Picking the tile already chosen saves nothing and returns at once.
 */
export async function pickTile(page: Page, name: string) {
  const tile = page.getByRole('radio', { name, exact: true })
  const already = (await tile.getAttribute('aria-checked')) === 'true'
  const saved = already
    ? null
    : page.waitForResponse(
        (r) =>
          r.url().includes('/_serverFn/') &&
          r.request().method() === 'POST' &&
          (r.request().postData() ?? '').includes(SETTING[name]),
        { timeout: 15_000 }
      )
  await tile.click()
  await expect(tile).toHaveAttribute('aria-checked', 'true')
  if (saved) expect((await saved).ok()).toBe(true)
}
