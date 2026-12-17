import type { Page } from '@playwright/test'
import { toUuid } from '@quackback/ids'
import {
  test,
  expect,
  openConversation,
  composer,
  type SeededConversation,
} from '../../support/inbox'
import { setPersonLanguage } from '../../support/languages-people'

// Exercise the production locale chunk as an inbox teammate with a translated page.
async function attachFile(page: Page, conversation: SeededConversation, marker: string) {
  await openConversation(page, conversation.id, conversation.messages[0])
  await expect(page.locator('html')).toHaveAttribute('lang', 'de')

  const name = `sample-${marker}.txt`
  const content = `Attachment ${marker}`
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({
      name,
      mimeType: 'text/plain',
      buffer: Buffer.from(content),
    })
  const opener = page.getByRole('button', { name: `${name} öffnen` })
  await expect(opener).toBeVisible()
  await composer(page).fill(marker)
  return { name, opener, content }
}

test(
  'INB-34c a German teammate can dismiss a failed preview even when translations stall',
  { tag: '@nightly' },
  async ({ teammate, seed, marker }) => {
    const { page, mate } = await teammate()
    await setPersonLanguage(toUuid(mate.userId), { chosen: 'de' })
    const conversation = await seed()
    const viewer = /\/assets\/file-viewer-[^/]+\.js$/
    const language = /\/assets\/de-[^/]+\.js$/
    let release!: () => void
    const hold = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route(language, async (route) => {
      await hold
      await route.continue()
    })
    const { name, opener, content } = await attachFile(page, conversation, marker)
    await page.route(viewer, (route) => route.fulfill({ status: 520, body: '' }))
    try {
      await opener.click()
      const dialog = page.getByRole('dialog').filter({ hasText: name })
      await expect(dialog.getByRole('button', { name: 'Erneut versuchen' })).toBeVisible({
        timeout: 10000,
      })
      await expect(dialog.getByRole('alert')).toHaveText('Diese Datei kann nicht angezeigt werden')
      await dialog.getByRole('button', { name: 'Schließen' }).click()
      await expect(opener).toBeFocused()
      await expect(composer(page)).toHaveText(marker)
    } finally {
      release()
    }
    await page.unroute(viewer)
    await opener.click()
    await expect(page.getByText(content, { exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(opener).toBeFocused()
  }
)

test(
  'INB-34d reopening a preview retries a missing German catalogue',
  { tag: '@nightly' },
  async ({ teammate, seed, marker }) => {
    const { page, mate } = await teammate()
    await setPersonLanguage(toUuid(mate.userId), { chosen: 'de' })
    const conversation = await seed()
    let fail = true
    let requests = 0
    await page.route(/\/assets\/de-[^/]+\.js$/, (route) => {
      requests++
      return fail ? route.fulfill({ status: 520, body: '' }) : route.continue()
    })
    const { name, opener, content } = await attachFile(page, conversation, marker)
    const dialog = page.getByRole('dialog').filter({ hasText: name })
    await opener.click()
    await expect(page.getByText(content, { exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeVisible()
    expect(requests).toBeGreaterThan(0)
    const failed = requests
    await page.keyboard.press('Escape')
    await expect(opener).toBeFocused()
    fail = false
    await opener.click()
    await expect(page.getByText(content, { exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Schließen', exact: true })).toBeVisible({
      timeout: 10000,
    })
    expect(requests).toBeGreaterThan(failed)
    await page.keyboard.press('Escape')
    await expect(opener).toBeFocused()
    await expect(composer(page)).toHaveText(marker)
  }
)
