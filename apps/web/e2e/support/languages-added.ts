/**
 * The end-to-end checks every added interface language gets (area LANG-ADD),
 * written once and run per language from its own spec
 * (e2e/tests/support/languages-add-<code>.spec.ts):
 *
 * - LANG-ADD-1: a browser in the language gets the portal, the help center
 *   and the widget in it, with its `lang` and `dir`; a teammate who chose it
 *   gets the admin home in it.
 * - LANG-ADD-2: a reply email in it.
 * - LANG-ADD-3: help center keyword search finds an article written in it
 *   (by a word inside the text for a language matched by substring).
 * - LANG-ADD-4: the portal, help center and widget lay out in its direction
 *   (a right-to-left language mirrors them) and never scroll sideways.
 *
 * Set E2E_GALLERY_DIR to also save a screenshot of each page there.
 */
import { randomBytes } from 'node:crypto'
import type { FrameLocator, Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { ISOLATED, ISOLATED_SKIP } from './automation'
import { withSettings } from './isolated-settings'
import {
  agentReply,
  apiAs,
  mailText,
  personalKeyFor,
  seedConversation,
  seedCustomer,
  waitForMailMatching,
} from './email-journeys'
import { emailWords, expectMailIn, setPersonLanguage } from './languages-people'
import { adminPage, expectNoSidewaysScroll, openAdminIn } from './languages-admin'
import {
  expectDocIn,
  hcLanguages,
  htmlLang,
  openHelpWidget,
  RTL_LOCALES,
  seedArticle,
  seedCollection,
  snap,
  visitorContext,
  words,
} from './languages'
import { LANGUAGES } from '../../src/lib/shared/languages'
import type { SupportedLocale } from '../../src/lib/shared/i18n'

export interface AddedLanguage {
  code: SupportedLocale
  /** A browser tag for the language, region included (`ja-JP`). */
  tag: string
  /** An article written in the language, and keyword searches for it. */
  article: {
    collection: string
    title: string
    body: string
    /** A word from the body that finds the article. */
    query: string
    /** A word in the language the article does not hold. */
    miss: string
  }
}

const WORKSPACE = 'Acme Corp'

/**
 * Catalogue words as mailText reads them: it drops the invisible characters
 * of the preheader padding, which include the zero-width non-joiner Persian
 * writes inside words (گفت‌وگو).
 */
const asMailText = (text: string) => text.replace(/[\u200b-\u200f]/g, '')
const ADMIN_NAME = 'Ada Admin'

/** The widget's Help tab reads in `locale`, with its direction. */
async function expectWidgetIn(widget: FrameLocator, locale: string): Promise<void> {
  await expect(widget.getByText(words(locale, 'widget.help.browseCollections'))).toBeVisible({
    timeout: 20_000,
  })
  await expect(widget.locator('html')).toHaveAttribute('lang', htmlLang(locale))
  await expect(widget.locator('html')).toHaveAttribute(
    'dir',
    RTL_LOCALES.has(locale) ? 'rtl' : 'ltr'
  )
}

async function left(locator: Locator): Promise<number> {
  const box = await locator.boundingBox()
  if (!box) throw new Error('not laid out')
  return box.x
}

/**
 * The portal header's first navigation link sits at the start of the line:
 * nearer the left edge than its last one in a left-to-right language, nearer
 * the right edge in a right-to-left one.
 */
async function expectHeaderFlow(page: Page, locale: string): Promise<void> {
  const feedback = page.getByRole('link', { name: words(locale, 'portal.header.nav.feedback') })
  const changelog = page.getByRole('link', { name: words(locale, 'portal.header.nav.changelog') })
  await expect(feedback.first()).toBeVisible({ timeout: 20_000 })
  await expect(changelog.first()).toBeVisible()
  const [first, last] = [await left(feedback.first()), await left(changelog.first())]
  if (RTL_LOCALES.has(locale))
    expect(first, 'Feedback sits right of Changelog').toBeGreaterThan(last)
  else expect(first, 'Feedback sits left of Changelog').toBeLessThan(last)
}

async function seedSearchArticle(language: AddedLanguage) {
  const collection = await seedCollection({
    name: language.article.collection,
    locale: language.code,
  })
  return seedArticle(collection, {
    title: `${language.article.title} ${randomBytes(2).toString('hex')}`,
    body: language.article.body,
    locale: language.code,
  })
}

async function searchTitles(page: Page, query: string): Promise<string[]> {
  const res = await page.request.get(`/api/widget/kb-search?${new URLSearchParams({ q: query })}`)
  expect(res.ok()).toBe(true)
  const { data } = (await res.json()) as { data: { articles: { title: string }[] } }
  return data.articles.map((article) => article.title)
}

/** The help center on with English as the main language, and the widget's Help tab. */
const VISITOR_PAGES = { ...hcLanguages({ main: 'en' }), widget_config: { 'tabs.help': true } }

/** Registers LANG-ADD-1 to LANG-ADD-4 for one added language. */
export function addedLanguageTests(language: AddedLanguage): void {
  const { code, tag } = language
  const name = LANGUAGES[code].english

  test.describe(`${name} as an added language`, { tag: '@isolated' }, () => {
    test.describe.configure({ timeout: 120_000 })
    test.beforeEach(() => {
      test.skip(!ISOLATED, ISOLATED_SKIP)
    })

    test(
      `LANG-ADD-1-${code} a ${name} browser gets the portal, help center and widget in ${name}; a teammate who chose it gets the admin home in it`,
      { tag: '@core' },
      async ({ browser, newTeammate, marker }) => {
        await withSettings(VISITOR_PAGES, async () => {
          // An English collection: the help center's main language is English.
          const collection = await seedCollection({ name: `Getting started ${marker}` })
          await seedArticle(collection, { title: `Start here ${marker}`, body: 'Open Settings.' })
          const context = await visitorContext(browser, tag)
          try {
            const page = await context.newPage()
            await page.goto('/')
            await expectDocIn(page, code)
            await expect(
              page.getByRole('link', { name: words(code, 'portal.header.nav.roadmap') }).first()
            ).toBeVisible({ timeout: 20_000 })
            await snap(page, `add-${code}-portal`)

            await page.goto('/hc')
            await expectDocIn(page, code)
            await expect(
              page.getByText(words(code, 'portal.hc.home.browseByTopic')).first()
            ).toBeVisible({ timeout: 20_000 })
            await snap(page, `add-${code}-help-center`)

            const widget = await openHelpWidget(page)
            await expectWidgetIn(widget, code)
            await snap(page, `add-${code}-widget`)
          } finally {
            await context.close()
          }

          const admin = await adminPage(browser, newTeammate, { chosen: code })
          try {
            await openAdminIn(admin.page, '/admin', code)
            await snap(admin.page, `add-${code}-admin-home`)
          } finally {
            await admin.context.close()
          }
        })
      }
    )

    test(
      `LANG-ADD-2-${code} a customer who chose ${name} gets a reply email in ${name}, the reply as written`,
      { tag: '@core' },
      async ({ playwright, baseURL, people, marker, customerEmail }) => {
        const customer = await seedCustomer(customerEmail, 'Demo User')
        await setPersonLanguage(customer.userUuid, { chosen: code })
        const conversation = await seedConversation({
          visitorPrincipalUuid: customer.principalUuid,
          subject: null,
          message: `Where is my order ${marker}?`,
        })
        const api = await apiAs(playwright, baseURL!, personalKeyFor(people.people.admin.email))
        try {
          const reply = `Your order ships tomorrow ${marker}`
          await agentReply(api, conversation.id, reply)
          const mail = await waitForMailMatching({ to: customerEmail, body: reply })
          const text = mailText(mail)
          expect(text).toContain(reply)
          expect(text).toContain(
            asMailText(
              emailWords(code, 'email.conversation.personReplied', {
                name: ADMIN_NAME,
                workspace: WORKSPACE,
              })
            )
          )
          expect(text).toContain(asMailText(emailWords(code, 'email.conversation.view')))
          expect(text).not.toContain(emailWords('en', 'email.conversation.view'))
          expect(mail.Subject).toBe(
            emailWords(code, 'email.conversation.replyFrom', { workspace: WORKSPACE })
          )
          expectMailIn(mail, code)
        } finally {
          await api.dispose()
        }
      }
    )

    test(
      `LANG-ADD-3-${code} a ${name} help center finds an article written in ${name} by a word in its text`,
      { tag: '@core' },
      async ({ browser }) => {
        const article = await seedSearchArticle(language)
        await withSettings(hcLanguages({ main: code }), async () => {
          const context = await visitorContext(browser, tag)
          try {
            const page = await context.newPage()
            expect(await searchTitles(page, language.article.query)).toContain(article.title)
            expect(await searchTitles(page, language.article.miss)).not.toContain(article.title)
          } finally {
            await context.close()
          }
        })
      }
    )

    test(
      `LANG-ADD-4-${code} the portal, help center and widget lay out ${LANGUAGES[code].dir === 'rtl' ? 'right to left' : 'left to right'} in ${name} and never scroll sideways`,
      { tag: '@core' },
      async ({ browser, marker }) => {
        await withSettings(VISITOR_PAGES, async () => {
          // An English collection: the help center's main language is English.
          const collection = await seedCollection({ name: `Getting started ${marker}` })
          await seedArticle(collection, { title: `Start here ${marker}`, body: 'Open Settings.' })
          for (const viewport of [
            { width: 1280, height: 800 },
            { width: 390, height: 844 },
          ]) {
            const context = await visitorContext(browser, tag)
            try {
              const page = await context.newPage()
              await page.setViewportSize(viewport)
              await page.goto('/')
              await expectDocIn(page, code)
              if (viewport.width > 1000) await expectHeaderFlow(page, code)
              await expectNoSidewaysScroll(page)
              await page.goto('/hc')
              await expectDocIn(page, code)
              await expect(
                page.getByText(words(code, 'portal.hc.home.browseByTopic')).first()
              ).toBeVisible({ timeout: 20_000 })
              await expectNoSidewaysScroll(page)
              await snap(page, `add-${code}-help-center-${viewport.width}`)
              const widget = await openHelpWidget(page)
              await expectWidgetIn(widget, code)
              await expect(widget.locator('body')).toHaveCSS(
                'direction',
                RTL_LOCALES.has(code) ? 'rtl' : 'ltr'
              )
              const sideways = await widget
                .locator('html')
                .evaluate((html) => html.scrollWidth - html.clientWidth)
              expect(sideways, 'the widget scrolls sideways').toBeLessThanOrEqual(0)
              await snap(page, `add-${code}-widget-${viewport.width}`)
            } finally {
              await context.close()
            }
          }
        })
      }
    )
  })
}
