/**
 * Which language a visitor's pages read in (area LANG-VIS): the browser
 * language, else the workspace's main language (never English by default);
 * "<main> for everyone" in place of the browser for visitors only; a signed-in
 * person's own language before it; the help center address before all of
 * them; admin untouched. Also the bare /hc landing and the sitemap's language
 * links.
 *
 * Set E2E_GALLERY_DIR to also save a screenshot of each result there.
 */
import { test, expect } from '../../support/fixtures'
import { ISOLATED } from '../../support/automation'
import { supportDb } from '../../support/db'
import { supportEnv } from '../../support/env'
import { personStatePath } from '../../support/people'
import { withSettings } from '../../support/isolated-settings'
import { mintCustomer, portalContext } from '../../support/widget-portal'
import {
  asVisitor,
  docLang,
  expectDocIn,
  hcLanguages,
  htmlLang,
  seedArticle,
  seedCollection,
  snap,
  translateArticle,
  translateCollection,
} from '../../support/languages'

/** Open a page and give back its document language and direction. */
async function langOf(
  browser: Parameters<typeof asVisitor>[0],
  tag: string,
  path: string
): Promise<{ lang: string | null; dir: string | null }> {
  return asVisitor(browser, tag, async (page) => {
    await page.goto(path)
    await expect(page.locator('main').first()).toBeVisible({ timeout: 20_000 })
    return docLang(page)
  })
}

