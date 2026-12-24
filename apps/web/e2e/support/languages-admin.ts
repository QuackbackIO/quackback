/**
 * Helpers for the admin languages specs (tests/support/languages-admin-*.spec.ts):
 * a teammate's admin page in a given language, and the checks every admin
 * area's e2e repeats: the document's language and direction, English left
 * over from the catalogue, raw message ids and unfilled placeholders, Latin
 * words on a page in a non-Latin script, sideways scroll and labels that wrap
 * past two lines.
 *
 *   const { page } = await adminPage(browser, newTeammate, { chosen: 'fr' })
 *   await openAdminIn(page, '/admin/notifications', 'fr')
 *   expect(await adminLeftovers(page, 'fr')).toEqual([])
 *
 * The English scan reads the product's own catalogue: a visible text, label,
 * placeholder or title that equals an English entry whose translation in the
 * page's language differs is a leftover. Text the scan cannot tell from data
 * (a person's or workspace's name that happens to equal a catalogue entry)
 * goes in `allow`.
 */
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { toUuid } from '@quackback/ids'
import { supportDb } from './db'
import { catalogue, htmlLang, RTL_LOCALES } from './languages'
import type { CreateTeammateOptions, TestTeammate } from './teammates'
import { waitForHydration } from '../utils/helpers'
import {
  SAME_AS_ENGLISH,
  SAME_AS_ENGLISH_EVERYWHERE,
} from '../../src/locales/__tests__/same-as-english'

/** The twelve languages besides English, as the catalogue files name them. */
export const OTHER_LOCALES = [
  'de',
  'fr',
  'es',
  'ar',
  'ru',
  'pt-br',
  'zh-cn',
  'zh-tw',
  'nl',
  'pl',
  'th',
  'uk',
] as const

/** Languages written in a script other than Latin. */
export const NON_LATIN_LOCALES = new Set([
  'ar',
  'ru',
  'uk',
  'th',
  'zh-cn',
  'zh-tw',
  'ja',
  'ko',
  'he',
  'fa',
  'ur',
  'hi',
  'bn',
  'el',
  'bg',
  'sr',
  'mn',
])

/**
 * Admin pages whose every string is translated, so they carry the teammate's
 * `lang` and `dir` (src/lib/shared/document-locale.ts): every admin page, by
 * path prefix.
 */
export const LOCALIZED_ADMIN_PATHS = [
  '/admin/notifications',
  '/admin/search',
  '/admin/settings/notifications',
  '/admin/inbox',
  // Quackback AI's tabs (Setup, Training, Skills, Actions).
  '/admin/settings/ai',
  '/admin/settings/workflows',
  '/admin/feedback',
  '/admin/roadmap',
  '/admin/changelog',
  '/admin/analytics',
  '/admin/users',
  '/admin/help-center',
  '/admin/status',
  '/admin/settings/general',
  '/admin/settings/languages',
  '/admin/settings/domains',
  '/admin/settings/members',
  '/admin/settings/billing',
  '/admin/settings/security/authentication',
  '/admin/settings/security/sso',
  '/admin/settings/labs',
  '/admin/settings/boards',
  '/admin/settings/statuses',
  '/admin/settings/tags',
  '/admin/settings/help-center',
  '/admin/settings/widget',
  '/admin/settings/channels',
  '/admin/settings/portal',
  '/admin/settings/developers',
  '/admin/settings/imports',
  '/admin/settings/people',
  '/admin/settings/companies',
  '/admin/settings/conversation-data',
  '/admin/settings/integrations',
  '/admin/settings/changelog',
  '/admin/settings/email',
  '/admin/settings/office-hours',
  '/admin/settings/sla',
  '/admin/settings/macros',
  '/admin/settings/moderation',
  '/admin/settings/status',
  '/admin/settings/ticket-statuses',
  '/admin/settings/ticket-types',
  '/admin/getting-started',
  // Home and the settings index: these paths alone, not the pages under them.
  '/admin/settings',
  '/admin',
] as const

/** Localized paths that cover only themselves: every admin page sits under them. */
const EXACT_ONLY = new Set(['/admin', '/admin/settings'])

