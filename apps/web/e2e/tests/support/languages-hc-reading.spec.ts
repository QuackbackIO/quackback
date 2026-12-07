/**
 * Reading the help center in each language it offers (area LANG-HC): the
 * address names the page's language, whatever the browser asks for; a
 * translated collection or article reads in it; an untranslated one, or one
 * with only a draft there, shows in its own language, named, with a notice;
 * related articles stay in the page's language; canonical links point at the
 * language the text is really in; search reads each language.
 *
 * Every page here is opened from a German browser, so a page that reads in its
 * address's language proves the address won.
 *
 * Set E2E_GALLERY_DIR to also save a screenshot of each result there.
 */
import { randomInt } from 'node:crypto'
import { test, expect } from '../../support/fixtures'
import { ISOLATED } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import { expectReadsInOrder } from '../../support/written-text'
import {
  asVisitor,
  catalogue,
  expectDocIn,
  hcLanguages,
  seedArticle,
  seedCollection,
  shareEmbedding,
  SAMPLE_LOCALES,
  snap,
  translateArticle,
  translateCollection,
  words,
} from '../../support/languages'

/** Each language's own words for the seeded collection and article. */
const LANGUAGES: {
  locale: string
  collection: string
  title: string
  body: string
  core?: boolean
}[] = [
  {
    locale: 'fr',
    collection: 'Premiers pas',
    title: 'Configurer votre compte',
    body: 'Ouvrez Paramètres, puis Compte.',
  },
  {
    locale: 'es',
    collection: 'Primeros pasos',
    title: 'Configura tu cuenta',
    body: 'Abre Ajustes y luego Cuenta.',
  },
  {
    locale: 'ar',
    collection: 'البدء',
    title: 'إعداد حسابك',
    body: 'افتح الإعدادات ثم الحساب.',
    core: true,
  },
  {
    locale: 'pt-br',
    collection: 'Primeiros passos',
    title: 'Configure sua conta',
    body: 'Abra Configurações e depois Conta.',
  },
  {
    locale: 'zh-cn',
    collection: '入门',
    title: '设置你的账户',
    body: '打开设置，然后打开账户。',
  },
  {
    locale: 'th',
    collection: 'เริ่มต้นใช้งาน',
    title: 'ตั้งค่าบัญชีของคุณ',
    body: 'เปิดการตั้งค่า แล้วเลือกบัญชี',
  },
  {
    locale: 'ru',
    collection: 'Начало работы',
    title: 'Настройте свою учётную запись',
    body: 'Откройте Настройки, затем Учётная запись.',
    core: true,
  },
  {
    locale: 'uk',
    collection: 'Початок роботи',
    title: 'Налаштуйте свій обліковий запис',
    body: 'Відкрийте Налаштування, потім Обліковий запис.',
  },
]

const EXTRA = LANGUAGES.map((l) => l.locale)

/** Letters of each language's own script, for a search word no other row holds. */
const ALPHABETS: Record<string, string> = {
  fr: 'àâçéèêëîïôûùüœ',
  es: 'áéíñóúü',
  ar: 'ابتثجحخدذرزسشصضطظعغفقكلمنهوي',
  'pt-br': 'ãõáâêéíóôúç',
  'zh-cn':
    '的是不了人我在有他这中大来上国个到说们为子和地出道也时年得就那要下以生会自着去之过家学对可里后小么心多天而能好都然没日于起还发成事只作当想看文无开手十用主行方又如前所本见经头面公同三已老从动两长知民样现分将外但身些与高意进把法此实回二理美点月明社',
  th: 'กขคงจฉชซญดตถทนบปผพฟภมยรลวศสหอฮ',
  ru: 'абвгдеёжзийклмнопрстуфхцчшщыэюя',
  uk: 'абвгґдеєжзиіїйклмнопрстуфхцчшщьюя',
}

function nativeWord(locale: string): string {
  const letters = [...ALPHABETS[locale]]
  return Array.from({ length: 8 }, () => letters[randomInt(letters.length)]).join('')
}

/**
 * A collection translated into `locale` with three articles: one translated,
 * one untranslated, one with only a draft there; and a second collection with
 * no translation at all.
 */
