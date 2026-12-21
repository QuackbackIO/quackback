/**
 * Helpers for the languages specs (tests/support/languages-*.spec.ts): the
 * product's own words per language, help center content seeded in a given
 * language, browsers in a given language, the workspace's language settings,
 * and a guard that a main-language change left the help center's content
 * labelled as it found it.
 *
 *   await withSettings(hcLanguages({ main: 'de', extra: ['fr'] }), async () => {
 *     const page = await visitorPage(browser, 'fr-FR')
 *     ...
 *   })
 */
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { generateId, toUuid } from '@quackback/ids'
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { supportDb } from './db'
import { supportEnv } from './env'
import { clientIp } from './api-client'
import type { SettingsPatch } from './isolated-settings'

/** Save a screenshot for the evidence folder when E2E_GALLERY_DIR is set. */
export async function snap(page: Page, name: string): Promise<void> {
  const dir = process.env.E2E_GALLERY_DIR
  if (!dir) return
  mkdirSync(dir, { recursive: true })
  // Let opening dialogs and sheets finish their transitions so the picture
  // shows the settled layout; looping animations (spinners) are not awaited.
  await page.evaluate(() =>
    Promise.race([
      Promise.all(
        document
          .getAnimations()
          .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
          .map((animation) => animation.finished.catch(() => undefined))
      ),
      new Promise((resolve) => setTimeout(resolve, 2_000)),
    ])
  )
  await page.screenshot({ path: join(dir, `${name}.png`), fullPage: false })
}

const catalogues = new Map<string, Record<string, string>>()

/** One language's catalogue (src/locales/<locale>.json). */
export function catalogue(locale: string): Record<string, string> {
  let words = catalogues.get(locale)
  if (!words) {
    const here = dirname(fileURLToPath(import.meta.url))
    words = JSON.parse(
      readFileSync(join(here, '../../src/locales', `${locale}.json`), 'utf8')
    ) as Record<string, string>
    catalogues.set(locale, words)
  }
  return words
}

/** A catalogue string with `{name}` placeholders filled in. */
export function words(locale: string, key: string, values: Record<string, string> = {}): string {
  const text = catalogue(locale)[key]
  if (text === undefined) throw new Error(`No ${key} in ${locale}.json`)
  return text.replace(/\{(\w+)\}/g, (all, name: string) => values[name] ?? all)
}

/** The `<html lang>` a page in this product language carries (`pt-br` is `pt-BR`). */
export function htmlLang(locale: string): string {
  const [language, region] = locale.split('-')
  return region ? `${language}-${region.toUpperCase()}` : language
}

export const RTL_LOCALES = new Set(['ar', 'he', 'fa', 'ur'])

/** A right-to-left language the LANG-RTL specs read visitor pages in. */
export interface RtlVisitorLanguage {
  code: string
  /** A browser tag for it, region included. */
  tag: string
  /** Its name in English, for test titles. */
  name: string
  /** Phrases written in it for seeded articles and collections. */
  words: {
    /** A collection: "Billing". */
    billing: string
    /** An article title: "Access keys". */
    accessKeys: string
    /** An article body: "Create a new key from Settings". */
    createKey: string
    /** "Slack pings you on every reply", written so that it opens with "Slack". */
    slackLed: string
    /** The same sentence written so that it opens with its own script, "Slack" inside. */
    ownLed: string
  }
}

/**
 * The right-to-left visitor languages, Arabic first. Each LANG-RTL test runs
 * once per language; Arabic keeps the bare test id (LANG-RTL-1), the others
 * add their code (LANG-RTL-1-he).
 */
export const RTL_VISITOR_LANGUAGES: readonly RtlVisitorLanguage[] = [
  {
    code: 'ar',
    tag: 'ar-SA',
    name: 'Arabic',
    words: {
      billing: 'الفوترة',
      accessKeys: 'مفاتيح الوصول',
      createKey: 'أنشئ مفتاحًا جديدًا من الإعدادات',
      slackLed: 'Slack يرسل لك إشعارًا عند كل رد',
      ownLed: 'يرسل لك Slack إشعارًا عند كل رد',
    },
  },
  {
    code: 'he',
    tag: 'he-IL',
    name: 'Hebrew',
    words: {
      billing: 'חיובים',
      accessKeys: 'מפתחות גישה',
      createKey: 'צרו מפתח חדש מההגדרות',
      slackLed: 'Slack שולח לכם התראה על כל תשובה',
      ownLed: 'על כל תשובה Slack שולח לכם התראה',
    },
  },
  {
    code: 'fa',
    tag: 'fa-IR',
    name: 'Persian',
    words: {
      billing: 'صورت‌حساب‌ها',
      accessKeys: 'کلیدهای دسترسی',
      createKey: 'از تنظیمات یک کلید تازه بسازید',
      slackLed: 'Slack برای هر پاسخ به شما اعلان می‌دهد',
      ownLed: 'برای هر پاسخ Slack به شما اعلان می‌دهد',
    },
  },
  {
    code: 'ur',
    tag: 'ur-PK',
    name: 'Urdu',
    words: {
      billing: 'بلنگ',
      accessKeys: 'رسائی کی کلیدیں',
      createKey: 'ترتیبات سے نئی کلید بنائیں',
      slackLed: 'Slack ہر جواب پر آپ کو اطلاع دیتا ہے',
      ownLed: 'ہر جواب پر Slack آپ کو اطلاع دیتا ہے',
    },
  },
]

