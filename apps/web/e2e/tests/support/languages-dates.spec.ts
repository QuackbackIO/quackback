/**
 * Dates read in Gregorian years with Latin digits in every language, the
 * same on the server (Bun) and in the browser once the page hydrates (area
 * LANG-TOOL). Without the pin, Thai dates count Buddhist years (2569 for
 * 2026), and runtimes disagree on some languages' digits.
 *
 * Language tooling, PR 4b.
 */
import type { Browser } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { SUPPORTED_LOCALES } from '../../../src/lib/shared/i18n'
import { LANGUAGES } from '../../../src/lib/shared/languages'
import { waitForHydration } from '../../utils/helpers'
import { fromUuid } from '@quackback/ids'
import { supportDb } from '../../support/db'

/** Every digit a text uses is 0-9. */
const ASCII_DIGITS_ONLY = /^[^\p{Nd}]*(?:[0-9][^\p{Nd}]*)*$/u

/** A published changelog entry's page, which the server renders with its date. */
async function entryPath(): Promise<string> {
  const [row] = await supportDb()<{ id: string }[]>`
    SELECT id FROM changelog_entries
    WHERE deleted_at IS NULL AND published_at IS NOT NULL AND published_at < now()
    ORDER BY published_at DESC LIMIT 1`
  expect(row, 'a published changelog entry').toBeTruthy()
  return `/changelog/${fromUuid('changelog', row.id)}`
}

/** The entry's date, as served (no script) or once hydrated. */
async function entryDate(browser: Browser, path: string, tag: string, javaScriptEnabled: boolean) {
  const context = await browser.newContext({
    locale: tag,
    timezoneId: 'UTC',
    javaScriptEnabled,
    extraHTTPHeaders: { 'accept-language': tag },
  })
  try {
    const page = await context.newPage()
    await page.goto(path)
    const date = page.locator('main time').first()
    await expect(date).toBeVisible({ timeout: 20_000 })
    // Hydrated, the date re-renders in the viewer's locale and zone.
    if (javaScriptEnabled) await waitForHydration(date)
    return {
      text: (await date.textContent()) ?? '',
      iso: (await date.getAttribute('datetime')) ?? '',
    }
  } finally {
    await context.close()
  }
}

test.describe('dates in every language', () => {
  test(
    'LANG-TOOL-2 the date on a changelog entry reads the same Gregorian year in 0-9 on the server and after hydration, in every language',
    { tag: '@core' },
    async ({ browser }) => {
      const path = await entryPath()
      for (const code of SUPPORTED_LOCALES) {
        const tag = LANGUAGES[code].cldr
        const served = await entryDate(browser, path, tag, false)
        const hydrated = await entryDate(browser, path, tag, true)
        const year = served.iso.slice(0, 4)
        expect(served.text, `${code} served`).toContain(year)
        expect(served.text, `${code} served`).toMatch(ASCII_DIGITS_ONLY)
        expect(hydrated.text, `${code} hydrated`).toBe(served.text)
      }
    }
  )

  test(
    'LANG-TOOL-3 an Egyptian Arabic and a Thai browser read Latin digits and Gregorian years in the browser itself',
    { tag: '@core' },
    async ({ page }) => {
      await page.goto('/changelog')
      const formatted = await page.evaluate(() => {
        const day = new Date(Date.UTC(2026, 11, 4))
        return [
          new Intl.DateTimeFormat('th-TH', { year: 'numeric', timeZone: 'UTC' }).format(day),
          new Intl.DateTimeFormat('ar-EG', { dateStyle: 'short', timeZone: 'UTC' }).format(day),
          new Intl.NumberFormat('ar-EG').format(1234),
          day.toLocaleDateString('th', { timeZone: 'UTC' }),
        ]
      })
      expect(formatted[0]).toContain('2026')
      for (const text of formatted) expect(text).toMatch(ASCII_DIGITS_ONLY)
      expect(formatted[3]).toContain('2026')
    }
  )
})
