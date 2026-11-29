/**
 * Every language in the article editor (area LANG-HCE), on a help center that
 * offers Arabic, Brazilian Portuguese, Simplified Chinese, Thai and Ukrainian
 * beside English: the language bar names each language in itself with its
 * state; a language is started from the English text, saved as a draft and
 * published from its own sidebar, and readers at /hc/<locale> then get it;
 * AI makes a draft that stays off the reader page until published, and a
 * failed AI call says so and saves nothing; edits in each language survive
 * switching tabs and saving another language; an article left in a former
 * main language says "Original"; one language only shows no bar.
 *
 * The editor's own words are English (area A5 moves them to the catalogue
 * later); the other languages show through the content and the reader pages.
 *
 * Set E2E_GALLERY_DIR to also save a screenshot of each screen there.
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { supportDb } from '../../support/db'
import { withSettings } from '../../support/isolated-settings'
import { FAKE_AI_FAIL, fakeAi } from '../../support/fake-ai-client'
import { waitForHydration } from '../../utils/helpers'
import { bodyOf, deliveriesOf, hooksApi, subscribe, unsubscribe } from '../../support/webhooks'
import {
  asVisitor,
  catalogue,
  expectDocIn,
  hcLanguages,
  seedCollection,
  snap,
  words,
} from '../../support/languages'
import {
  openArticleEditor,
  seedRevisedArticle,
  seedVersion,
  versionRow,
} from '../../support/hc-translations'

test.describe.configure({ timeout: 120_000 })

const EXTRA = ['ar', 'pt-br', 'zh-cn', 'th', 'uk']
const SETTINGS = hcLanguages({ extra: EXTRA })

/** The title field of the language on screen (other languages stay mounted, hidden). */
const title = (page: Page) => page.getByLabel('Article title').locator('visible=true')
const body = (page: Page) => page.locator('[contenteditable="true"]').locator('visible=true')

/** The reader page at /hc/<locale>: what it shows, and its fallback notice. */
async function readerSees(page: Page, path: string, locale: string) {
  await page.goto(path)
  await expectDocIn(page, locale)
  return page.locator('main')
}