/** The id suffix of a LANG-RTL test in this language: none for Arabic, `-he` for Hebrew. */
export function rtlTestId(id: string, language: RtlVisitorLanguage): string {
  return language.code === 'ar' ? id : `${id}-${language.code}`
}

/**
 * The languages that page-walking specs open pages in: English, Arabic (right
 * to left), German (long words), Simplified Chinese (no spaces between words,
 * the stand-in for the CJK languages) and Russian (Cyrillic). A spec that
 * walks pages per language loops over these, or over a few of them picked
 * with {@link sampleLocales}, never over every language: each added language
 * would add a walk to every run. Every language's words are still checked in
 * full by the catalogue unit tests (parity, ICU syntax, placeholders, email
 * words), which need no browser.
 */
export const SAMPLE_LOCALES = ['en', 'ar', 'de', 'zh-cn', 'ru'] as const

export type SampleLocale = (typeof SAMPLE_LOCALES)[number]

/** A few of the sampled languages, for a spec that walks fewer than all five. */
export function sampleLocales<const L extends readonly SampleLocale[]>(...locales: L): L {
  return locales
}

/**
 * The settings patch for a help center with these languages: the help center
 * on, and its main and extra languages. Always names both `help_center_config`
 * and `language_config`, so `withSettings` puts both back.
 */
export function hcLanguages(opts: {
  main?: string
  extra?: string[]
  helpCenter?: Record<string, unknown>
}): SettingsPatch {
  const main = opts.main ?? 'en'
  const extra = opts.extra ?? []
  const chrome: Record<string, unknown> = {}
  for (const locale of extra) {
    chrome[locale] = {
      homepageTitle: `Help ${locale}`,
      homepageDescription: '',
      searchPlaceholder: '',
    }
  }
  return {
    feature_flags: { helpCenter: true },
    help_center_config: {
      'locales.default': main,
      'locales.additional': extra,
      'locales.chrome': chrome,
      ...opts.helpCenter,
    },
    language_config: { mainLanguage: main },
  }
}

/**
 * A browser context in one language (its locale and its Accept-Language).
 * `ownAddress` gives it a client address of its own, so the widget's
 * per-address limits (identify, visitor sessions) are not shared with every
 * other test on loopback.
 */
export async function visitorContext(
  browser: Browser,
  tag: string,
  opts: { ownAddress?: boolean } = {}
): Promise<BrowserContext> {
  return browser.newContext({
    baseURL: supportEnv().baseUrl,
    locale: tag,
    extraHTTPHeaders: {
      'Accept-Language': `${tag},${tag.split('-')[0]};q=0.9`,
      ...(opts.ownAddress ? { 'x-e2e-client-ip': clientIp() } : {}),
    },
  })
}

/** Run `body` with a page in a browser set to one language, then close it. */
export async function asVisitor<T>(
  browser: Browser,
  tag: string,
  body: (page: Page) => Promise<T>
): Promise<T> {
  const context = await visitorContext(browser, tag)
  try {
    return await body(await context.newPage())
  } finally {
    await context.close()
  }
}

/** The document's `lang` and `dir`. */
export async function docLang(page: Page): Promise<{ lang: string | null; dir: string | null }> {
  const html = page.locator('html')
  return { lang: await html.getAttribute('lang'), dir: await html.getAttribute('dir') }
}

/** Expect the document to read in a product language (lang, and dir). */
export async function expectDocIn(page: Page, locale: string): Promise<void> {
  const html = page.locator('html')
  await expect(html).toHaveAttribute('lang', htmlLang(locale))
  await expect(html).toHaveAttribute('dir', RTL_LOCALES.has(locale) ? 'rtl' : 'ltr')
}

// ---------------------------------------------------------------------------
// Help center content
// ---------------------------------------------------------------------------

let author: string | null = null

async function authorId(): Promise<string> {
  if (author) return author
  const [row] = await supportDb()`SELECT id FROM principal WHERE role = 'admin' AND type = 'user'
    ORDER BY created_at LIMIT 1`
  author = row.id as string
  return author
}

export interface SeededCollection {
  uuid: string
  urlId: number
  slug: string
  name: string
}