async function seedReading(marker: string, lang: (typeof LANGUAGES)[number]) {
  const translated = await seedCollection({ name: `Getting started ${marker}` })
  await translateCollection(translated, lang.locale, `${lang.collection} ${marker}`)
  const a1 = await seedArticle(translated, {
    title: `Set up your account ${marker}`,
    body: 'Open Settings, then Account.',
  })
  await translateArticle(a1, lang.locale, { title: `${lang.title} ${marker}`, body: lang.body })
  const a2 = await seedArticle(translated, {
    title: `Download an invoice ${marker}`,
    body: 'Open Billing, then Invoices.',
  })
  const a3 = await seedArticle(translated, {
    title: `Change your email ${marker}`,
    body: 'Open Profile, then Email.',
  })
  await translateArticle(a3, lang.locale, {
    title: `Draft ${lang.title} ${marker}`,
    body: 'Draft.',
    status: 'draft',
  })
  // The translated and the untranslated article share an embedding no other
  // article has, so each is the other's first related article.
  await shareEmbedding([a1.uuid, a2.uuid])
  const untranslated = await seedCollection({ name: `Billing ${marker}` })
  const b1 = await seedArticle(untranslated, {
    title: `Pay by card ${marker}`,
    body: 'Open Billing, then Cards.',
  })
  return { translated, untranslated, a1, a2, a3, b1 }
}

