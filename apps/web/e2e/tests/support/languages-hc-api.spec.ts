/**
 * Help center translations through the REST API, MCP and webhooks (area
 * LANG-HCAPI), beyond API-HC-L1..L3: region tags in any case; a key without
 * help_center.manage reads published translations only and writes nothing;
 * every refusal says why; AI through the API carries the glossary, keeps an
 * update that failed its checks off the live text and announces it; the
 * needs-update event comes once per article version; collections are named
 * per language; MCP acts on waiting updates and reads with the fallback.
 * Readers at /hc/<locale> see each change.
 */
import type { APIRequestContext } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import { FAKE_AI_FAIL, fakeAi } from '../../support/fake-ai-client'
import { mcpCall } from '../../support/api-client'
import { sink } from '../../support/webhook-sink-client'
import { bodyOf, deliveriesOf, hooksApi, subscribe, unsubscribe } from '../../support/webhooks'
import {
  asVisitor,
  collectionRow,
  expectDocIn,
  hcLanguages,
  seedCollection,
} from '../../support/languages'
import { linkDoc, seedRevisedArticle, seedVersion, versionRow } from '../../support/hc-translations'
import { fromUuid } from '@quackback/ids'

test.describe.configure({ timeout: 120_000 })

const EVENTS = [
  'article.translation_published',
  'article.translation_updated',
  'article.translation_needs_update',
  'article.translation_update_ready',
]

/** The error a refused call answers with. */
async function refused(res: Awaited<ReturnType<APIRequestContext['get']>>) {
  const body = (await res.json()) as { error: { code: string; message: string } }
  return { status: res.status(), code: body.error.code, message: body.error.message }
}

