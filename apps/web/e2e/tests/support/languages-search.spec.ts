/**
 * Help center keyword search in languages without spaces between words, and
 * in languages English word rules got wrong (area LANG-TOOL). Thai and
 * Chinese are matched by a word anywhere inside the text; Polish keeps its
 * short words instead of dropping them as English stopwords.
 *
 * Language tooling, PR 4c. Turns on workspace-wide help center languages, so
 * it runs in support-isolated.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import type { APIRequestContext } from '@playwright/test'
import { generateId, toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { ISOLATED } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'

async function seedArticle(marker: string, locale: string, title: string, content: string) {
  const sql = supportDb()
  const categoryUuid = toUuid(generateId('kb_category'))
  const articleUuid = toUuid(generateId('article'))
  const [author] = await sql`SELECT id FROM principal WHERE role = 'admin' AND type = 'user'
    ORDER BY created_at LIMIT 1`
  const slug = `${marker}-${randomBytes(3).toString('hex')}`
  await sql`INSERT INTO kb_categories (id, slug, name, locale, is_public, position, created_at,
      updated_at)
    VALUES (${categoryUuid}, ${slug}, ${`Start ${marker}`}, ${locale}, true, 0, NOW(), NOW())`
  await sql`INSERT INTO kb_articles (id, category_id, slug, title, content, locale,
      principal_id, published_at, created_at, updated_at)
    VALUES (${articleUuid}, ${categoryUuid}, ${slug}, ${title}, ${content}, ${locale},
      ${author.id}, NOW() - interval '1 minute', NOW(), NOW())`
  return articleUuid
}

async function searchTitles(request: APIRequestContext, query: string, locale?: string) {
  const params = new URLSearchParams({ q: query, ...(locale ? { locale } : {}) })
  const res = await request.get(`/api/widget/kb-search?${params}`)
  expect(res.ok()).toBe(true)
  const { data } = (await res.json()) as { data: { articles: { title: string }[] } }
  return data.articles.map((article) => article.title)
}

const mainLanguage = (main: string, additional: string[] = []) => ({
  feature_flags: { helpCenter: true },
  help_center_config: { 'locales.default': main, 'locales.additional': additional },
  language_config: { mainLanguage: main },
})

test.describe('help center search by language', () => {
  test.skip(!ISOLATED, 'turns on workspace-wide help center languages; runs in support-isolated')

  test(
    'LANG-TOOL-4 a Thai help center finds an article by a word inside its text, and a Chinese translation likewise',
    { tag: ['@core', '@isolated'] },
    async ({ request, marker }) => {
      const title = `วิธีรีเซ็ตรหัสผ่าน ${marker}`
      await seedArticle(marker, 'th', title, 'เปิดการตั้งค่าแล้วเลือกรีเซ็ตรหัสผ่านของคุณ')
      await withSettings(mainLanguage('th'), async () => {
        // "รหัสผ่าน" (password) sits inside a run of Thai with no spaces.
        expect(await searchTitles(request, 'รหัสผ่าน')).toContain(title)
        expect(await searchTitles(request, 'ใบแจ้งหนี้')).not.toContain(title)
      })

      const sql = supportDb()
      const english = `Reset your password ${marker}`
      const articleUuid = await seedArticle(marker, 'en', english, 'Open settings to reset it.')
      const chinese = `如何重置密码 ${marker}`
      await sql`INSERT INTO kb_article_translations (id, article_id, locale, title, content, status,
          created_at, updated_at)
        VALUES (${randomUUID()}, ${articleUuid}, 'zh-cn', ${chinese}, '打开设置并选择重置密码。', 'published',
          NOW(), NOW())`
      await withSettings(mainLanguage('en', ['zh-cn']), async () => {
        expect(await searchTitles(request, '密码', 'zh-cn')).toContain(chinese)
      })
    }
  )

  test(
    'LANG-TOOL-5 a Polish help center keeps short words English rules would drop',
    { tag: ['@core', '@isolated'] },
    async ({ request, marker }) => {
      // "na" is not an English stopword, but "to" and "do" are; Polish needs them.
      const title = `Jak to zrobić ${marker}`
      await seedArticle(marker, 'pl', title, 'Przejdź do ustawień konta.')
      await withSettings(mainLanguage('pl'), async () => {
        expect(await searchTitles(request, 'to')).toContain(title)
      })
    }
  )
})
