/**
 * Each language the product adds reads everywhere a person sees it (area
 * LANG-ADD): a browser in the language gets the portal, help center, widget
 * and, for a teammate who chose it, the admin in it, with its `lang` and
 * direction and no sideways scroll (LANG-ADD-1); a person who chose it gets
 * emails in it (LANG-ADD-2); help center keyword search finds an article
 * written in it and not one missing the word (LANG-ADD-3). No language here
 * is written right to left, so LANG-ADD-4 (mirroring) has no case in this
 * file.
 *
 * One row per language in LANGUAGES; a new language appends its row.
 * Set E2E_GALLERY_DIR to also save a screenshot of each surface there.
 */
import type { APIRequestContext } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import {
  agentReply,
  apiAs,
  mailText,
  personalKeyFor,
  seedConversation,
  seedCustomer,
} from '../../support/email-journeys'
import { waitForMailWhere } from '../../support/sla-csat'
import {
  asVisitor,
  catalogue,
  expectDocIn,
  hcLanguages,
  htmlLang,
  openHelpWidget,
  seedArticle,
  seedCollection,
  snap,
  visitorContext,
} from '../../support/languages'
import { adminPage, expectAdminIn, expectNoSidewaysScroll } from '../../support/languages-admin'
import { supportDb } from '../../support/db'
import {
  emailWords,
  expectMailIn,
  setPersonLanguage,
  workspaceName,
} from '../../support/languages-people'

interface NewLanguage {
  code: string
  /** The browser language a visitor in it sends. */
  tag: string
  /**
   * An article in the language, a query that finds it, and a query that
   * must not. Where the language has a stemmer (its `regconfig` is not
   * `simple`) the query is another form of one of the article's words, found
   * only by the language's word rules; otherwise it is a word as written.
   */
  search: { title: string; body: string; query: string; miss: string }
}

const LANGUAGES: NewLanguage[] = [
  {
    code: 'cs',
    tag: 'cs-CZ',
    search: {
      title: 'Změna hesla',
      body: 'Heslo se mění v nastavení profilu.',
      query: 'hesla',
      miss: 'faktura',
    },
  },
  {
    code: 'sk',
    tag: 'sk-SK',
    search: {
      title: 'Zmena hesla',
      body: 'Heslo sa mení v nastaveniach profilu.',
      query: 'hesla',
      miss: 'faktúra',
    },
  },
  {
    code: 'el',
    tag: 'el-GR',
    search: {
      title: 'Ρύθμιση ειδοποιήσεων',
      body: 'Οι ειδοποιήσεις αλλάζουν από τις ρυθμίσεις.',
      query: 'ειδοποίηση',
      miss: 'τιμολόγιο',
    },
  },
  {
    code: 'bg',
    tag: 'bg-BG',
    search: {
      title: 'Смяна на паролата',
      body: 'Паролата се сменя от настройките на профила.',
      query: 'паролата',
      miss: 'фактура',
    },
  },
  {
    code: 'hr',
    tag: 'hr-HR',
    search: {
      title: 'Promjena lozinke',
      body: 'Lozinka se mijenja u postavkama profila.',
      query: 'lozinke',
      miss: 'faktura',
    },
  },
  {
    code: 'sr',
    tag: 'sr-RS',
    search: {
      title: 'Промена лозинке',
      body: 'Лозинка се мења у подешавањима профила.',
      query: 'лозинку',
      miss: 'фактура',
    },
  },
  {
    code: 'bs',
    tag: 'bs-BA',
    search: {
      title: 'Promjena lozinke',
      body: 'Lozinka se mijenja u postavkama profila.',
      query: 'lozinke',
      miss: 'faktura',
    },
  },
  {
    code: 'sl',
    tag: 'sl-SI',
    search: {
      title: 'Sprememba gesla',
      body: 'Geslo se spremeni v nastavitvah profila.',
      query: 'gesla',
      miss: 'račun',
    },
  },
  {
    code: 'lt',
    tag: 'lt-LT',
    search: {
      title: 'Pranešimų nustatymai',
      body: 'Pranešimai keičiami nustatymuose.',
      query: 'pranešimas',
      miss: 'sąskaita',
    },
  },
  {
    code: 'lv',
    tag: 'lv-LV',
    search: {
      title: 'Paroles maiņa',
      body: 'Parole tiek mainīta profila iestatījumos.',
      query: 'paroles',
      miss: 'rēķins',
    },
  },
  {
    code: 'et',
    tag: 'et-EE',
    search: {
      title: 'Parooli muutmine',
      body: 'Parool muudetakse profiili seadetes.',
      query: 'parooli',
      miss: 'arve',
    },
  },
  {
    code: 'ca',
    tag: 'ca-ES',
    search: {
      title: 'Configurar les notificacions',
      body: 'Les notificacions es canvien a la configuració.',
      query: 'notificació',
      miss: 'factura',
    },
  },
  {
    code: 'sw',
    tag: 'sw-KE',
    search: {
      title: 'Kubadilisha nenosiri',
      body: 'Nenosiri hubadilishwa katika mipangilio ya wasifu.',
      query: 'nenosiri',
      miss: 'ankara',
    },
  },
  {
    code: 'mn',
    tag: 'mn-MN',
    search: {
      title: 'Нууц үг солих',
      body: 'Нууц үгийг профайлын тохиргооноос солино.',
      query: 'нууц',
      miss: 'нэхэмжлэх',
    },
  },
  {
    code: 'uz',
    tag: 'uz-UZ',
    search: {
      title: 'Parolni oʻzgartirish',
      body: 'Parol profil sozlamalarida oʻzgartiriladi.',
      query: 'parolni',
      miss: 'hisob',
    },
  },
]