type NewTeammate = (opts: Omit<CreateTeammateOptions, 'marker'>) => Promise<TestTeammate>

export interface AdminPage {
  mate: TestTeammate
  context: BrowserContext
  page: Page
}

/**
 * A new admin teammate with a chosen language (null: Automatic) in a browser
 * asking for `browserTag` (English by default). The caller closes `context`.
 */
export async function adminPage(
  browser: Browser,
  newTeammate: NewTeammate,
  opts: {
    chosen?: string | null
    browserTag?: string
    roleKey?: string
    viewport?: { width: number; height: number }
    timezoneId?: string
  } = {}
): Promise<AdminPage> {
  const mate = await newTeammate({ roleKey: opts.roleKey ?? 'admin' })
  await supportDb()`UPDATE "user" SET preferred_language = ${opts.chosen ?? null}
    WHERE id = ${toUuid(mate.userId as `user_${string}`)}`
  const tag = opts.browserTag ?? 'en-US'
  const context = await browser.newContext({
    storageState: mate.storageState,
    locale: tag,
    timezoneId: opts.timezoneId ?? 'UTC',
    viewport: opts.viewport ?? { width: 1440, height: 900 },
    extraHTTPHeaders: { 'Accept-Language': `${tag},${tag.split('-')[0]};q=0.9` },
  })
  return { mate, context, page: await context.newPage() }
}

/** Is this path one whose document reads in the teammate's language? */
export function isLocalizedAdminPath(path: string): boolean {
  const bare = path.split('?')[0]
  return LOCALIZED_ADMIN_PATHS.some(
    (localized) =>
      bare === localized || (!EXACT_ONLY.has(localized) && bare.startsWith(`${localized}/`))
  )
}

/**
 * Open an admin page and wait until it reads in `locale`: the rail's Home
 * link in that language and hydrated, the rail's own `lang`, and the
 * document's `lang`/`dir` (the teammate's on a translated page, English left
 * to right elsewhere).
 */
export async function openAdminIn(page: Page, path: string, locale: string): Promise<void> {
  await page.goto(path)
  await expectAdminIn(page, locale, isLocalizedAdminPath(path))
}

/** The checks openAdminIn makes, for a page reached some other way. */
export async function expectAdminIn(page: Page, locale: string, localized: boolean): Promise<void> {
  const rail = page.locator('[data-admin-rail]').first()
  const home = rail.getByRole('link', { name: catalogue(locale)['admin.nav.home'], exact: true })
  await waitForHydration(home)
  await expect(rail).toHaveAttribute('lang', htmlLang(locale))
  const html = page.locator('html')
  await expect(html).toHaveAttribute('lang', localized ? htmlLang(locale) : 'en')
  await expect(html).toHaveAttribute('dir', localized && RTL_LOCALES.has(locale) ? 'rtl' : 'ltr')
}

/** The page never scrolls sideways. */
export async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  )
  expect(overflow, 'the page scrolls sideways').toBeLessThanOrEqual(0)
}

export interface LeftoverOptions {
  /** CSS selector the scan reads inside (the whole body by default). */
  scope?: string
  /**
   * Data that may show as it is (names, the workspace): an exact text, or a
   * pattern. Either is cut out of a longer text before the Latin check.
   */
  allow?: (string | RegExp)[]
  /** Only catalogue entries under these key prefixes count as English. */
  keyPrefixes?: string[]
  /**
   * Also read text marked `dir="auto"`. The admin marks text people wrote and
   * workspace names (a team, a segment, a visitor) that way, so it is skipped
   * by default.
   */
  includeWritten?: boolean
}

