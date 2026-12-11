/**
 * Automatic translation upkeep in the article editor (area LANG-HCU): with
 * "Translate automatically" on, saving the English article brings an AI
 * update waiting beside a live Spanish translation and an AI draft for a
 * missing Arabic one, while readers keep the live text until a person
 * publishes; a discarded update does not come back with the daily catch-up;
 * code and link targets never reach the model and come back whole; an
 * update that fails its checks needs a person; an update made before the
 * article changed again says so; unsaved edits block Publish update.
 *
 * The fake AI answers per language through each language's fixed
 * translation, which only that language's prompt carries.
 *
 * Set E2E_GALLERY_DIR to also save a screenshot of each screen there.
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import { fakeAi } from '../../support/fake-ai-client'
import { waitForHydration } from '../../utils/helpers'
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
  linkDoc,
  openArticleEditor,
  runTranslationCatchUp,
  seedRevisedArticle,
  seedVersion,
  strip,
  translationJobsSettled,
  versionRow,
} from '../../support/hc-translations'

test.describe.configure({ timeout: 150_000 })

const title = (page: Page) => page.getByLabel('Article title').locator('visible=true')

/** Help center languages with automatic upkeep on, and a fixed word per language. */
function upkeep(extra: string[], marker: string, on = true) {
  const fixed = Object.fromEntries(
    extra.map((l) => [l, [{ term: `Acme-${marker}`, translation: `${l}-${marker}` }]])
  )
  return hcLanguages({
    extra,
    helpCenter: {
      'autoTranslate.enabled': on,
      'autoTranslate.fixedTranslations': fixed,
    },
  })
}

/** Answer one language's translation calls (its prompt names its fixed word). */
const forLanguage = (locale: string, marker: string) => `-> ${locale}-${marker}`

async function openLanguage(page: Page, articleId: string, name: RegExp) {
  const bar = await openArticleEditor(page, articleId)
  const tab = bar.getByRole('tab', { name })
  await waitForHydration(tab)
  await tab.click()
  return { bar, tab }
}

