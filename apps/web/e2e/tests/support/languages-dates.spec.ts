/**
 * Dates read in Gregorian years with Latin digits in every language, and
 * dates, numbers and relative times read the same on the server (Bun) and
 * in the browser once the page hydrates (area LANG-TOOL). Without the pin,
 * Thai dates count Buddhist years (2569 for 2026), and runtimes disagree on
 * some languages' digits.
 *
 * Chromium and Chrome ship no date, number or relative-time data for a few
 * product languages: they format them in CLDR's root shape ("-5 h") or in
 * English. The app ships CLDR data for those (SHIPPED_FORMAT_LANGUAGES) and
 * formats them with it on the server and in every browser, so a page in one
 * of them hydrates to the server's text too. Every language the browser
 * lacks must be one of them.
 */
import { execFileSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { SUPPORTED_LOCALES } from '../../../src/lib/shared/i18n'
import { SHIPPED_FORMAT_LANGUAGES } from '../../../src/lib/shared/intl-data'
import { LANGUAGES } from '../../../src/lib/shared/languages'
import { waitForHydration } from '../../utils/helpers'
import { fromUuid } from '@quackback/ids'
import { supportDb } from '../../support/db'
import { INTL_SAMPLES, formatInBrowser } from '../../support/intl-samples'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

/** Every digit a text uses is 0-9. */
const ASCII_DIGITS_ONLY = /^[^\p{Nd}]*(?:[0-9][^\p{Nd}]*)*$/u

/**
 * The product languages the browser has no relative-time data for: it
 * resolves them to another language, or words "5 hours ago" in CLDR's root
 * shape ("-5 h") rather than the language's own words.
 */
function lackingFormats(locales: readonly string[]): string[] {
  return locales.filter((locale) => {
    const format = new Intl.RelativeTimeFormat(locale)
    const resolved = format.resolvedOptions().locale.split('-')[0]
    return resolved !== locale.split('-')[0] || format.format(-5, 'hour') === '-5 h'
  })
}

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
      // Two page loads per language: the budget grows with the language list.
      test.setTimeout(10_000 * SUPPORTED_LOCALES.length)
      const path = await entryPath()
      for (const code of SUPPORTED_LOCALES) {
        const tag = LANGUAGES[code].cldr
        const served = await entryDate(browser, path, tag, false)
        const year = served.iso.slice(0, 4)
        expect(served.text, `${code} served`).toContain(year)
        expect(served.text, `${code} served`).toMatch(ASCII_DIGITS_ONLY)
        const hydrated = await entryDate(browser, path, tag, true)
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

  test(
    'LANG-TOOL-6 numbers and relative times read the same from the server (Bun) as in the browser, in every language',
    { tag: '@core' },
    async ({ page }) => {
      // The app's own helpers (useFormatNumber, TimeAgo), run by Bun as the server runs them.
      const server = JSON.parse(
        execFileSync('bun', [resolve(appDir, 'e2e/scripts/intl-samples.ts')], {
          cwd: appDir,
          encoding: 'utf-8',
        })
      ) as Record<string, string[]>
      await page.goto('/changelog')
      const browser = await page.evaluate(formatInBrowser, {
        locales: SUPPORTED_LOCALES.filter((code) => !SHIPPED_FORMAT_LANGUAGES.includes(code)),
        samples: INTL_SAMPLES,
      })
      // Every language this browser cannot format is one the app ships data for.
      for (const code of await page.evaluate(lackingFormats, [...SUPPORTED_LOCALES])) {
        expect(SHIPPED_FORMAT_LANGUAGES, `${code} lacks browser data`).toContain(code)
      }
      // A page in a shipped-data language formats with that data once it hydrates.
      for (const code of SHIPPED_FORMAT_LANGUAGES) {
        Object.assign(browser, await formatInPageOf(page.context().browser()!, code))
      }
      expect(Object.keys(server).sort()).toEqual([...SUPPORTED_LOCALES].sort())
      for (const code of SUPPORTED_LOCALES) {
        for (const text of server[code]) expect(text, code).toMatch(ASCII_DIGITS_ONLY)
        expect(browser[code], code).toEqual(server[code])
      }
    }
  )

  test(
    'LANG-TOOL-7 a portal post list in a language the app ships formatting data for reads relative times in its own words, with no formatting errors',
    { tag: '@core' },
    async ({ browser }) => {
      for (const code of SHIPPED_FORMAT_LANGUAGES) {
        const tag = LANGUAGES[code as keyof typeof LANGUAGES].cldr
        const { text, errors } = await portalPostList(browser, tag)
        // CLDR's root shape ("-14 h", "+6 d") or English is what a browser without the data writes.
        expect(text, `${code} post list`).not.toMatch(/(^|\s)[-+]\d+ [a-z]{1,3}\b/)
        expect(text, `${code} post list`).not.toMatch(/\b\d+ (minutes?|hours?|days?|months?) ago\b/)
        expect(errors, `${code} console`).toEqual([])
      }
    }
  )
})

/** The shared samples, formatted in a hydrated page in `code`. */
async function formatInPageOf(browser: Browser, code: string) {
  const tag = LANGUAGES[code as keyof typeof LANGUAGES].cldr
  const context = await browser.newContext({
    locale: tag,
    timezoneId: 'UTC',
    extraHTTPHeaders: { 'accept-language': tag },
  })
  try {
    const page = await context.newPage()
    await page.goto('/changelog')
    await waitForHydration(page.locator('main').first())
    return await page.evaluate(formatInBrowser, { locales: [code], samples: INTL_SAMPLES })
  } finally {
    await context.close()
  }
}

/** The hydrated portal home's post list text, and the formatting errors the page logged. */
async function portalPostList(browser: Browser, tag: string) {
  const context = await browser.newContext({
    locale: tag,
    timezoneId: 'UTC',
    extraHTTPHeaders: { 'accept-language': tag },
  })
  try {
    const page = await context.newPage()
    const errors: string[] = []
    page.on('console', (message) => {
      const text = message.text()
      if (/MISSING_DATA|Missing locale data|hydrat|error #41[89]|error #42[35]/i.test(text)) {
        errors.push(text)
      }
    })
    await page.goto('/')
    const post = page.locator('main a[href*="/posts/"]').first()
    await waitForHydration(post)
    return { text: (await page.locator('main').innerText()).replace(/\s+/g, ' '), errors }
  } finally {
    await context.close()
  }
}