export interface Leftover {
  kind: 'english' | 'message-id' | 'placeholder' | 'latin'
  text: string
  where: string
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * The English a page in `locale` should not show: catalogue entries whose
 * translation differs, as exact texts, and as patterns for entries with
 * simple `{name}` values. An English entry that is also some entry's text in
 * `locale` is left out (it may be that language's own word).
 */
function englishOnly(locale: string, keyPrefixes?: string[]) {
  const en = catalogue('en')
  const words = catalogue(locale)
  const kept = new Set([
    ...Object.values(words),
    ...SAME_AS_ENGLISH_EVERYWHERE,
    ...(SAME_AS_ENGLISH[locale] ?? []),
  ])
  const exact: string[] = []
  const patterns: string[] = []
  for (const [key, english] of Object.entries(en)) {
    if (keyPrefixes && !keyPrefixes.some((prefix) => key.startsWith(prefix))) continue
    const translated = words[key]
    if (!translated || translated === english || kept.has(english)) continue
    if (!/[A-Za-z]{2}/.test(english)) continue
    if (!english.includes('{')) {
      exact.push(english)
      continue
    }
    // Simple values only; plural and select forms are left to unit tests.
    if (/\{\s*\w+\s*,/.test(english) || english.includes('<')) continue
    const literal = english.replace(/\{\w+\}/g, '')
    if (literal.replace(/[^A-Za-z]/g, '').length < 6) continue
    patterns.push(
      `^${english
        .split(/\{\w+\}/)
        .map(escapeRegExp)
        .join('.+?')}$`
    )
  }
  return { exact, patterns }
}

/**
 * What on the page is not in `locale`: English from the catalogue, raw
 * message ids, unfilled `{placeholders}` and, in a non-Latin script, words in
 * Latin letters (product and brand names, emails, addresses and `allow` aside).
 * Reads visible text and the aria-label, placeholder and title of visible
 * elements; the Latin check reads the visible text only.
 *
 * In a Latin-script language (German, French, Spanish, Brazilian Portuguese,
 * Dutch, Polish) English is found only where a text node is a catalogue
 * entry: English written into the code and not in the catalogue, or a
 * sentence split across elements, gets through. There the English ratchet
 * (admin-english-ratchet.test.ts) is the proof: a file a translated area
 * holds is absent from its baseline, so it holds no English in code.
 */
export async function adminLeftovers(
  page: Page,
  locale: string,
  opts: LeftoverOptions = {}
): Promise<Leftover[]> {
  const { exact, patterns } = englishOnly(locale, opts.keyPrefixes)
  const ids = Object.keys(catalogue('en'))
  const latinAllowed = [
    'Quackback',
    // Key names in shortcut hints (the toaster's "alt+T").
    'alt+T',
    ...SAME_AS_ENGLISH_EVERYWHERE,
    ...(SAME_AS_ENGLISH[locale] ?? []),
  ]
  const allow = (opts.allow ?? []).map((item) =>
    typeof item === 'string'
      ? { exact: item }
      : { source: item.source, flags: item.flags.replace('g', '') }
  )
  const found = await page.evaluate(
    ({ exact, patterns, own, ids, scope, allow, latin, latinAllowed, includeWritten }) => {
      const english = new Set(exact)
      // A text that is one of the language's own entries is never English,
      // even where an English pattern ("{count} active") would match it.
      const ownWords = new Set(own)
      const englishPatterns = patterns.map((source) => new RegExp(source))
      const idSet = new Set(ids)
      // Data inside a sentence ("Assigned <name>") is cut out of the text
      // before the Latin check; a text that is all data is skipped.
      const withoutData = (text: string) => {
        let rest = text
        for (const item of allow) {
          rest =
            'exact' in item
              ? rest.split(item.exact!).join(' ')
              : rest.replace(new RegExp(item.source!, `${item.flags ?? ''}g`), ' ')
        }
        return rest
      }
      const isAllowed = (text: string) => withoutData(text).trim() === ''
      const out: { kind: string; text: string; where: string }[] = []
      const root = scope ? document.querySelector(scope) : document.body
      if (!root) return out

      const visible = (el: Element) => {
        const box = el.getBoundingClientRect()
        if (box.width === 0 && box.height === 0) return false
        const style = getComputedStyle(el)
        return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'
      }
      const where = (el: Element) => {
        const parts: string[] = []
        let node: Element | null = el
        for (let i = 0; node && i < 3; i++, node = node.parentElement) {
          const slot = node.getAttribute('data-slot')
          parts.push(node.tagName.toLowerCase() + (slot ? `[${slot}]` : ''))
        }
        return parts.join(' < ')
      }
      const latinWord = /[A-Za-z]{3,}/
      const check = (raw: string, el: Element, attribute = false) => {
        const text = raw.replace(/\s+/g, ' ').trim()
        if (!text || isAllowed(text)) return
        // A pattern's own words must survive with the data cut out: "Planned
        // verschieben" is the status name Planned in a German sentence, not
        // "Planned {when}".
        const englishPattern =
          !ownWords.has(text) &&
          englishPatterns.some((re) => re.test(text) && re.test(withoutData(text)))
        if (english.has(text) || englishPattern) {
          out.push({ kind: 'english', text, where: where(el) })
          return
        }
        for (const match of text.matchAll(/\b[a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+){2,}\b/g)) {
          if (idSet.has(match[0])) out.push({ kind: 'message-id', text, where: where(el) })
        }
        if (/\{\s*[A-Za-z_]\w*\s*(,|\})/.test(text)) {
          out.push({ kind: 'placeholder', text, where: where(el) })
        }
        // Labels and titles often name people ("Assigned to <name>"), so the
        // Latin check reads visible text only; names there are marked.
        if (latin && !attribute && latinWord.test(text)) {
          const rest = withoutData(text)
            .replace(/\S+@\S+/g, ' ')
            .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, ' ')
            // Host names and file names only: a dotted id such as a raw
            // trigger type ("page.visited") is a leftover, not data.
            .replace(
              /\b[\w-]+(?:\.[\w-]+)*\.(?:com|org|net|io|dev|app|co|ai|test|invalid|example|localhost|png|jpe?g|gif|svg|webp|pdf|csv|json|txt)\b/gi,
              ' '
            )
          let stripped = rest
          for (const word of latinAllowed) stripped = stripped.split(word).join(' ')
          if (latinWord.test(stripped)) out.push({ kind: 'latin', text, where: where(el) })
        }
      }

      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement
        if (!parent || ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(parent.tagName))
          continue
        if (parent.closest('[aria-hidden="true"], [contenteditable="true"], code, pre, kbd'))
          continue
        if (!includeWritten && parent.closest('[dir="auto"]')) continue
        if (!visible(parent)) continue
        check(node.textContent ?? '', parent)
      }
      for (const el of root.querySelectorAll('[aria-label], [placeholder], [title]')) {
        if (!visible(el) || el.closest('[aria-hidden="true"]')) continue
        for (const name of ['aria-label', 'placeholder', 'title']) {
          const value = el.getAttribute(name)
          if (value) check(value, el, true)
        }
      }
      return out
    },
    {
      exact,
      patterns,
      own: Object.values(catalogue(locale)),
      ids,
      scope: opts.scope ?? null,
      allow,
      latin: NON_LATIN_LOCALES.has(locale),
      latinAllowed,
      includeWritten: opts.includeWritten ?? false,
    }
  )
  return found as Leftover[]
}

/** How many lines each matching element's text runs to. */
export async function lineCounts(
  page: Page,
  selector: string
): Promise<{ text: string; lines: number }[]> {
  return page.locator(selector).evaluateAll((nodes) =>
    nodes
      .filter((node) => (node as HTMLElement).offsetParent !== null)
      .map((node) => {
        // One rect per line box the text sits on, merged by their top edge.
        // Text nodes only: an icon centred beside two lines would count as a
        // third.
        const tops = new Set<number>()
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
        for (let text = walker.nextNode(); text; text = walker.nextNode()) {
          const range = document.createRange()
          range.selectNodeContents(text)
          for (const rect of range.getClientRects()) {
            if (rect.width > 0) tops.add(Math.round(rect.top))
          }
        }
        const merged = [...tops].sort((a, b) => a - b)
        let lines = 0
        let last = -Infinity
        for (const top of merged) {
          if (top - last > 4) lines++
          last = top
        }
        return { text: (node.textContent ?? '').trim().slice(0, 60), lines }
      })
  )
}