test.describe('automatic translation upkeep', { tag: '@isolated' }, () => {
  test.beforeEach(() => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
  })

  test(
    'LANG-HCU-1 saving English brings a Spanish update waiting for review and an Arabic draft; readers keep the live text until Publish update',
    { tag: '@core' },
    async ({ asPerson, browser, marker }) => {
      const collection = await seedCollection({ name: `Getting started ${marker}` })
      const article = await seedRevisedArticle(collection, {
        title: `Invite your team ${marker}`,
        body: `Open Members, then Invite. Acme-${marker}`,
      })
      await seedVersion(article, 'es', {
        title: `Invita a tu equipo ${marker}`,
        body: 'Abre Miembros y luego Invitar.',
        sourceBody: article.body,
      })
      await fakeAi.script({
        marker: forLanguage('es', marker),
        json: {
          title: `Invita a todo tu equipo ${marker}`,
          description: '',
          content: 'Abre Miembros, luego Invitar y Enviar.',
        },
      })
      await fakeAi.script({
        marker: forLanguage('ar', marker),
        json: {
          title: `ادعُ فريقك بالكامل ${marker}`,
          description: '',
          content: 'افتح الأعضاء ثم دعوة ثم إرسال.',
        },
      })
      try {
        await withSettings(upkeep(['es', 'ar'], marker), async () => {
          const page = await asPerson('admin')
          const bar = await openArticleEditor(page, article.id)
          await expect(bar.getByRole('tab')).toHaveText([
            'EnglishDefault',
            'EspañolPublished',
            'العربيةNot translated',
          ])
          await title(page).fill(`Invite your whole team ${marker}`)
          await page.getByRole('button', { name: 'Save changes' }).click()

          // Nobody asked: Spanish gets an update beside its live text, Arabic a draft.
          await expect
            .poll(async () => (await versionRow(article.uuid, 'es'))?.pending_title, {
              timeout: 45_000,
            })
            .toBe(`Invita a todo tu equipo ${marker}`)
          await expect
            .poll(async () => (await versionRow(article.uuid, 'ar'))?.status, { timeout: 45_000 })
            .toBe('draft')
          await translationJobsSettled(article.id)
          expect(await versionRow(article.uuid, 'es')).toMatchObject({
            title: `Invita a tu equipo ${marker}`,
            status: 'published',
            source_revision: 1,
            pending_source_revision: 2,
          })
          const prompts = await fakeAi.requests({ contains: `Acme-${marker}`, endpoint: 'chat' })
          expect(prompts.map((p) => p.text).join('\n')).toContain(`Acme-${marker} -> es-${marker}`)

          // Readers still get the live Spanish; Arabic readers get English, with a notice.
          await asVisitor(browser, 'es-ES', async (reader) => {
            await reader.goto(article.path('es'))
            await expectDocIn(reader, 'es')
            await expect(
              reader.getByRole('heading', { name: `Invita a tu equipo ${marker}` })
            ).toBeVisible()
            await reader.goto(article.path('ar'))
            await expectDocIn(reader, 'ar')
            await expect(
              reader.getByRole('heading', { name: `Invite your whole team ${marker}` })
            ).toBeVisible()
            await expect(
              reader.getByText(
                words('ar', 'portal.hc.fallback.article', {
                  language: catalogue('ar')['portal.hc.language.en'],
                })
              )
            ).toBeVisible()
          })

          const { bar: bar2, tab: es } = await openLanguage(page, article.id, /Español/)
          await expect(bar2.getByRole('tab')).toHaveText([
            'EnglishDefault',
            'EspañolNeeds update',
            'العربيةDraft',
          ])
          await expect(strip(page)).toContainText(
            'An AI update is ready. Readers see the current text until you publish it.'
          )
          await snap(page, 'hcu-update-ready-spanish')
          await page.getByRole('button', { name: 'Show changes' }).click()
          const changes = page.getByRole('dialog', { name: 'Changes' })
          await expect(
            changes.getByText('The AI update, compared with the live text')
          ).toBeVisible()
          await expect(changes.getByText(`- Invita a tu equipo ${marker}`)).toBeVisible()
          await expect(changes.getByText(`+ Invita a todo tu equipo ${marker}`)).toBeVisible()
          await expect(changes.getByText(`+ Invite your whole team ${marker}`)).toBeVisible()
          // Each diff is marked with the language its text is in.
          await expect(changes.locator('pre[lang="es"][dir="ltr"]')).toHaveCount(1)
          await expect(changes.locator('pre[lang="en"][dir="ltr"]')).toHaveCount(1)
          await snap(page, 'hcu-show-changes-spanish')
          await page.keyboard.press('Escape')
          await page.getByRole('button', { name: 'Publish update' }).click()
          await expect(strip(page)).toHaveCount(0)
          await expect(es).toHaveText('EspañolPublished')
          await expect(title(page)).toHaveValue(`Invita a todo tu equipo ${marker}`)
          await expect(title(page)).toHaveCSS('direction', 'ltr')

          await asVisitor(browser, 'es-ES', async (reader) => {
            await reader.goto(article.path('es'))
            await expect(
              reader.getByRole('heading', { name: `Invita a todo tu equipo ${marker}` })
            ).toBeVisible()
          })
          // The Arabic draft reads right to left in the editor's fields.
          await bar2.getByRole('tab', { name: /العربية/ }).click()
          await expect(title(page)).toHaveValue(`ادعُ فريقك بالكامل ${marker}`)
          await expect(title(page)).toHaveCSS('direction', 'rtl')
          await expect(page.locator('[contenteditable="true"]').locator('visible=true')).toHaveCSS(
            'direction',
            'rtl'
          )
          await expect(page.locator('[lang="ar"]').locator('visible=true').first()).toBeVisible()
          // The toolbar is the admin's own: it keeps the page's direction.
          await expect(
            page.getByRole('button', { name: 'Undo' }).locator('visible=true')
          ).toHaveCSS('direction', 'ltr')
          await snap(page, 'hcu-arabic-ai-draft')
        })
      } finally {
        await fakeAi.clear(forLanguage('es', marker))
        await fakeAi.clear(forLanguage('ar', marker))
      }
    }
  )

  test(
    'LANG-HCU-2 a discarded German update does not come back with the daily catch-up; a person can still ask again',
    { tag: '@nightly' },
    async ({ asPerson, marker }) => {
      const collection = await seedCollection({ name: `Billing ${marker}` })
      const discarded = await seedRevisedArticle(collection, {
        title: `Download an invoice ${marker}`,
        body: 'Open Billing, then Invoices.',
        revision: 2,
      })
      await seedVersion(discarded, 'de', {
        title: `Rechnung herunterladen ${marker}`,
        body: 'Öffne Abrechnung.',
        sourceBody: 'Open Billing.',
        pending: {
          title: `Eine Rechnung herunterladen ${marker}`,
          body: 'Öffne Abrechnung, dann Rechnungen.',
          revision: 2,
        },
      })
      // A second article behind its German version proves the catch-up ran.
      const control = await seedRevisedArticle(collection, {
        title: `Update your card ${marker}`,
        body: `Open Billing, then Card. Acme-${marker}`,
        revision: 2,
      })
      await seedVersion(control, 'de', {
        title: `Karte ändern ${marker}`,
        body: 'Öffne Abrechnung.',
      })
      await fakeAi.script({
        marker: forLanguage('de', marker),
        json: {
          title: `Karte aktualisieren ${marker}`,
          description: '',
          content: 'Öffne Abrechnung, dann Karte.',
        },
      })
      try {
        await withSettings(upkeep(['de'], marker), async () => {
          const page = await asPerson('admin')
          const { tab } = await openLanguage(page, discarded.id, /Deutsch/)
          await expect(strip(page)).toContainText('An AI update is ready.')
          await page.getByRole('button', { name: 'Discard' }).click()
          await expect(strip(page)).toHaveText(
            /The English article changed after this translation was made\./
          )
          await expect(tab).toHaveText('DeutschNeeds update')
          expect(await versionRow(discarded.uuid, 'de')).toMatchObject({
            title: `Rechnung herunterladen ${marker}`,
            pending_title: null,
            pending_source_revision: 2,
          })

          await runTranslationCatchUp(marker)
          await expect
            .poll(async () => (await versionRow(control.uuid, 'de'))?.pending_title, {
              timeout: 45_000,
            })
            .toBe(`Karte aktualisieren ${marker}`)
          await translationJobsSettled(discarded.id)
          expect((await versionRow(discarded.uuid, 'de'))?.pending_title).toBeNull()
          expect(await fakeAi.requests({ contains: `Download an invoice ${marker}` })).toEqual([])

          await page.reload()
          const again = await openLanguage(page, discarded.id, /Deutsch/)
          await expect(strip(page)).not.toContainText('An AI update is ready')
          await snap(page, 'hcu-discarded-stays-gone')

          // A person asking again gets a new update.
          await fakeAi.script({
            marker: `Download an invoice ${marker}`,
            json: {
              title: `Rechnung neu ${marker}`,
              description: '',
              content: 'Öffne Abrechnung, dann Rechnungen.',
            },
          })
          await page.getByRole('button', { name: 'Update with AI' }).click()
          await expect(strip(page)).toContainText('An AI update is ready.', { timeout: 30_000 })
          await expect(again.tab).toHaveText('DeutschNeeds update')
          expect((await versionRow(discarded.uuid, 'de'))?.pending_title).toBe(
            `Rechnung neu ${marker}`
          )
        })
      } finally {
        await fakeAi.clear(forLanguage('de', marker))
        await fakeAi.clear(`Download an invoice ${marker}`)
      }
    }
  )

  test(
    'LANG-HCU-3 code and link targets never reach the model; a lost link needs a person, a kept one publishes whole in French',
    { tag: '@nightly' },
    async ({ asPerson, browser, marker }) => {
      const collection = await seedCollection({ name: `Developers ${marker}` })
      const href = `https://acme.example/settings/${marker}`
      const doc = linkDoc('Open ', 'Settings', href)
      ;(doc.content[0].content as unknown[]).push(
        { type: 'text', text: ' and run ' },
        { type: 'text', text: 'acme sync', marks: [{ type: 'code' }] }
      )
      const article = await seedRevisedArticle(collection, {
        title: `Sync your data ${marker}`,
        body: 'Open Settings. and run acme sync',
        contentJson: doc,
        revision: 2,
      })
      await seedVersion(article, 'fr', {
        title: `Synchroniser vos données ${marker}`,
        body: 'Ouvrez Paramètres.',
      })
      await fakeAi.script({
        marker: `Sync your data ${marker}`,
        json: {
          title: `Synchronisez vos données ${marker}`,
          description: '',
          content: 'Ouvrez Paramètres et lancez ⟦I0⟧.',
        },
      })
      try {
        await withSettings(upkeep(['fr'], marker, false), async () => {
          const page = await asPerson('admin')
          const { tab } = await openLanguage(page, article.id, /Français/)
          await page.getByRole('button', { name: 'Update with AI' }).click()
          await expect(strip(page)).toContainText(
            `The AI update needs a person: a link is missing: ${href}.`,
            { timeout: 30_000 }
          )
          // Nothing to publish; the person can still mark the text current or discard.
          await expect(page.getByRole('button', { name: 'Publish update' })).toHaveCount(0)
          await expect(page.getByRole('button', { name: 'Mark as up to date' })).toBeVisible()
          await expect(page.getByRole('button', { name: 'Discard' })).toBeVisible()
          await snap(page, 'hcu-failed-check-link')
          const [prompt] = await fakeAi.requests({
            contains: `Sync your data ${marker}`,
            endpoint: 'chat',
          })
          expect(prompt.text).not.toContain(href)
          expect(prompt.text).not.toContain('acme sync')
          expect(prompt.text).toContain('⟦I0⟧')
          expect(prompt.text).toContain('⟦U1⟧')

          await fakeAi.script({
            marker: `Sync your data ${marker}`,
            json: {
              title: `Synchronisez vos données ${marker}`,
              description: '',
              content: 'Ouvrez [Paramètres](⟦U1⟧) et lancez ⟦I0⟧.',
            },
          })
          await page.getByRole('button', { name: 'Update with AI' }).click()
          await expect(strip(page)).toContainText('An AI update is ready.', { timeout: 30_000 })
          await page.getByRole('button', { name: 'Publish update' }).click()
          await expect(tab).toHaveText('FrançaisPublished')
          const fr = await versionRow(article.uuid, 'fr')
          expect(JSON.stringify(fr?.content_json)).toContain(href)
          expect(JSON.stringify(fr?.content_json)).toContain('acme sync')

          await asVisitor(browser, 'fr-FR', async (reader) => {
            await reader.goto(article.path('fr'))
            await expectDocIn(reader, 'fr')
            await expect(
              reader.getByRole('heading', { name: `Synchronisez vos données ${marker}` })
            ).toBeVisible()
            await expect(reader.getByRole('link', { name: 'Paramètres' })).toHaveAttribute(
              'href',
              href
            )
            await expect(reader.locator('main code', { hasText: 'acme sync' })).toBeVisible()
            await snap(reader, 'hcu-reader-french-link-kept')
          })
        })
      } finally {
        await fakeAi.clear(`Sync your data ${marker}`)
      }
    }
  )

  test(
    'LANG-HCU-4 an outdated update, a failed update marked up to date, a failed AI draft, and Publish update blocked by unsaved edits',
    { tag: '@nightly' },
    async ({ asPerson, marker }) => {
      const collection = await seedCollection({ name: `Workspace ${marker}` })
      const article = await seedRevisedArticle(collection, {
        title: `Rename your workspace ${marker}`,
        body: 'Open Settings, then General.',
        revision: 3,
      })
      await seedVersion(article, 'pt-br', {
        title: `Renomeie seu espaço ${marker}`,
        body: 'Abra Configurações.',
        pending: {
          title: `Renomeie seu espaço de trabalho ${marker}`,
          body: 'Abra Configurações, depois Geral.',
          revision: 2,
        },
      })
      await seedVersion(article, 'th', {
        title: `เปลี่ยนชื่อพื้นที่ทำงาน ${marker}`,
        body: 'เปิดการตั้งค่า',
        pending: {
          title: `เปลี่ยนชื่อ ${marker}`,
          body: 'เปิดการตั้งค่า แล้วเลือกทั่วไป',
          revision: 3,
          check: { ok: false, problems: [{ code: 'term_changed', detail: 'Acme Board' }] },
        },
      })
      await seedVersion(article, 'zh-tw', {
        title: `重新命名工作區 ${marker}`,
        body: '開啟設定。',
        status: 'draft',
        sourceRevision: 3,
        check: { ok: false, problems: [{ code: 'image_missing' }] },
      })
      await seedVersion(article, 'uk', {
        title: `Перейменуйте робочий простір ${marker}`,
        body: 'Відкрийте Налаштування.',
        pending: {
          title: `Перейменуйте простір ${marker}`,
          body: 'Відкрийте Налаштування, потім Загальні.',
          revision: 3,
        },
      })
      await withSettings(upkeep(['pt-br', 'th', 'zh-tw', 'uk'], marker, false), async () => {
        const page = await asPerson('admin')
        const { bar } = await openLanguage(page, article.id, /Português/)
        await expect(strip(page)).toHaveText(
          /An AI update is ready, but the English article changed again after it was made\./
        )
        await expect(page.getByRole('button', { name: 'Update with AI' })).toBeVisible()
        await expect(page.getByRole('button', { name: 'Publish update' })).toBeEnabled()
        await snap(page, 'hcu-outdated-update-pt-br')
        // Made before versions were recorded: the earlier English is not on record.
        await page.getByRole('button', { name: 'Show changes' }).click()
        const changes = page.getByRole('dialog', { name: 'Changes' })
        await expect(changes.getByText(`+ Renomeie seu espaço de trabalho ${marker}`)).toBeVisible()
        await expect(
          changes.getByText('The earlier text is not on record for this translation.')
        ).toBeVisible()
        await page.keyboard.press('Escape')

        await bar.getByRole('tab', { name: /ภาษาไทย/ }).click()
        await expect(strip(page)).toHaveText(
          /The AI update needs a person: "Acme Board" was translated\./
        )
        await expect(page.getByRole('button', { name: 'Publish update' })).toHaveCount(0)
        await snap(page, 'hcu-failed-update-thai')
        await page.getByRole('button', { name: 'Mark as up to date' }).click()
        await expect(strip(page)).toHaveCount(0)
        await expect(bar.getByRole('tab', { name: /ภาษาไทย/ })).toHaveText('ภาษาไทยPublished')
        expect(await versionRow(article.uuid, 'th')).toMatchObject({
          title: `เปลี่ยนชื่อพื้นที่ทำงาน ${marker}`,
          source_revision: 3,
          pending_title: null,
        })

        await bar.getByRole('tab', { name: /繁體中文/ }).click()
        await expect(strip(page)).toHaveText(/Check this AI draft: an image is missing\./)

        await bar.getByRole('tab', { name: /Українська/ }).click()
        const publish = page.getByRole('button', { name: 'Publish update' })
        await expect(publish).toBeEnabled()
        await title(page).fill(`Перейменуйте свій простір ${marker}`)
        await expect(publish).toBeDisabled()
        await expect(publish).toHaveAttribute('title', 'Save your changes first')
        await snap(page, 'hcu-publish-blocked-unsaved')
        expect((await versionRow(article.uuid, 'uk'))?.title).toBe(
          `Перейменуйте робочий простір ${marker}`
        )
      })
    }
  )
})