test.describe('help center translations through the API and MCP', { tag: '@isolated' }, () => {
  test.beforeEach(() => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
  })

  test(
    'LANG-HCAPI-1 Brazilian Portuguese as pt-BR: a draft only the team reads, published, read by a key without help center rights and by readers, then deleted',
    { tag: '@core' },
    async ({ playwright, baseURL, people, marker, browser }) => {
      const collection = await seedCollection({ name: `Getting started ${marker}` })
      const article = await seedRevisedArticle(collection, {
        title: `Set up your account ${marker}`,
        body: 'Open Settings, then Account.',
      })
      const api = await hooksApi(playwright, baseURL, people, marker)
      const reader = await hooksApi(playwright, baseURL, people, `${marker}-r`, 'contributor')
      const hook = await subscribe(api, marker, EVENTS)
      const base = `/api/v1/help-center/articles/${article.id}`
      const pt = `Configure sua conta ${marker}`
      try {
        await withSettings(hcLanguages({ extra: ['pt-br', 'zh-tw'] }), async () => {
          const put = await api.put(`${base}/translations/pt-BR`, {
            data: { title: pt, content: 'Abra **Configurações** e depois Conta.' },
          })
          expect(put.status(), await put.text()).toBe(200)
          expect((await put.json()).data).toMatchObject({
            locale: 'pt-br',
            status: 'draft',
            title: pt,
            needsUpdate: false,
            updateReady: false,
          })
          const [saved] = await deliveriesOf(marker, 'article.translation_updated', article.id)
          expect(bodyOf(saved).data).toMatchObject({
            articleId: article.id,
            locale: 'pt-br',
            status: 'draft',
            title: pt,
          })
          expect(await versionRow(article.uuid, 'pt-br')).toMatchObject({
            status: 'draft',
            source_revision: 1,
          })

          // The team reads the draft; a key without help center rights gets English.
          const team = (await (await api.get(`${base}?locale=PT-br`)).json()).data
          expect(team).toMatchObject({
            locale: 'pt-br',
            requestedLocale: 'pt-br',
            fallback: false,
            title: pt,
          })
          expect(team.content).toContain('**Configurações**')
          expect(team.translations).toEqual([
            expect.objectContaining({ locale: 'pt-br', status: 'draft' }),
          ])
          const other = (await (await reader.get(`${base}?locale=pt-br`)).json()).data
          expect(other).toMatchObject({
            locale: 'en',
            requestedLocale: 'pt-br',
            fallback: true,
            title: article.title,
          })
          expect(other.translations).toEqual([])
          // ...and may not write.
          const write = await reader.put(`${base}/translations/pt-br`, {
            data: { title: 'x', content: 'y' },
          })
          expect(write.status()).toBe(403)
          expect((await reader.delete(`${base}/translations/pt-br`)).status()).toBe(403)
          expect((await reader.post(`${base}/translations/pt-br/ai-draft`)).status()).toBe(403)

          // Publish (title and body unchanged): announced, and every reader gets it.
          const pub = await api.put(`${base}/translations/pt-br`, {
            data: {
              title: pt,
              content: 'Abra **Configurações** e depois Conta.',
              status: 'published',
            },
          })
          expect((await pub.json()).data).toMatchObject({ status: 'published' })
          const [published] = await deliveriesOf(
            marker,
            'article.translation_published',
            article.id
          )
          expect(bodyOf(published).data).toMatchObject({
            articleId: article.id,
            locale: 'pt-br',
            title: pt,
          })
          const now = (await (await reader.get(`${base}?locale=pt-br`)).json()).data
          expect(now).toMatchObject({ locale: 'pt-br', fallback: false, title: pt })
          expect(now.translations).toEqual([
            expect.objectContaining({ locale: 'pt-br', status: 'published' }),
          ])
          await asVisitor(browser, 'en-US', async (page) => {
            await page.goto(article.path('pt-br'))
            await expectDocIn(page, 'pt-br')
            await expect(page.getByRole('heading', { name: pt })).toBeVisible()
            await expect(page.locator('main strong', { hasText: 'Configurações' })).toBeVisible()
          })

          // Traditional Chinese has nothing: the English text, said to be the fallback.
          const zh = (await (await api.get(`${base}?locale=zh-TW`)).json()).data
          expect(zh).toMatchObject({ locale: 'en', requestedLocale: 'zh-tw', fallback: true })

          const del = await api.delete(`${base}/translations/pt-br`)
          expect(del.status()).toBe(204)
          expect(await versionRow(article.uuid, 'pt-br')).toBeNull()
          expect((await (await api.get(base)).json()).data.translations).toEqual([])
          await asVisitor(browser, 'en-US', async (page) => {
            await page.goto(article.path('pt-br'))
            await expect(page.getByRole('heading', { name: article.title })).toBeVisible()
          })
        })
      } finally {
        await unsubscribe(api, hook)
      }
    }
  )

  test(
    'LANG-HCAPI-2 every refusal says why: unknown and own language, bad body, unknown article, nothing waiting, no translation, a language not offered, help center off',
    { tag: '@nightly' },
    async ({ playwright, baseURL, people, marker }) => {
      const collection = await seedCollection({ name: `Errors ${marker}` })
      const article = await seedRevisedArticle(collection, {
        title: `Errors ${marker}`,
        body: 'Text.',
      })
      const api = await hooksApi(playwright, baseURL, people, marker)
      const base = `/api/v1/help-center/articles/${article.id}`
      const good = { title: 'Titre', content: 'Texte.' }
      await withSettings(hcLanguages({ extra: ['fr', 'es'] }), async () => {
        expect(
          await refused(await api.put(`${base}/translations/xx`, { data: good }))
        ).toMatchObject({
          status: 400,
          message: '"xx" is not a supported language',
        })
        expect(
          await refused(await api.put(`${base}/translations/en`, { data: good }))
        ).toMatchObject({
          status: 400,
          message: expect.stringContaining('already written in this language'),
        })
        expect(
          await refused(
            await api.put(`${base}/translations/fr`, { data: { title: ' ', content: 'x' } })
          )
        ).toMatchObject({
          status: 400,
          message: 'Invalid request body',
        })
        expect(
          (
            await api.put('/api/v1/help-center/articles/not-an-id/translations/fr', { data: good })
          ).status()
        ).toBe(400)
        const missingArticle = base.replace(
          article.id,
          fromUuid('article', '00000000-0000-7000-8000-000000000000')
        )
        expect((await api.put(`${missingArticle}/translations/fr`, { data: good })).status()).toBe(
          404
        )
        expect(
          await refused(await api.post(`${base}/translations/fr/publish-update`))
        ).toMatchObject({
          status: 404,
          message: expect.stringContaining('no update waiting'),
        })
        expect(
          await refused(await api.post(`${base}/translations/fr/discard-update`))
        ).toMatchObject({
          status: 404,
          message: expect.stringContaining('no update waiting'),
        })
        expect(await refused(await api.post(`${base}/translations/fr/mark-current`))).toMatchObject(
          {
            status: 404,
            message: expect.stringContaining('no translation in this language'),
          }
        )
        expect(await refused(await api.post(`${base}/translations/ru/ai-draft`))).toMatchObject({
          status: 400,
          message: expect.stringContaining('does not offer this language'),
        })
        const mcp = await mcpCall(api, 'translate_article', { articleId: article.id, locale: 'ru' })
        expect(mcp.isError).toBe(true)
        expect(mcp.text).toContain('does not offer this language')
        const own = await mcpCall(api, 'update_article', {
          articleId: article.id,
          locale: 'en',
          title: 'x',
          content: 'y',
        })
        expect(own.isError).toBe(true)
        expect(own.text).toContain('already written in this language')
        const noText = await mcpCall(api, 'update_article', {
          articleId: article.id,
          locale: 'es',
          title: 'Hola',
        })
        expect(noText.isError).toBe(true)
        expect(noText.text).toContain('title and content are required')
      })
      await withSettings(
        { ...hcLanguages({ extra: ['fr'] }), feature_flags: { helpCenter: false } },
        async () => {
          expect((await api.put(`${base}/translations/fr`, { data: good })).status()).toBe(404)
          expect((await api.get(`${base}?locale=fr`)).status()).toBe(404)
        }
      )
    }
  )

  test(
    'LANG-HCAPI-3 AI through the API: the glossary in the prompt, a failed check announced and refused, discard, a new update published; a current translation and a failing model change nothing',
    { tag: '@nightly' },
    async ({ playwright, baseURL, people, marker }) => {
      const collection = await seedCollection({ name: `Boards ${marker}` })
      const href = `https://acme.example/boards/${marker}`
      const article = await seedRevisedArticle(collection, {
        title: `Create a board ${marker}`,
        body: 'Open Boards in Acme Board.',
        contentJson: linkDoc('Open Boards in Acme Board, then ', 'New', href),
        revision: 2,
      })
      await seedVersion(article, 'zh-tw', { title: `建立看板 ${marker}`, body: '開啟看板。' })
      await seedVersion(article, 'uk', {
        title: `Створіть дошку ${marker}`,
        body: 'Відкрийте Дошки.',
        sourceRevision: 2,
      })
      const broken = await seedRevisedArticle(collection, {
        title: `Broken ${marker} ${FAKE_AI_FAIL}`,
        body: 'x',
      })
      const api = await hooksApi(playwright, baseURL, people, marker)
      const hook = await subscribe(api, marker, EVENTS)
      const base = `/api/v1/help-center/articles/${article.id}`
      await fakeAi.script({
        marker: `Create a board ${marker}`,
        json: {
          title: `建立新看板 ${marker}`,
          description: '',
          content: '在 Acme 看板 中開啟看板，然後選擇新增。',
        },
      })
      try {
        await withSettings(
          hcLanguages({
            extra: ['zh-tw', 'uk'],
            helpCenter: {
              'autoTranslate.protectedTerms': ['Acme Board'],
              'autoTranslate.fixedTranslations': {
                'zh-tw': [{ term: 'Boards', translation: '看板' }],
              },
            },
          }),
          async () => {
            const ai = await api.post(`${base}/translations/zh-tw/ai-draft`)
            expect(ai.status(), await ai.text()).toBe(200)
            const outcome = (await ai.json()).data
            expect(outcome).toMatchObject({ kind: 'update', check: { ok: false } })
            expect(outcome.check.problems).toEqual(
              expect.arrayContaining([
                expect.objectContaining({ code: 'link_missing', detail: href }),
                expect.objectContaining({ code: 'term_changed', detail: 'Acme Board' }),
              ])
            )
            const [prompt] = await fakeAi.requests({
              contains: `Create a board ${marker}`,
              endpoint: 'chat',
            })
            expect(prompt.text).toContain(
              'Never translate these terms; keep them exactly as written: Acme Board.'
            )
            expect(prompt.text).toContain('- Boards -> 看板')
            expect(prompt.text).toContain('into the locale "zh-tw"')
            expect(prompt.text).not.toContain(href)
            const [ready] = await deliveriesOf(
              marker,
              'article.translation_update_ready',
              article.id
            )
            expect(bodyOf(ready).data).toMatchObject({
              locale: 'zh-tw',
              articleRevision: 2,
              checksPassed: false,
            })

            // The live text never moved, and the failed update cannot go live.
            expect(await versionRow(article.uuid, 'zh-tw')).toMatchObject({
              title: `建立看板 ${marker}`,
              pending_title: `建立新看板 ${marker}`,
            })
            expect(
              await refused(await api.post(`${base}/translations/zh-tw/publish-update`))
            ).toMatchObject({
              status: 400,
              message: expect.stringContaining('did not pass its checks'),
            })
            const discard = await api.post(`${base}/translations/zh-tw/discard-update`)
            expect((await discard.json()).data).toMatchObject({
              needsUpdate: true,
              updateReady: false,
            })

            // Asked again with a faithful answer: an update that publishes, link restored.
            await fakeAi.script({
              marker: `Create a board ${marker}`,
              json: {
                title: `建立新看板 ${marker}`,
                description: '',
                content: '在 Acme Board 中開啟看板，然後選擇[新增](⟦U0⟧)。',
              },
            })
            const again = await api.post(`${base}/translations/zh-tw/ai-draft`)
            expect((await again.json()).data).toMatchObject({ kind: 'update', check: { ok: true } })
            const pub = await api.post(`${base}/translations/zh-tw/publish-update`)
            expect((await pub.json()).data).toMatchObject({
              title: `建立新看板 ${marker}`,
              needsUpdate: false,
              updateReady: false,
            })
            expect(
              JSON.stringify((await versionRow(article.uuid, 'zh-tw'))?.content_json)
            ).toContain(href)

            // Ukrainian is current: nothing to do, no AI call.
            const before = (await fakeAi.requests({ contains: `Create a board ${marker}` })).length
            const current = await api.post(`${base}/translations/uk/ai-draft`)
            expect((await current.json()).data).toMatchObject({
              kind: 'skipped',
              reason: 'current',
            })
            expect((await fakeAi.requests({ contains: `Create a board ${marker}` })).length).toBe(
              before
            )
            // mark-current on a current translation keeps it as it is.
            const mark = await api.post(`${base}/translations/uk/mark-current`)
            expect((await mark.json()).data).toMatchObject({ locale: 'uk', needsUpdate: false })

            // The model fails: nothing is written.
            const failed = await api.post(
              `/api/v1/help-center/articles/${broken.id}/translations/uk/ai-draft`
            )
            expect((await failed.json()).data).toMatchObject({ kind: 'skipped', reason: 'failed' })
            expect(await versionRow(broken.uuid, 'uk')).toBeNull()
          }
        )
      } finally {
        await unsubscribe(api, hook)
        await fakeAi.clear(`Create a board ${marker}`)
      }
    }
  )

  test(
    'LANG-HCAPI-4 the needs-update event comes once per article version, not again for the same text',
    { tag: '@nightly' },
    async ({ playwright, baseURL, people, marker }) => {
      const collection = await seedCollection({ name: `Events ${marker}` })
      const article = await seedRevisedArticle(collection, {
        title: `Events ${marker}`,
        body: 'One.',
      })
      await seedVersion(article, 'th', { title: `เหตุการณ์ ${marker}`, body: 'หนึ่ง' })
      const api = await hooksApi(playwright, baseURL, people, marker)
      const hook = await subscribe(api, marker, ['article.translation_needs_update'])
      const base = `/api/v1/help-center/articles/${article.id}`
      try {
        await withSettings(hcLanguages({ extra: ['th'] }), async () => {
          expect((await api.patch(base, { data: { content: 'Two.' } })).status()).toBe(200)
          await deliveriesOf(marker, 'article.translation_needs_update', article.id)
          // The same text again, then a move to another collection: no new version.
          expect((await api.patch(base, { data: { content: 'Two.' } })).status()).toBe(200)
          const other = await seedCollection({ name: `Elsewhere ${marker}` })
          const move = await api.patch(base, {
            data: { categoryId: fromUuid('kb_category', other.uuid) },
          })
          expect(move.status(), await move.text()).toBe(200)
          // A real change: the second (and last) announcement.
          expect((await api.patch(base, { data: { content: 'Three.' } })).status()).toBe(200)
          const both = await deliveriesOf(marker, 'article.translation_needs_update', article.id, {
            count: 2,
          })
          expect(both.map((d) => bodyOf(d).data)).toEqual([
            expect.objectContaining({ locale: 'th', articleRevision: 2, translationRevision: 1 }),
            expect.objectContaining({ locale: 'th', articleRevision: 3, translationRevision: 1 }),
          ])
          const all = (await sink.deliveries(marker)).filter((d) => d.body.includes(article.id))
          expect(all).toHaveLength(2)
        })
      } finally {
        await unsubscribe(api, hook)
      }
    }
  )

  test(
    'LANG-HCAPI-5 collection names per language through REST and MCP: Thai and Ukrainian read at /hc/<locale>, deleted, and the own language refused',
    { tag: '@nightly' },
    async ({ playwright, baseURL, people, marker, browser }) => {
      const collection = await seedCollection({ name: `Getting started ${marker}` })
      await seedRevisedArticle(collection, { title: `Welcome ${marker}`, body: 'Hello.' })
      const categoryId = fromUuid('kb_category', collection.uuid)
      const api = await hooksApi(playwright, baseURL, people, marker)
      const base = `/api/v1/help-center/categories/${categoryId}/translations`
      await withSettings(hcLanguages({ extra: ['th', 'uk'] }), async () => {
        const th = await api.put(`${base}/th`, {
          data: { name: `เริ่มต้นใช้งาน ${marker}`, description: 'คำแนะนำ' },
        })
        expect(th.status(), await th.text()).toBe(200)
        expect((await th.json()).data).toMatchObject({ locale: 'th', name: `เริ่มต้นใช้งาน ${marker}` })
        const uk = await mcpCall(api, 'manage_category', {
          action: 'update',
          categoryId,
          locale: 'uk',
          name: `Початок роботи ${marker}`,
        })
        expect(uk.isError, uk.text).toBe(false)
        expect((await collectionRow(collection.uuid)).versions).toEqual({
          th: `เริ่มต้นใช้งาน ${marker}`,
          uk: `Початок роботи ${marker}`,
        })
        await asVisitor(browser, 'en-US', async (page) => {
          await page.goto('/hc/th')
          await expectDocIn(page, 'th')
          await expect(
            page.getByRole('link', { name: new RegExp(`เริ่มต้นใช้งาน ${marker}`) })
          ).toBeVisible()
          await page.goto('/hc/uk')
          await expect(
            page.getByRole('link', { name: new RegExp(`Початок роботи ${marker}`) })
          ).toBeVisible()
        })
        expect((await api.delete(`${base}/th`)).status()).toBe(204)
        expect((await collectionRow(collection.uuid)).versions).toEqual({
          uk: `Початок роботи ${marker}`,
        })
        expect(await refused(await api.put(`${base}/en`, { data: { name: 'x' } }))).toMatchObject({
          status: 400,
          message: expect.stringContaining('already written in this language'),
        })
        expect((await api.put(`${base}/th`, { data: { name: '' } })).status()).toBe(400)
      })
    }
  )

  test(
    'LANG-HCAPI-6 MCP: Simplified Chinese written and published with update_article, waiting updates published, discarded and marked current with translate_article, search falls back',
    { tag: '@nightly' },
    async ({ playwright, baseURL, people, marker }) => {
      const collection = await seedCollection({ name: `MCP ${marker}` })
      const categoryId = fromUuid('kb_category', collection.uuid)
      const article = await seedRevisedArticle(collection, {
        title: `Export data ${marker}`,
        body: 'Open Export.',
        revision: 2,
      })
      const plain = await seedRevisedArticle(collection, {
        title: `Import data ${marker}`,
        body: 'Open Import.',
      })
      const pending = { title: `Експорт даних ${marker}`, body: 'Відкрийте Експорт.', revision: 2 }
      await seedVersion(article, 'uk', { title: `Експорт ${marker}`, body: 'Експорт.', pending })
      await seedVersion(article, 'ar', {
        title: `تصدير ${marker}`,
        body: 'تصدير.',
        pending: { ...pending, title: `تصدير البيانات ${marker}` },
      })
      await seedVersion(article, 'th', { title: `ส่งออก ${marker}`, body: 'ส่งออก' })
      const api = await hooksApi(playwright, baseURL, people, marker)
      const contributor = await hooksApi(playwright, baseURL, people, `${marker}-c`, 'contributor')
      await withSettings(hcLanguages({ extra: ['zh-cn', 'uk', 'ar', 'th'] }), async () => {
        const wrote = await mcpCall(api, 'update_article', {
          articleId: article.id,
          locale: 'zh-cn',
          title: `导出数据 ${marker}`,
          content: '打开**导出**。',
        })
        expect(wrote.isError, wrote.text).toBe(false)
        expect(wrote.json.translation).toMatchObject({ locale: 'zh-cn', status: 'draft' })
        const live = await mcpCall(api, 'update_article', {
          articleId: article.id,
          locale: 'zh-cn',
          publishedAt: '2026-11-29T00:00:00Z',
        })
        expect(live.json.translation).toMatchObject({ locale: 'zh-cn', status: 'published' })

        const published = await mcpCall(api, 'translate_article', {
          articleId: article.id,
          locale: 'uk',
          action: 'publish_update',
        })
        expect(published.json).toMatchObject({
          locale: 'uk',
          title: pending.title,
          needsUpdate: false,
          updateReady: false,
        })
        const dropped = await mcpCall(api, 'translate_article', {
          articleId: article.id,
          locale: 'ar',
          action: 'discard_update',
        })
        expect(dropped.json).toMatchObject({
          locale: 'ar',
          title: `تصدير ${marker}`,
          needsUpdate: true,
          updateReady: false,
        })
        const marked = await mcpCall(api, 'translate_article', {
          articleId: article.id,
          locale: 'th',
          action: 'mark_current',
        })
        expect(marked.json).toMatchObject({ locale: 'th', needsUpdate: false })
        expect((await versionRow(article.uuid, 'th'))?.source_revision).toBe(2)
        const nothing = await mcpCall(api, 'translate_article', {
          articleId: article.id,
          locale: 'ar',
          action: 'publish_update',
        })
        expect(nothing.isError).toBe(true)
        expect(nothing.text).toContain('no update waiting')

        const found = await mcpCall(api, 'search', {
          entity: 'articles',
          categoryId,
          locale: 'zh-cn',
        })
        const byId = Object.fromEntries(
          (found.json.articles as { id: string }[]).map((a) => [a.id, a])
        )
        expect(byId[article.id]).toMatchObject({
          locale: 'zh-cn',
          fallback: false,
          title: `导出数据 ${marker}`,
        })
        expect(byId[plain.id]).toMatchObject({ locale: 'en', fallback: true, title: plain.title })

        const details = await mcpCall(api, 'get_details', { id: article.id, locale: 'uk' })
        expect(details.json).toMatchObject({ locale: 'uk', fallback: false, title: pending.title })
        expect(
          (details.json.translations as { locale: string }[]).map((t) => t.locale).sort()
        ).toEqual(['ar', 'th', 'uk', 'zh-cn'])

        const denied = await mcpCall(contributor, 'translate_article', {
          articleId: article.id,
          locale: 'ar',
        })
        expect(denied.isError).toBe(true)
        expect(denied.text).toContain('help_center.manage')
      })
    }
  )
})