export interface SeededArticle {
  uuid: string
  urlId: number
  slug: string
  title: string
  body: string
  /** `/hc/<locale>/articles/<urlId>-<slug>` */
  path: (locale: string) => string
}

/** A public collection whose own text is in `locale` (English unless given). */
export async function seedCollection(opts: {
  name: string
  locale?: string
}): Promise<SeededCollection> {
  const sql = supportDb()
  const uuid = toUuid(generateId('kb_category'))
  const slug = `c-${randomBytes(4).toString('hex')}`
  await sql`INSERT INTO kb_categories (id, slug, name, locale, is_public, position, created_at,
      updated_at)
    VALUES (${uuid}, ${slug}, ${opts.name}, ${opts.locale ?? 'en'}, true, 0, NOW(), NOW())`
  const [{ url_id: urlId }] = await sql`SELECT url_id FROM kb_categories WHERE id = ${uuid}`
  return { uuid, urlId: Number(urlId), slug, name: opts.name }
}

/**
 * An article in a collection, its own text in `locale` (English unless given),
 * published a minute ago unless `published: false`.
 */
export async function seedArticle(
  collection: Pick<SeededCollection, 'uuid'>,
  opts: { title: string; body: string; locale?: string; published?: boolean }
): Promise<SeededArticle> {
  const sql = supportDb()
  const uuid = toUuid(generateId('article'))
  const slug = `a-${randomBytes(4).toString('hex')}`
  const doc = {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: opts.body }] }],
  }
  const published = opts.published === false ? null : new Date(Date.now() - 60_000)
  await sql`INSERT INTO kb_articles (id, category_id, slug, title, content, content_json, locale,
      principal_id, published_at, created_at, updated_at)
    VALUES (${uuid}, ${collection.uuid}, ${slug}, ${opts.title}, ${opts.body}, ${sql.json(doc)},
      ${opts.locale ?? 'en'}, ${await authorId()}, ${published}, NOW(), NOW())`
  const [{ url_id: raw }] = await sql`SELECT url_id FROM kb_articles WHERE id = ${uuid}`
  const urlId = Number(raw)
  return {
    uuid,
    urlId,
    slug,
    title: opts.title,
    body: opts.body,
    path: (locale) => `/hc/${locale}/articles/${urlId}-${slug}`,
  }
}

/** Give these articles one random embedding, so they rank as each other's nearest. */
export async function shareEmbedding(uuids: string[]): Promise<void> {
  const raw = Array.from({ length: 1536 }, () => Math.random() - 0.5)
  const norm = Math.hypot(...raw)
  const vector = `[${raw.map((x) => (x / norm).toFixed(6)).join(',')}]`
  await supportDb()`UPDATE kb_articles SET embedding = ${vector}::vector WHERE id = ANY(${uuids})`
}

/** A collection's name in another language. */
export async function translateCollection(
  collection: Pick<SeededCollection, 'uuid'>,
  locale: string,
  name: string
): Promise<void> {
  await supportDb()`INSERT INTO kb_category_translations (id, category_id, locale, name)
    VALUES (${toUuid(generateId('kb_category_translation'))}, ${collection.uuid}, ${locale},
      ${name})`
}

/** An article's version in another language (published unless a draft). */
export async function translateArticle(
  article: Pick<SeededArticle, 'uuid'>,
  locale: string,
  text: { title: string; body: string; status?: 'draft' | 'published' }
): Promise<void> {
  const sql = supportDb()
  const doc = {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: text.body }] }],
  }
  await sql`INSERT INTO kb_article_translations (id, article_id, locale, title, content,
      content_json, status)
    VALUES (${toUuid(generateId('kb_article_translation'))}, ${article.uuid}, ${locale},
      ${text.title}, ${text.body}, ${sql.json(doc)}, ${text.status ?? 'published'})`
}

/** An article row as stored: its language, text and publish state. */
export async function articleRow(uuid: string): Promise<{
  locale: string
  title: string
  content: string
  published: boolean
}> {
  const [row] =
    await supportDb()`SELECT locale, title, content, published_at IS NOT NULL AS published
    FROM kb_articles WHERE id = ${uuid}`
  return row as { locale: string; title: string; content: string; published: boolean }
}

/** An article's translations, by language: title and status. */
export async function articleVersions(
  uuid: string
): Promise<Record<string, { title: string; status: string }>> {
  const rows = await supportDb()`SELECT locale, title, status FROM kb_article_translations
    WHERE article_id = ${uuid} ORDER BY locale`
  return Object.fromEntries(
    rows.map((r) => [r.locale as string, { title: r.title as string, status: r.status as string }])
  )
}

