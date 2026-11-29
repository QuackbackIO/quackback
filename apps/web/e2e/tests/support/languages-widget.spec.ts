/**
 * The widget's Help tab follows the same language rules as the help center
 * (area LANG-W): menus in the visitor's browser language, else the main
 * language; "<main> for everyone" for every browser; the host page's own
 * `locale` before both; articles in the menus' language where the help center
 * offers it, else in their own language with a notice; search in it too.
 *
 * Set E2E_GALLERY_DIR to also save a screenshot of each result there.
 */
import type { Browser, FrameLocator, Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import {
  catalogue,
  hcLanguages,
  htmlLang,
  openHelpWidget,
  seedArticle,
  seedCollection,
  snap,
  translateArticle,
  translateCollection,
  visitorContext,
} from '../../support/languages'

const HELP_TAB = { 'tabs.help': true }

async function helpWidget<T>(
  browser: Browser,
  tag: string,
  opts: { locale?: string },
  body: (widget: FrameLocator, page: Page) => Promise<T>
): Promise<T> {
  const context = await visitorContext(browser, tag)
  try {
    const page = await context.newPage()
    const widget = await openHelpWidget(page, opts)
    return await body(widget, page)
  } finally {
    await context.close()
  }
}

/** Expect the widget's own words in `locale`, with its direction. */
async function expectWidgetIn(widget: FrameLocator, locale: string): Promise<void> {
  await expect(widget.getByText(catalogue(locale)['widget.help.browseCollections'])).toBeVisible({
    timeout: 20_000,
  })
  await expect(widget.locator('html')).toHaveAttribute('lang', htmlLang(locale))
  await expect(widget.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr')
}

const TRANSLATIONS: {
  locale: string
  tag: string
  collection: string
  title: string
  body: string
}[] = [
  {
    locale: 'fr',
    tag: 'fr-FR',
    collection: 'Premiers pas',
    title: 'Configurer votre compte',
    body: 'Ouvrez Paramètres.',
  },
  {
    locale: 'es',
    tag: 'es-ES',
    collection: 'Primeros pasos',
    title: 'Configura tu cuenta',
    body: 'Abre Ajustes.',
  },
  {
    locale: 'ar',
    tag: 'ar-EG',
    collection: 'البدء',
    title: 'إعداد حسابك',
    body: 'افتح الإعدادات.',
  },
  {
    locale: 'pt-br',
    tag: 'pt-BR',
    collection: 'Primeiros passos',
    title: 'Configure sua conta',
    body: 'Abra Configurações.',
  },
  { locale: 'zh-cn', tag: 'zh-CN', collection: '入门', title: '设置你的账户', body: '打开设置。' },
  {
    locale: 'th',
    tag: 'th-TH',
    collection: 'เริ่มต้นใช้งาน',
    title: 'ตั้งค่าบัญชีของคุณ',
    body: 'เปิดการตั้งค่า',
  },
  {
    locale: 'uk',
    tag: 'uk-UA',
    collection: 'Початок роботи',
    title: 'Налаштуйте обліковий запис',
    body: 'Відкрийте Налаштування.',
  },
]

test.describe("the widget's Help tab in each language", () => {
  test.skip(!ISOLATED, 'changes the workspace main language; runs in support-isolated')

  test(
    'LANG-W-1 German main language: an English browser gets English menus over the German articles, an unsupported browser German menus, an Arabic one Arabic right to left',
    { tag: ['@core', '@isolated'] },
    async ({ browser, marker }) => {
      test.slow()
      const collection = await seedCollection({ name: `Erste Schritte ${marker}`, locale: 'de' })
      const article = await seedArticle(collection, {
        title: `Passwort ändern ${marker}`,
        body: 'Öffne die Einstellungen.',
        locale: 'de',
      })
      await withSettings({ ...hcLanguages({ main: 'de' }), widget_config: HELP_TAB }, async () => {
        for (const [tag, ui] of [
          ['en-US', 'en'],
          ['sw-KE', 'de'],
          ['ar-EG', 'ar'],
        ] as const) {
          await helpWidget(browser, tag, {}, async (widget, page) => {
            await expectWidgetIn(widget, ui)
            await widget.getByText(collection.name).click()
            await widget.getByText(article.title).click()
            await expect(widget.getByText(article.body)).toBeVisible({ timeout: 15_000 })
            // The article is in the main language: no notice.
            await expect(widget.getByTestId('widget-help-untranslated')).toHaveCount(0)
            await snap(page, `w-german-main-${tag}`)
          })
        }
      })
    }
  )

  test(
    "LANG-W-2 German for everyone: every browser gets German menus; the host page's locale still wins",
    { tag: ['@core', '@isolated'] },
    async ({ browser, marker }) => {
      test.slow()
      const collection = await seedCollection({ name: `Account ${marker}` })
      await translateCollection(collection, 'fr', `Compte ${marker}`)
      await seedArticle(collection, { title: `Close your account ${marker}`, body: 'Contact us.' })
      await withSettings(
        {
          ...hcLanguages({ main: 'de', visitors: 'main', extra: ['fr'] }),
          widget_config: HELP_TAB,
        },
        async () => {
          for (const tag of ['en-US', 'fr-FR', 'ar-EG']) {
            await helpWidget(browser, tag, {}, async (widget, page) => {
              await expectWidgetIn(widget, 'de')
              if (tag === 'ar-EG') await snap(page, 'w-german-for-everyone-arabic-browser')
            })
          }
          // The host page says French: French menus and the French collection name.
          await helpWidget(browser, 'en-US', { locale: 'fr' }, async (widget, page) => {
            await expectWidgetIn(widget, 'fr')
            await expect(widget.getByText(`Compte ${marker}`)).toBeVisible()
            await snap(page, 'w-host-locale-french')
          })
        }
      )
    }
  )

  test(
    "LANG-W-3 in each help center language: translated help reads in it, an untranslated article in English with a notice in the menus' language",
    { tag: ['@nightly', '@isolated'] },
    async ({ browser, marker }) => {
      test.setTimeout(180_000)
      const collection = await seedCollection({ name: `Getting started ${marker}` })
      const translated = await seedArticle(collection, {
        title: `Set up your account ${marker}`,
        body: 'Open Settings.',
      })
      const untranslated = await seedArticle(collection, {
        title: `Download an invoice ${marker}`,
        body: 'Open Billing, then Invoices.',
      })
      for (const t of TRANSLATIONS) {
        await translateCollection(collection, t.locale, `${t.collection} ${marker}`)
        await translateArticle(translated, t.locale, {
          title: `${t.title} ${marker}`,
          body: t.body,
        })
      }
      await withSettings(
        {
          ...hcLanguages({ extra: TRANSLATIONS.map((t) => t.locale) }),
          widget_config: HELP_TAB,
        },
        async () => {
          for (const t of TRANSLATIONS) {
            await helpWidget(browser, t.tag, {}, async (widget) => {
              await expectWidgetIn(widget, t.locale)
              await widget.getByText(`${t.collection} ${marker}`).click()
              await widget.getByText(`${t.title} ${marker}`).click()
              await expect(widget.getByText(t.body)).toBeVisible({ timeout: 15_000 })
              await expect(widget.getByTestId('widget-help-untranslated')).toHaveCount(0)
            })
            await helpWidget(browser, t.tag, {}, async (widget, page) => {
              await widget.getByText(`${t.collection} ${marker}`).click({ timeout: 20_000 })
              await widget.getByText(untranslated.title).click()
              await expect(widget.getByText(untranslated.body)).toBeVisible({ timeout: 15_000 })
              await expect(widget.getByTestId('widget-help-untranslated')).toHaveText(
                catalogue(t.locale)['widget.helpDetail.untranslated']
              )
              await snap(page, `w-untranslated-${t.locale}`)
            })
          }
        }
      )
    }
  )

  test(
    "LANG-W-4 widget search reads the menus' language: a French browser finds the French title",
    { tag: ['@nightly', '@isolated'] },
    async ({ browser, marker }) => {
      const collection = await seedCollection({ name: `Search ${marker}` })
      const article = await seedArticle(collection, {
        title: `Export your data ${marker}`,
        body: 'Open Data.',
      })
      await translateArticle(article, 'fr', {
        title: `Exporter vos données ${marker}`,
        body: 'Ouvrez Données.',
      })
      await withSettings({ ...hcLanguages({ extra: ['fr'] }), widget_config: HELP_TAB }, () =>
        helpWidget(browser, 'fr-FR', {}, async (widget, page) => {
          await expectWidgetIn(widget, 'fr')
          const box = widget.getByRole('textbox', {
            name: catalogue('fr')['widget.help.searchAria'],
          })
          await box.fill(marker)
          await expect(widget.getByText(`Exporter vos données ${marker}`)).toBeVisible({
            timeout: 15_000,
          })
          await expect(widget.getByText(article.title)).toHaveCount(0)
          await snap(page, 'w-search-french')
        })
      )
    }
  )
})