test.describe('every language in the article editor', { tag: '@isolated' }, () => {
  test.beforeEach(() => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
  })

  test(
    'LANG-HCE-1 the bar names Arabic, Brazilian Portuguese, Simplified Chinese, Thai and Ukrainian in themselves; Ukrainian starts from English, saves a draft, publishes, and readers get it',
    { tag: '@core' },
    async ({ asPerson, browser, playwright, baseURL, people, marker }) => {
      const collection = await seedCollection({ name: `Getting started ${marker}` })
      const article = await seedRevisedArticle(collection, {
        title: `Set up your account ${marker}`,
        body: `Open Settings, then Account. ${marker}`,
        revision: 2,
      })
      await seedVersion(article, 'ar', {
        title: `إعداد حسابك ${marker}`,
        body: 'افتح الإعدادات.',
        sourceRevision: 2,
      })
      await seedVersion(article, 'pt-br', {
        title: `Configure sua conta ${marker}`,
        body: 'Abra Configurações.',
        status: 'draft',
        sourceRevision: 2,
      })
      await seedVersion(article, 'zh-cn', {
        title: `设置你的账户 ${marker}`,
        body: '打开设置。',
        sourceRevision: 1,
      })
      const api = await hooksApi(playwright, baseURL, people, marker)
      const hook = await subscribe(api, marker, [
        'article.translation_updated',
        'article.translation_published',
      ])
      try {
        await withSettings(SETTINGS, async () => {
          const page = await asPerson('admin')
          const bar = await openArticleEditor(page, article.id)
          await expect(bar.getByRole('tab')).toHaveText([
            'EnglishMain',
            'العربيةPublished',
            'Português (Brasil)Draft',
            '简体中文Needs update',
            'ภาษาไทยNot translated',
            'УкраїнськаNot translated',
          ])
          await snap(page, 'hce-bar-five-languages')

          // Ukrainian: start from the English text, which is copied, unsaved.
          const uk = bar.getByRole('tab', { name: /Українська/ })
          await waitForHydration(uk)
          await uk.click()
          await expect(page.getByText('This article is not in Українська yet')).toBeVisible()
          await expect(
            page.getByText('Readers who use Українська see the English article.')
          ).toBeVisible()
          await page.getByRole('button', { name: 'Start from the English text' }).click()
          await expect(title(page)).toHaveValue(article.title)
          expect(await versionRow(article.uuid, 'uk')).toBeNull()
          await title(page).fill(`Налаштуйте обліковий запис ${marker}`)
          await body(page).click()
          await page.keyboard.press('ControlOrMeta+a')
          await page.keyboard.type(`Відкрийте Налаштування, потім Обліковий запис. ${marker}`)
          await page.getByRole('button', { name: 'Save changes' }).click()
          await expect
            .poll(async () => (await versionRow(article.uuid, 'uk'))?.status)
            .toBe('draft')
          expect(await versionRow(article.uuid, 'uk')).toMatchObject({
            title: `Налаштуйте обліковий запис ${marker}`,
            source_revision: 2,
          })
          await expect(uk).toHaveText('УкраїнськаDraft')
          const [updated] = await deliveriesOf(marker, 'article.translation_updated', article.id)
          expect(bodyOf(updated).data).toMatchObject({
            articleId: article.id,
            locale: 'uk',
            status: 'draft',
          })

          // A draft is not public: Ukrainian readers get English, with a notice.
          await asVisitor(browser, 'uk-UA', async (reader) => {
            const main = await readerSees(reader, article.path('uk'), 'uk')
            await expect(main.getByRole('heading', { name: article.title })).toBeVisible()
            await expect(
              main.getByText(
                words('uk', 'portal.hc.fallback.article', {
                  language: catalogue('uk')['portal.hc.language.en'],
                })
              )
            ).toBeVisible()
          })

          // Publish Ukrainian from its own sidebar.
          await uk.click()
          await page.getByRole('button', { name: 'Draft', exact: true }).click()
          await expect
            .poll(async () => (await versionRow(article.uuid, 'uk'))?.status)
            .toBe('published')
          await expect(uk).toHaveText('УкраїнськаPublished')
          const [published] = await deliveriesOf(
            marker,
            'article.translation_published',
            article.id
          )
          expect(bodyOf(published).data).toMatchObject({ articleId: article.id, locale: 'uk' })
          await snap(page, 'hce-ukrainian-published')

          await asVisitor(browser, 'en-US', async (reader) => {
            // Ukrainian, from an English browser: the address wins.
            const main = await readerSees(reader, article.path('uk'), 'uk')
            await expect(
              main.getByRole('heading', { name: `Налаштуйте обліковий запис ${marker}` })
            ).toBeVisible()
            await expect(main.getByText(`Відкрийте Налаштування`)).toBeVisible()
            await snap(reader, 'hce-reader-ukrainian')
            // Arabic is published: right to left, in Arabic.
            const ar = await readerSees(reader, article.path('ar'), 'ar')
            await expect(ar.getByRole('heading', { name: `إعداد حسابك ${marker}` })).toBeVisible()
            // Brazilian Portuguese is a draft: English, with the notice in Portuguese.
            const pt = await readerSees(reader, article.path('pt-br'), 'pt-br')
            await expect(pt.getByRole('heading', { name: article.title })).toBeVisible()
            await expect(
              pt.getByText(
                words('pt-br', 'portal.hc.fallback.article', {
                  language: catalogue('pt-br')['portal.hc.language.en'],
                })
              )
            ).toBeVisible()
          })
        })
      } finally {
        await unsubscribe(api, hook)
      }
    }
  )

  test(
    'LANG-HCE-2 Translate with AI makes a Thai draft that stays off the reader page; a failed AI call says so and saves nothing',
    { tag: '@nightly' },
    async ({ asPerson, browser, marker }) => {
      const collection = await seedCollection({ name: `Billing ${marker}` })
      const article = await seedRevisedArticle(collection, {
        title: `Change your plan ${marker}`,
        body: `Open Billing, then Plan. ${marker}`,
      })
      const broken = await seedRevisedArticle(collection, {
        title: `Cancel your plan ${marker} ${FAKE_AI_FAIL}`,
        body: 'Open Billing, then Cancel.',
      })
      await fakeAi.script({
        marker: `Change your plan ${marker}`,
        json: {
          title: `เปลี่ยนแพ็กเกจของคุณ ${marker}`,
          description: '',
          content: 'เปิดการเรียกเก็บเงิน แล้วเลือกแพ็กเกจ',
        },
      })
      try {
        await withSettings(SETTINGS, async () => {
          const page = await asPerson('admin')
          const bar = await openArticleEditor(page, article.id)
          const th = bar.getByRole('tab', { name: /ภาษาไทย/ })
          await waitForHydration(th)
          await th.click()
          await expect(
            page.getByText('AI makes a draft. Nothing goes live until you publish it.')
          ).toBeVisible()
          await page.getByRole('button', { name: 'Translate with AI' }).click()
          await expect(title(page)).toHaveValue(`เปลี่ยนแพ็กเกจของคุณ ${marker}`, { timeout: 20_000 })
          await expect(th).toHaveText('ภาษาไทยDraft')
          expect(await versionRow(article.uuid, 'th')).toMatchObject({
            status: 'draft',
            source_revision: 1,
          })
          const [request] = await fakeAi.requests({
            contains: `Change your plan ${marker}`,
            endpoint: 'chat',
          })
          expect(request.text).toContain('into the locale "th"')
          await snap(page, 'hce-thai-ai-draft')

          await asVisitor(browser, 'th-TH', async (reader) => {
            const main = await readerSees(reader, article.path('th'), 'th')
            await expect(main.getByRole('heading', { name: article.title })).toBeVisible()
            await expect(main.getByText(`เปลี่ยนแพ็กเกจของคุณ ${marker}`)).toHaveCount(0)
          })

          // The model fails: the person is told, and no Thai row is written.
          const bar2 = await openArticleEditor(page, broken.id)
          const th2 = bar2.getByRole('tab', { name: /ภาษาไทย/ })
          await waitForHydration(th2)
          await th2.click()
          await page.getByRole('button', { name: 'Translate with AI' }).click()
          await expect(
            page.getByText('AI could not translate this article. Try again later.')
          ).toBeVisible({ timeout: 60_000 })
          expect(await versionRow(broken.uuid, 'th')).toBeNull()
          await expect(th2).toHaveText('ภาษาไทยNot translated')
          await snap(page, 'hce-ai-failed')
        })
      } finally {
        await fakeAi.clear(`Change your plan ${marker}`)
      }
    }
  )

  test(
    'LANG-HCE-3 edits in each language survive switching tabs, and saving English keeps the editor open on unsaved Simplified Chinese',
    { tag: '@nightly' },
    async ({ asPerson, marker }) => {
      const collection = await seedCollection({ name: `Account ${marker}` })
      const article = await seedRevisedArticle(collection, {
        title: `Reset your password ${marker}`,
        body: 'Open Security, then Password.',
      })
      await seedVersion(article, 'zh-cn', {
        title: `重置密码 ${marker}`,
        body: '打开安全，然后打开密码。',
      })
      await withSettings(SETTINGS, async () => {
        const page = await asPerson('admin')
        const bar = await openArticleEditor(page, article.id)
        const zh = bar.getByRole('tab', { name: /简体中文/ })
        await waitForHydration(zh)
        await zh.click()
        await expect(title(page)).toHaveValue(`重置密码 ${marker}`)
        await title(page).fill(`重置你的密码 ${marker}`)
        // To Arabic and back: the Chinese edit is still there, unsaved.
        await bar.getByRole('tab', { name: /العربية/ }).click()
        await expect(page.getByText('This article is not in العربية yet')).toBeVisible()
        await zh.click()
        await expect(title(page)).toHaveValue(`重置你的密码 ${marker}`)

        // Save English: saved, and the editor stays on Chinese with its edit.
        await bar.getByRole('tab', { name: /English/ }).click()
        // The English field is the one on screen before typing into it.
        await expect(title(page)).toHaveValue(article.title)
        await title(page).fill(`Reset your password now ${marker}`)
        await expect(title(page)).toHaveValue(`Reset your password now ${marker}`)
        await page.getByRole('button', { name: 'Save changes' }).click()
        await expect(
          page.getByText('Saved. 简体中文 still has changes that are not saved.')
        ).toBeVisible({ timeout: 15_000 })
        await expect(zh).toHaveAttribute('aria-selected', 'true')
        await expect(title(page)).toHaveValue(`重置你的密码 ${marker}`)
        await snap(page, 'hce-unsaved-chinese-kept')
        const [en] =
          await supportDb()`SELECT title, text_revision FROM kb_articles WHERE id = ${article.uuid}`
        expect(en).toMatchObject({ title: `Reset your password now ${marker}`, text_revision: 2 })
        expect((await versionRow(article.uuid, 'zh-cn'))?.title).toBe(`重置密码 ${marker}`)

        // Saving Chinese now: the edit lands, and the English change shows it behind.
        await page.getByRole('button', { name: 'Save changes' }).click()
        await expect
          .poll(async () => (await versionRow(article.uuid, 'zh-cn'))?.title)
          .toBe(`重置你的密码 ${marker}`)
        await expect(zh).toHaveText('简体中文Needs update')
      })
    }
  )

  test(
    'LANG-HCE-4 an article left in a former main language says Original; a help center with one language shows no bar',
    { tag: '@nightly' },
    async ({ asPerson, marker }) => {
      const collection = await seedCollection({ name: `Support ${marker}` })
      const kept = await seedRevisedArticle(collection, {
        title: `Відкрийте підтримку ${marker}`,
        body: 'Напишіть нам.',
        locale: 'uk',
      })
      const plain = await seedRevisedArticle(collection, {
        title: `Contact support ${marker}`,
        body: 'Write to us.',
      })
      const page = await asPerson('admin')
      await withSettings(hcLanguages({ extra: ['uk', 'ar'] }), async () => {
        const bar = await openArticleEditor(page, kept.id)
        await expect(bar.getByRole('tab')).toHaveText([
          'УкраїнськаOriginal',
          'EnglishNot translated',
          'العربيةNot translated',
        ])
        await bar.getByRole('tab', { name: /English/ }).click()
        await expect(
          page.getByRole('button', { name: 'Start from the Українська text' })
        ).toBeVisible()
        await snap(page, 'hce-original-ukrainian')
      })
      await withSettings(hcLanguages({ extra: [] }), async () => {
        await page.goto(`/admin/help-center?article=${plain.id}`)
        await expect(page.getByLabel('Article title').first()).toHaveValue(plain.title, {
          timeout: 20_000,
        })
        await expect(page.getByRole('tablist', { name: 'Article languages' })).toHaveCount(0)
      })
    }
  )
})