/** A collection row as stored, and its translations by language. */
export async function collectionRow(uuid: string): Promise<{
  locale: string
  name: string
  versions: Record<string, string>
}> {
  const sql = supportDb()
  const [row] = await sql`SELECT locale, name FROM kb_categories WHERE id = ${uuid}`
  const versions = await sql`SELECT locale, name FROM kb_category_translations
    WHERE category_id = ${uuid} ORDER BY locale`
  return {
    locale: row.locale as string,
    name: row.name as string,
    versions: Object.fromEntries(versions.map((v) => [v.locale as string, v.name as string])),
  }
}

/** How many articles and collections carry each language. */
export async function contentLanguageCounts(): Promise<{
  articles: Record<string, number>
  collections: Record<string, number>
}> {
  const sql = supportDb()
  const count = (rows: { locale: string; n: number }[]) =>
    Object.fromEntries(rows.map((r) => [r.locale, Number(r.n)]))
  const articles = await sql<{ locale: string; n: number }[]>`
    SELECT locale, count(*)::int AS n FROM kb_articles GROUP BY locale`
  const collections = await sql<{ locale: string; n: number }[]>`
    SELECT locale, count(*)::int AS n FROM kb_categories GROUP BY locale`
  return { articles: count(articles), collections: count(collections) }
}

/** The stored help center languages: main, extra (in order) and homepage words. */
export async function storedHelpCenterLanguages(): Promise<{
  main: string
  extra: string[]
  homepageTitle: string | undefined
  chrome: Record<string, { homepageTitle?: string; searchPlaceholder?: string }>
  language: { mainLanguage?: string }
}> {
  const [row] = await supportDb()`SELECT help_center_config, language_config FROM settings LIMIT 1`
  const hc = JSON.parse((row.help_center_config as string | null) || '{}') as {
    homepageTitle?: string
    locales?: { default?: string; additional?: string[]; chrome?: Record<string, never> }
  }
  return {
    main: hc.locales?.default ?? 'en',
    extra: hc.locales?.additional ?? [],
    homepageTitle: hc.homepageTitle,
    chrome: hc.locales?.chrome ?? {},
    language: JSON.parse((row.language_config as string | null) || '{}'),
  }
}

// ---------------------------------------------------------------------------
// The widget on a host page
// ---------------------------------------------------------------------------

export const WIDGET_FRAME = 'iframe.quackback-widget-iframe'

/**
 * A host page that loads the real SDK and opens the widget on its Help tab.
 * `locale` is the host page's own `locale` init option.
 */
export async function openHelpWidget(page: Page, opts: { locale?: string } = {}) {
  return openWidgetAt(page, { view: 'help' }, opts)
}

/**
 * A host page that loads the real SDK and opens the widget with `target`, the
 * SDK's `open` argument (a view, a post or a changelog entry).
 */
export async function openWidgetAt(
  page: Page,
  target: Record<string, string>,
  opts: { locale?: string } = {}
) {
  const env = supportEnv()
  const path = `/e2e/host-${randomBytes(6).toString('hex')}`
  const init = { instanceUrl: env.baseUrl, ...(opts.locale ? { locale: opts.locale } : {}) }
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8" />
<title>Acme app</title></head>
<body style="font-family:system-ui;margin:0;padding:32px;background:#f6f7f9">
<h1 style="margin:0 0 8px">Acme app</h1>
<script src="/api/widget/sdk.js"></script>
<script>
  (function () {
    var Q = window.Quackback
    Q('init', ${JSON.stringify(init)})
    Q('open', ${JSON.stringify(target)})
  })()
</script></body></html>`
  await page.route(`${env.baseUrl}${path}`, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html })
  )
  await page.goto(path)
  return page.frameLocator(WIDGET_FRAME)
}

export const LANGUAGES_PAGE = '/admin/settings/languages'

/** A language's row on Settings > Languages, by its own name. */
export function languageRow(admin: Page, own: string) {
  return admin.locator('[data-slot="setting-row"]').filter({ hasText: own })
}

/** Open Settings > Languages and one of its pickers, and pick a language in it. */
export async function pickLanguage(
  admin: Page,
  opener: 'Add language' | 'Change default',
  option: RegExp
) {
  await admin.goto(LANGUAGES_PAGE)
  // The page is server rendered: a click before hydration opens nothing.
  const search = admin.getByPlaceholder('Search languages')
  await expect(async () => {
    if (!(await search.isVisible())) await admin.getByRole('button', { name: opener }).click()
    await expect(search).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout: 20_000 })
  await admin.getByRole('option', { name: option }).click({ timeout: 10_000 })
}

/** Pick another default language, up to the confirmation and its counts. */
export async function chooseDefaultLanguage(admin: Page, option: RegExp) {
  await pickLanguage(admin, 'Change default', option)
  const dialog = admin.getByRole('alertdialog')
  await expect(dialog.getByRole('button', { name: 'Change default' })).toBeEnabled({
    timeout: 20_000,
  })
  return dialog
}