test.describe('the help center in each language it offers', () => {
  test.skip(!ISOLATED, 'turns on workspace-wide help center languages; runs in support-isolated')

  // Each page is opened from a German browser on an English help center, so
  // the sampled languages left to walk are the others.
  for (const lang of LANGUAGES.filter((l) =>
    (SAMPLE_LOCALES as readonly string[]).includes(l.locale)
  )) {
    test(
      `LANG-HC-1 ${lang.locale}: /hc/${lang.locale} reads in ${lang.locale} from a German browser, untranslated items named, with notices and canonical links`,
      { tag: lang.core ? ['@core', '@isolated'] : ['@nightly', '@isolated'] },
      async ({ browser, marker }) => {
        test.slow()
        const L = lang.locale
        const seeded = await seedReading(marker, lang)
        const english = catalogue(L)['portal.hc.language.en']
        const notice = (kind: 'article' | 'collection') =>
          words(L, `portal.hc.fallback.${kind}`, { language: english })

        await withSettings(hcLanguages({ extra: EXTRA }), () =>
          asVisitor(browser, 'de-DE', async (page) => {
            // The home in the address's language: the translated collection
            // in it, the other in English, named.
            await page.goto(`/hc/${L}`)
            await expectDocIn(page, L)
            const card = page.getByRole('link', {
              name: new RegExp(`${lang.collection} ${marker}`),
            })
            await expect(card).toBeVisible({ timeout: 20_000 })
            await expect(card.getByTestId('hc-language-label')).toHaveCount(0)
            const other = page.getByRole('link', { name: new RegExp(`Billing ${marker}`) })
            await expect(other.getByTestId('hc-language-label')).toHaveText(english)
            await expect(other.getByRole('heading', { name: `Billing ${marker}` })).toHaveAttribute(
              'lang',
              'en'
            )
            await snap(page, `hc-${L}-home`)

            // The translated collection lists the translated article as it
            // is, and the untranslated and draft-only ones in English, named.
            await card.click()
            await expect(page).toHaveURL(
              new RegExp(`/hc/${L}/collections/${seeded.translated.urlId}-`)
            )
            await expect(page.getByTestId('hc-fallback-notice')).toHaveCount(0)
            const row = (title: string) => page.getByRole('link', { name: new RegExp(title) })
            await expect(row(`${lang.title} ${marker}`)).toBeVisible()
            await expect(
              row(`${lang.title} ${marker}`).getByTestId('hc-language-label')
            ).toHaveCount(0)
            await expect(row(seeded.a2.title).getByTestId('hc-language-label')).toHaveText(english)
            await expect(row(seeded.a3.title).getByTestId('hc-language-label')).toHaveText(english)
            await expect(page.getByText(`Draft ${lang.title} ${marker}`)).toHaveCount(0)
            await snap(page, `hc-${L}-collection`)

            // The translated article: its own text, the page's own words,
            // canonical on itself, related articles in the page's language.
            await page.goto(seeded.a1.path(L))
            await expectDocIn(page, L)
            await expect(
              page.getByRole('heading', { level: 1, name: `${lang.title} ${marker}` })
            ).toBeVisible()
            await expect(page.locator('main').getByText(lang.body)).toBeVisible()
            await expect(page.getByTestId('hc-fallback-notice')).toHaveCount(0)
            await expect(
              page.getByText(catalogue(L)['portal.hc.articleFeedback.question'], { exact: true })
            ).toBeVisible()
            await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
              'href',
              new RegExp(`/hc/${L}/articles/${seeded.a1.urlId}-${seeded.a1.slug}$`)
            )
            const related = page.locator('section[aria-labelledby="hc-related"]')
            await expect(related.getByRole('heading', { level: 2 })).toHaveText(
              catalogue(L)['portal.hc.relatedArticles.title']
            )
            const relatedA2 = related.getByRole('link', { name: new RegExp(seeded.a2.title) })
            await expect(relatedA2).toHaveAttribute('href', seeded.a2.path(L))
            await expect(relatedA2.getByTestId('hc-language-label')).toHaveText(english)
            await snap(page, `hc-${L}-translated-article`)

            // The untranslated article opens at its address in the page's
            // language, in English with a notice, canonical on the English page.
            const response = await page.goto(seeded.a2.path(L))
            expect(response?.status()).toBe(200)
            await expectDocIn(page, L)
            const h1 = page.getByRole('heading', { level: 1, name: seeded.a2.title })
            await expect(h1).toHaveAttribute('lang', 'en')
            // Read in its own language's direction, on the page's side.
            await expect(h1).toHaveAttribute('dir', 'ltr')
            if (L === 'ar') {
              await expectReadsInOrder('ar fallback title', h1, seeded.a2.title, { rtl: true })
            }
            await expect(page.getByTestId('hc-fallback-notice')).toHaveText(notice('article'))
            await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
              'href',
              new RegExp(`/hc/en/articles/${seeded.a2.urlId}-${seeded.a2.slug}$`)
            )
            await snap(page, `hc-${L}-untranslated-article`)

            // Only a draft in the language counts as no version.
            await page.goto(seeded.a3.path(L))
            await expect(
              page.getByRole('heading', { level: 1, name: seeded.a3.title })
            ).toHaveAttribute('lang', 'en')
            await expect(page.getByTestId('hc-fallback-notice')).toHaveText(notice('article'))
            await expect(page.getByText(`Draft ${lang.title} ${marker}`)).toHaveCount(0)

            // The untranslated collection says so too.
            await page.goto(
              `/hc/${L}/collections/${seeded.untranslated.urlId}-${seeded.untranslated.slug}`
            )
            await expect(page.getByTestId('hc-fallback-notice')).toHaveText(notice('collection'))
            await expect(row(seeded.b1.title).getByTestId('hc-language-label')).toHaveText(english)
            await snap(page, `hc-${L}-untranslated-collection`)
          })
        )
      }
    )
  }

  test(
    "LANG-HC-2 search reads each language: a word in the language's own script finds its title, and a language the help center does not offer reads the main language",
    { tag: ['@nightly', '@isolated'] },
    async ({ request, marker }) => {
      const collection = await seedCollection({ name: `Search ${marker}` })
      const article = await seedArticle(collection, {
        title: `Reset your password ${marker}`,
        body: 'Open Security, then Password.',
      })
      // A word made of each language's own letters, found in no other row.
      const word = new Map(LANGUAGES.map((l) => [l.locale, nativeWord(l.locale)]))
      for (const lang of LANGUAGES) {
        await translateArticle(article, lang.locale, {
          title: `${lang.title} ${word.get(lang.locale)} ${marker}`,
          body: lang.body,
        })
      }
      const search = async (q: string, locale?: string) => {
        const params = new URLSearchParams({ q, ...(locale ? { locale } : {}) })
        const res = await request.get(`/api/widget/kb-search?${params}`)
        expect(res.ok(), await res.text()).toBe(true)
        const { data } = (await res.json()) as { data: { articles: { title: string }[] } }
        return data.articles.map((a) => a.title)
      }
      await withSettings(hcLanguages({ extra: EXTRA.filter((l) => l !== 'uk') }), async () => {
        for (const lang of LANGUAGES.filter((l) => l.locale !== 'uk')) {
          const title = `${lang.title} ${word.get(lang.locale)} ${marker}`
          expect(await search(word.get(lang.locale)!, lang.locale), lang.locale).toContain(title)
          expect(await search(marker, lang.locale), lang.locale).toContain(title)
        }
        // Ukrainian is not offered here: its search reads the main language.
        const uk = await search(marker, 'uk')
        expect(uk).toContain(article.title)
        expect(uk.some((t) => t.startsWith(LANGUAGES.at(-1)!.title))).toBe(false)
        // No locale: the main language.
        expect(await search(marker)).toContain(article.title)
      })
    }
  )

  test(
    'LANG-HC-3 the search box on /hc/fr finds the French title and opens its French page',
    { tag: ['@nightly', '@isolated'] },
    async ({ browser, marker }) => {
      const collection = await seedCollection({ name: `Search box ${marker}` })
      const article = await seedArticle(collection, {
        title: `Export your data ${marker}`,
        body: 'Open Data, then Export.',
      })
      const frTitle = `Exporter vos données ${marker}`
      await translateArticle(article, 'fr', { title: frTitle, body: 'Ouvrez Données.' })
      await withSettings(hcLanguages({ extra: ['fr'] }), () =>
        asVisitor(browser, 'en-US', async (page) => {
          await page.goto('/hc/fr')
          const box = page.getByRole('searchbox').first()
          await expect(box).toHaveAttribute(
            'placeholder',
            catalogue('fr')['portal.hc.search.placeholder']
          )
          const hit = page
            .getByRole('search')
            .getByRole('button', { name: new RegExp(frTitle) })
            .first()
          // The box is server rendered: what is typed before hydration is not
          // searched, so type again until the results answer.
          await expect(async () => {
            await box.fill('')
            await box.fill(marker)
            await expect(hit).toBeVisible({ timeout: 5_000 })
          }).toPass({ timeout: 30_000 })
          await snap(page, 'hc-fr-search')
          await hit.click()
          await expect(page).toHaveURL(new RegExp(`/hc/fr/articles/${article.urlId}-`))
          await expect(page.getByRole('heading', { level: 1, name: frTitle })).toBeVisible()
        })
      )
    }
  )

  test(
    'LANG-HC-4 an address names a language the help center does not offer: it opens in the main language',
    { tag: ['@nightly', '@isolated'] },
    async ({ browser, marker }) => {
      const collection = await seedCollection({ name: `Not offered ${marker}` })
      const article = await seedArticle(collection, {
        title: `Invite a teammate ${marker}`,
        body: 'Open Members.',
      })
      await translateArticle(article, 'es', {
        title: `Invita a un compañero ${marker}`,
        body: 'Abre Miembros.',
      })
      await withSettings(hcLanguages({ extra: ['fr'] }), () =>
        asVisitor(browser, 'es-ES', async (page) => {
          // Spanish has a version, but the help center does not offer Spanish,
          // so its address moves to the main language's.
          const moved = async (path: string) => {
            const res = await page.request.get(path, { maxRedirects: 0 })
            return { status: res.status(), location: res.headers()['location'] }
          }
          expect(await moved(article.path('es'))).toEqual({
            status: 301,
            location: article.path('en'),
          })
          expect(await moved('/hc/es')).toEqual({ status: 301, location: '/hc' })
          // A segment that is not a language is still not found.
          expect((await moved('/hc/zzz')).status).toBe(404)
          // Following the move opens the main language's page.
          const res = await page.goto(article.path('es'))
          expect(res?.status()).toBe(200)
          await expect(page).toHaveURL(new RegExp(`${article.path('en')}$`))
          await expect(page.getByRole('heading', { level: 1, name: article.title })).toBeVisible()
        })
      )
    }
  )
})