test.describe('the language a visitor reads in', () => {
  test.skip(!ISOLATED, 'changes the workspace main language; runs in support-isolated')

  test(
    "LANG-VIS-1 each visitor's own language: the browser's when the product has it, by region too; the main language (German) when it does not",
    { tag: ['@core', '@isolated'] },
    async ({ browser }) => {
      test.setTimeout(180_000)
      const cases: { tag: string; expect: string }[] = [
        { tag: 'en-US', expect: 'en' },
        { tag: 'fr-FR', expect: 'fr' },
        { tag: 'es-MX', expect: 'es' },
        { tag: 'uk-UA', expect: 'uk' },
        { tag: 'th-TH', expect: 'th' },
        { tag: 'ar-EG', expect: 'ar' },
        { tag: 'pt-BR', expect: 'pt-br' },
        { tag: 'pt-PT', expect: 'pt-br' },
        { tag: 'zh-CN', expect: 'zh-cn' },
        { tag: 'zh-TW', expect: 'zh-tw' },
        { tag: 'zh-HK', expect: 'zh-tw' },
        // No catalogue for Swahili or Korean: the main language, not English.
        { tag: 'sw-KE', expect: 'de' },
        { tag: 'ko-KR', expect: 'de' },
      ]
      await withSettings(hcLanguages({ main: 'de' }), async () => {
        for (const c of cases) {
          for (const path of ['/hc', '/']) {
            expect(await langOf(browser, c.tag, path), `${c.tag} on ${path}`).toEqual({
              lang: htmlLang(c.expect),
              dir: c.expect === 'ar' ? 'rtl' : 'ltr',
            })
          }
        }
        await asVisitor(browser, 'sw-KE', async (page) => {
          await page.goto('/hc')
          await expectDocIn(page, 'de')
          await snap(page, 'vis-unsupported-browser-gets-german')
        })
      })
      // With English as the main language, the same unsupported browser gets English.
      await withSettings(hcLanguages({ main: 'en' }), async () => {
        expect(await langOf(browser, 'sw-KE', '/hc')).toEqual({ lang: 'en', dir: 'ltr' })
      })
    }
  )

  test(
    'LANG-VIS-2 German for everyone: every visitor browser reads German, Arabic included; admin keeps following the browser',
    { tag: ['@core', '@isolated'] },
    async ({ browser }) => {
      test.setTimeout(180_000)
      await withSettings(hcLanguages({ main: 'de', visitors: 'main' }), async () => {
        for (const tag of ['en-US', 'fr-FR', 'ar-EG', 'zh-TW', 'sw-KE']) {
          for (const path of ['/hc', '/', '/roadmap']) {
            expect(await langOf(browser, tag, path), `${tag} on ${path}`).toEqual({
              lang: 'de',
              dir: 'ltr',
            })
          }
        }
        await asVisitor(browser, 'ar-EG', async (page) => {
          await page.goto('/hc')
          await snap(page, 'vis-german-for-everyone-arabic-browser')
        })

        // Admin: a French browser gets the French inbox, an English one English.
        for (const tag of ['fr-FR', 'en-US']) {
          const context = await browser.newContext({
            storageState: personStatePath('admin'),
            locale: tag,
            extraHTTPHeaders: { 'Accept-Language': tag },
          })
          try {
            const page = await context.newPage()
            await page.goto('/admin/inbox')
            await expect(page.locator('html')).toHaveAttribute('lang', tag.slice(0, 2), {
              timeout: 20_000,
            })
            if (tag === 'fr-FR')
              await snap(page, 'vis-admin-french-browser-under-german-for-everyone')
          } finally {
            await context.close()
          }
        }
      })
    }
  )

  test(
    'LANG-VIS-3 Arabic for everyone turns visitor pages right to left; the help center address still wins',
    { tag: ['@nightly', '@isolated'] },
    async ({ browser }) => {
      await withSettings(hcLanguages({ main: 'ar', visitors: 'main', extra: ['fr'] }), async () => {
        expect(await langOf(browser, 'en-US', '/hc')).toEqual({ lang: 'ar', dir: 'rtl' })
        expect(await langOf(browser, 'en-US', '/')).toEqual({ lang: 'ar', dir: 'rtl' })
        expect(await langOf(browser, 'en-US', '/hc/fr')).toEqual({ lang: 'fr', dir: 'ltr' })
        await asVisitor(browser, 'en-US', async (page) => {
          await page.goto('/hc')
          await snap(page, 'vis-arabic-for-everyone')
        })
      })
    }
  )

  test(
    "LANG-VIS-4 a signed-in person's own language wins over German for everyone; without one they read German",
    { tag: ['@core', '@isolated'] },
    async ({ browser, customerEmail }) => {
      const customer = await mintCustomer({ email: customerEmail, name: 'Demo User' })
      const read = async () => {
        const context = await portalContext(browser, customer)
        await context.setExtraHTTPHeaders({ 'Accept-Language': 'en-US' })
        try {
          const page = await context.newPage()
          await page.goto('/hc')
          await expect(page.locator('main').first()).toBeVisible({ timeout: 20_000 })
          const result = await docLang(page)
          await snap(page, `vis-signed-in-${result.lang}`)
          return result
        } finally {
          await context.close()
        }
      }
      await withSettings(hcLanguages({ main: 'de', visitors: 'main' }), async () => {
        expect(await read()).toEqual({ lang: 'de', dir: 'ltr' })
        await supportDb()`UPDATE "user" SET preferred_language = 'uk' WHERE id = ${customer.userUuid}`
        expect(await read()).toEqual({ lang: 'uk', dir: 'ltr' })
      })
    }
  )

  test(
    'LANG-VIS-5 the /hc/<language> address wins over the browser and over German for everyone',
    { tag: ['@nightly', '@isolated'] },
    async ({ browser }) => {
      await withSettings(
        hcLanguages({ main: 'de', visitors: 'main', extra: ['fr', 'pt-br', 'zh-cn'] }),
        async () => {
          for (const [tag, path, want] of [
            ['en-US', '/hc/fr', 'fr'],
            ['ar-EG', '/hc/pt-br', 'pt-br'],
            ['fr-FR', '/hc/zh-cn', 'zh-cn'],
            // The main language's own address is German, whatever the browser.
            ['fr-FR', '/hc/de', 'de'],
          ] as const) {
            expect(await langOf(browser, tag, path), `${tag} on ${path}`).toEqual({
              lang: htmlLang(want),
              dir: 'ltr',
            })
          }
        }
      )
    }
  )

  test(
    'LANG-VIS-6 the bare /hc sends a browser in an offered language to its page, unless the visitor chose a language or German is shown to everyone',
    { tag: ['@nightly', '@isolated'] },
    async ({ browser }) => {
      const landing = async (tag: string, cookie?: string) => {
        const context = await browser.newContext({
          locale: tag,
          extraHTTPHeaders: { 'Accept-Language': tag },
        })
        if (cookie) {
          await context.addCookies([
            { name: 'hc_locale', value: cookie, url: supportEnv().baseUrl },
          ])
        }
        try {
          const page = await context.newPage()
          await page.goto('/hc')
          await expect(page.locator('main').first()).toBeVisible({ timeout: 20_000 })
          return { path: new URL(page.url()).pathname, ...(await docLang(page)) }
        } finally {
          await context.close()
        }
      }
      await withSettings(hcLanguages({ main: 'de', extra: ['fr', 'es'] }), async () => {
        expect(await landing('fr-FR')).toEqual({ path: '/hc/fr', lang: 'fr', dir: 'ltr' })
        expect(await landing('es-AR')).toEqual({ path: '/hc/es', lang: 'es', dir: 'ltr' })
        // English is not offered: the main language's home, English menus.
        expect(await landing('en-US')).toEqual({ path: '/hc', lang: 'en', dir: 'ltr' })
        // A visitor who picked German in the switcher stays on it.
        expect(await landing('fr-FR', 'de')).toEqual({ path: '/hc', lang: 'fr', dir: 'ltr' })
      })
      await withSettings(hcLanguages({ main: 'de', visitors: 'main', extra: ['fr'] }), async () => {
        // German for everyone: the browser step is replaced, so no redirect.
        expect(await landing('fr-FR')).toEqual({ path: '/hc', lang: 'de', dir: 'ltr' })
        // A language the visitor chose in the switcher still opens.
        expect(await landing('en-US', 'fr')).toEqual({ path: '/hc/fr', lang: 'fr', dir: 'ltr' })
      })
    }
  )

  test(
    "LANG-VIS-8 the bare /hc opens a signed-in person's own language before the browser's",
    { tag: ['@core', '@isolated'] },
    async ({ browser, customerEmail }) => {
      const customer = await mintCustomer({ email: customerEmail, name: 'Demo User' })
      // The session cookie, locale and Accept-Language are all set before the first request.
      const signed = await portalContext(browser, customer)
      const session = await signed.cookies()
      await signed.close()
      const landing = async (chosen: string | null) => {
        await supportDb()`UPDATE "user" SET preferred_language = ${chosen} WHERE id = ${customer.userUuid}`
        const context = await browser.newContext({
          baseURL: supportEnv().baseUrl,
          locale: 'fr-FR',
          extraHTTPHeaders: { 'Accept-Language': 'fr-FR' },
        })
        await context.addCookies(session)
        try {
          const page = await context.newPage()
          await page.goto('/hc')
          await expect(page.locator('main').first()).toBeVisible({ timeout: 20_000 })
          return { path: new URL(page.url()).pathname, ...(await docLang(page)) }
        } finally {
          await context.close()
        }
      }
      await withSettings(hcLanguages({ main: 'en', extra: ['fr', 'uk'] }), async () => {
        // "Automatic": the browser decides.
        expect(await landing(null)).toEqual({ path: '/hc/fr', lang: 'fr', dir: 'ltr' })
        expect(await landing('uk')).toEqual({ path: '/hc/uk', lang: 'uk', dir: 'ltr' })
        // The main language, or one the help center does not offer: the main home,
        // in the person's language, never the browser's.
        expect(await landing('en')).toEqual({ path: '/hc', lang: 'en', dir: 'ltr' })
        expect(await landing('th')).toEqual({ path: '/hc', lang: 'th', dir: 'ltr' })
      })
    }
  )

  test(
    'LANG-VIS-7 the sitemap lists each page where it is canonical, with hreflang links between the language versions',
    { tag: ['@core', '@isolated'] },
    async ({ request, marker }) => {
      const collection = await seedCollection({ name: `Sitemap ${marker}` })
      await translateCollection(collection, 'fr', `Plan du site ${marker}`)
      const translated = await seedArticle(collection, {
        title: `Translated ${marker}`,
        body: 'Body.',
      })
      await translateArticle(translated, 'fr', { title: `Traduit ${marker}`, body: 'Corps.' })
      const untranslated = await seedArticle(collection, {
        title: `Untranslated ${marker}`,
        body: 'Body.',
      })
      const draftOnly = await seedArticle(collection, { title: `Draft only ${marker}`, body: 'B.' })
      await translateArticle(draftOnly, 'de', {
        title: `Nur Entwurf ${marker}`,
        body: 'B.',
        status: 'draft',
      })
      const german = await seedCollection({ name: `Deutsch ${marker}`, locale: 'de' })
      const germanArticle = await seedArticle(german, {
        title: `Auf Deutsch ${marker}`,
        body: 'Text.',
        locale: 'de',
      })

      /** loc -> { hreflang -> href } */
      const sitemap = async () => {
        const res = await request.get('/hc/sitemap.xml')
        expect(res.status()).toBe(200)
        const xml = await res.text()
        const urls = new Map<string, Record<string, string>>()
        for (const [, block] of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
          const loc = /<loc>([^<]+)<\/loc>/.exec(block)![1]
          const alternates: Record<string, string> = {}
          for (const [, lang, href] of block.matchAll(/hreflang="([^"]+)" href="([^"]+)"/g))
            alternates[lang] = href
          urls.set(new URL(loc).pathname, alternates)
        }
        return urls
      }

      await withSettings(hcLanguages({ main: 'en', extra: ['fr', 'de'] }), async () => {
        const urls = await sitemap()
        const a = (article: typeof translated, locale: string) => article.path(locale)
        // Translated: both pages, linked to each other, English the default.
        expect(urls.has(a(translated, 'en'))).toBe(true)
        const frAlternates = urls.get(a(translated, 'fr'))
        expect(frAlternates).toBeDefined()
        expect(Object.keys(frAlternates!).sort()).toEqual(['en', 'fr', 'x-default'])
        expect(new URL(frAlternates!['x-default']).pathname).toBe(a(translated, 'en'))
        // Untranslated, and only a draft in German: listed in English only.
        expect(urls.has(a(untranslated, 'en'))).toBe(true)
        expect(urls.has(a(untranslated, 'fr'))).toBe(false)
        expect(urls.has(a(draftOnly, 'en'))).toBe(true)
        expect(urls.has(a(draftOnly, 'de'))).toBe(false)
        // Text written in German is canonical on its German page.
        expect(urls.has(a(germanArticle, 'de'))).toBe(true)
        expect(urls.has(a(germanArticle, 'en'))).toBe(false)
        // Collections: French where it has a French name, never German.
        const c = (locale: string) =>
          `/hc/${locale}/collections/${collection.urlId}-${collection.slug}`
        expect(urls.has(c('en'))).toBe(true)
        expect(urls.has(c('fr'))).toBe(true)
        expect(urls.has(c('de'))).toBe(false)
        // The language homes link each other; the main language's is /hc.
        expect(Object.keys(urls.get('/hc') ?? {}).sort()).toEqual(['de', 'en', 'fr', 'x-default'])
      })

      // German as the main language: /hc is German, and the German text's own
      // page is the default.
      await withSettings(hcLanguages({ main: 'de', extra: ['en'] }), async () => {
        const urls = await sitemap()
        expect(urls.has(germanArticle.path('de'))).toBe(true)
        expect(Object.keys(urls.get('/hc') ?? {}).sort()).toEqual(['de', 'en', 'x-default'])
        expect(new URL(urls.get('/hc')!['x-default']).pathname).toBe('/hc')
        expect(urls.has('/hc/en')).toBe(true)
      })
    }
  )
})