/** The widget's Help tab, so the help widget opens. */
const HELP_TAB = { 'tabs.help': true }

/**
 * Deletes the articles (and their collections) an earlier LANG-ADD-3 run in
 * this language left, which read the same apart from the marker: once a page
 * of results holds only those, the one a run seeds drops off it.
 */
async function deleteEarlierSearchArticles(title: string, locale: string): Promise<void> {
  const sql = supportDb()
  const pattern = `${title.replace(/[\\%_]/g, '\\$&')} e2e-lang-add-3-%`
  await sql`UPDATE kb_categories SET deleted_at = NOW()
    WHERE deleted_at IS NULL AND id IN (
      SELECT category_id FROM kb_articles WHERE locale = ${locale} AND title LIKE ${pattern})`
  await sql`UPDATE kb_articles SET deleted_at = NOW()
    WHERE deleted_at IS NULL AND locale = ${locale} AND title LIKE ${pattern}`
}

async function searchTitles(request: APIRequestContext, query: string): Promise<string[]> {
  const res = await request.get(`/api/widget/kb-search?${new URLSearchParams({ q: query })}`)
  expect(res.ok()).toBe(true)
  const { data } = (await res.json()) as { data: { articles: { title: string }[] } }
  return data.articles.map((article) => article.title)
}

for (const language of LANGUAGES) {
  const { code, tag } = language

  test.describe(`a new language: ${code}`, () => {
    test(
      `LANG-ADD-1 ${code}: a browser in it gets the portal, help center and widget in it, and a teammate who chose it the admin, left to right with no sideways scroll`,
      { tag: ['@nightly', '@isolated'] },
      async ({ browser, newTeammate, marker }) => {
        test.skip(
          !ISOLATED,
          'turns on the help center and its Messenger tab; runs in support-isolated'
        )
        test.setTimeout(120_000)
        const words = catalogue(code)
        // Something to browse, so the widget's Help tab lists collections.
        const collection = await seedCollection({ name: `Getting started ${marker}` })
        await seedArticle(collection, {
          title: `Set up your account ${marker}`,
          body: 'Open Settings.',
        })
        await withSettings(
          { ...hcLanguages({ main: 'en' }), widget_config: HELP_TAB },
          async () => {
            await asVisitor(browser, tag, async (page) => {
              for (const [path, name] of [
                ['/', 'portal'],
                ['/hc', 'help-center'],
              ] as const) {
                await page.goto(path)
                await expectDocIn(page, code)
                await expect(
                  page.getByRole('link', { name: words['portal.header.nav.help'] }).first()
                ).toBeVisible({ timeout: 20_000 })
                await expectNoSidewaysScroll(page)
                await snap(page, `add-${code}-${name}`)
              }
            })

            const context = await visitorContext(browser, tag)
            try {
              const page = await context.newPage()
              const widget = await openHelpWidget(page)
              await expect(widget.getByText(words['widget.help.browseCollections'])).toBeVisible({
                timeout: 20_000,
              })
              await expect(widget.locator('html')).toHaveAttribute('lang', htmlLang(code))
              await expect(widget.locator('html')).toHaveAttribute('dir', 'ltr')
              await snap(page, `add-${code}-widget`)
            } finally {
              await context.close()
            }
          }
        )

        const admin = await adminPage(browser, newTeammate, { chosen: code })
        try {
          await admin.page.goto('/admin')
          await expectAdminIn(admin.page, code, true)
          await expectNoSidewaysScroll(admin.page)
          await snap(admin.page, `add-${code}-admin-home`)
        } finally {
          await admin.context.close()
        }
      }
    )

    test(
      `LANG-ADD-2 ${code}: a person who chose it gets a reply email in it`,
      { tag: '@core' },
      async ({ playwright, baseURL, marker, customerEmail }) => {
        const api = await apiAs(
          playwright,
          baseURL!,
          personalKeyFor('e2e-support-admin@example.com')
        )
        try {
          const customer = await seedCustomer(customerEmail, 'Demo User')
          await setPersonLanguage(customer.userUuid, { chosen: code })
          const conversation = await seedConversation({
            visitorPrincipalUuid: customer.principalUuid,
            subject: null,
            message: `Where is my order ${marker}?`,
          })
          const reply = `On its way ${marker}`
          await agentReply(api, conversation.id, reply)
          const subject = emailWords(code, 'email.conversation.replyFrom', {
            workspace: await workspaceName(),
          })
          const mail = await waitForMailWhere(
            customerEmail,
            `the ${code} reply`,
            (m) => m.Subject === subject && m.HTML.includes(reply)
          )
          expect(mailText(mail)).toContain(emailWords(code, 'email.conversation.view'))
          expectMailIn(mail, code)
        } finally {
          await api.dispose()
        }
      }
    )

    test(
      `LANG-ADD-3 ${code}: help center keyword search finds an article written in it`,
      { tag: ['@nightly', '@isolated'] },
      async ({ request, marker }) => {
        test.skip(!ISOLATED, 'changes the help center main language; runs in support-isolated')
        const { search } = language
        await deleteEarlierSearchArticles(search.title, code)
        const collection = await seedCollection({ name: `${marker} ${code}`, locale: code })
        const title = `${search.title} ${marker}`
        await seedArticle(collection, { title, body: search.body, locale: code })
        await withSettings(hcLanguages({ main: code }), async () => {
          expect(await searchTitles(request, search.query)).toContain(title)
          expect(await searchTitles(request, search.miss)).not.toContain(title)
        })
      }
    )
  })
}
