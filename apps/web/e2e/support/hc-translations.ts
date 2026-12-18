/**
 * Helpers for the help center translation specs
 * (tests/support/languages-hc-*.spec.ts): an article at a given text
 * revision, a version of it in another language made from a given revision,
 * an AI update waiting beside it (passed or failed checks), the stored row,
 * the editor's language bar, and the daily catch-up run on demand.
 *
 *   const article = await seedRevisedArticle(collection, { title, body, revision: 2 })
 *   await seedVersion(article, 'de', { title, body, sourceRevision: 1, pending: { ... } })
 */
import { randomBytes } from 'node:crypto'
import { fromUuid, generateId, toUuid } from '@quackback/ids'
import { expect, type Page } from '@playwright/test'
import { pollFor, supportDb } from './db'
import { seedArticle, type SeededArticle, type SeededCollection } from './languages'

/** A TipTap doc with one paragraph per line of `text`. */
export function paragraphs(text: string) {
  return {
    type: 'doc',
    content: text
      .split('\n')
      .map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: line }] })),
  }
}

/** A TipTap doc: a paragraph with a link in it. */
export function linkDoc(before: string, label: string, href: string) {
  return {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: before },
          { type: 'text', text: label, marks: [{ type: 'link', attrs: { href } }] },
          { type: 'text', text: '.' },
        ],
      },
    ],
  }
}

export interface RevisedArticle extends SeededArticle {
  /** The article's TypeID, as the editor and the API name it. */
  id: string
}

/**
 * A published article at `revision` (its text changed `revision - 1` times),
 * optionally with a rich body other than one plain paragraph.
 */
export async function seedRevisedArticle(
  collection: Pick<SeededCollection, 'uuid'>,
  opts: {
    title: string
    body: string
    locale?: string
    revision?: number
    contentJson?: unknown
    published?: boolean
  }
): Promise<RevisedArticle> {
  const article = await seedArticle(collection, opts)
  const sql = supportDb()
  await sql`UPDATE kb_articles SET text_revision = ${opts.revision ?? 1}
    WHERE id = ${article.uuid}`
  if (opts.contentJson) {
    await sql`UPDATE kb_articles SET content_json = ${sql.json(opts.contentJson as never)}
      WHERE id = ${article.uuid}`
  }
  return { ...article, id: fromUuid('article', article.uuid) }
}

export interface CheckResult {
  ok: boolean
  problems: { code: string; detail?: string }[]
}

/**
 * A version of the article in `locale`, made from `sourceRevision` (whose
 * English was `sourceBody`), with an AI update waiting when `pending` is set.
 */
export async function seedVersion(
  article: Pick<RevisedArticle, 'uuid' | 'title' | 'body'>,
  locale: string,
  opts: {
    title: string
    body: string
    status?: 'draft' | 'published'
    sourceRevision?: number
    sourceBody?: string
    check?: CheckResult
    pending?: { title: string; body: string; revision: number; check?: CheckResult }
  }
): Promise<void> {
  const sql = supportDb()
  const source = { title: article.title, description: null, content: opts.sourceBody ?? '' }
  const pending = opts.pending
  await sql`INSERT INTO kb_article_translations (id, article_id, locale, title, content,
      content_json, status, source_revision, source_text, check_result, pending_title,
      pending_content, pending_content_json, pending_source_revision, pending_source_text,
      pending_at)
    VALUES (${toUuid(generateId('kb_article_translation'))}, ${article.uuid}, ${locale},
      ${opts.title}, ${opts.body}, ${sql.json(paragraphs(opts.body))},
      ${opts.status ?? 'published'}, ${opts.sourceRevision ?? 1},
      ${opts.sourceBody === undefined ? null : sql.json(source)},
      ${pending?.check ? sql.json(pending.check) : opts.check ? sql.json(opts.check) : null},
      ${pending?.title ?? null}, ${pending?.body ?? null},
      ${pending ? sql.json(paragraphs(pending.body)) : null}, ${pending?.revision ?? null},
      ${pending ? sql.json({ ...source, content: article.body }) : null},
      ${pending ? new Date() : null})`
}

/** One stored version: live text, state, the revision it was made from, and any waiting update. */
export async function versionRow(uuid: string, locale: string) {
  const [row] = await supportDb()`SELECT title, content, content_json, status, source_revision,
      pending_title, pending_source_revision, check_result
    FROM kb_article_translations WHERE article_id = ${uuid} AND locale = ${locale}`
  return (row ?? null) as {
    title: string
    content: string
    content_json: unknown
    status: string
    source_revision: number
    pending_title: string | null
    pending_source_revision: number | null
    check_result: CheckResult | null
  } | null
}

/** Open the article in the editor and return its language bar. */
export async function openArticleEditor(page: Page, articleId: string) {
  await page.goto(`/admin/help-center?article=${articleId}`)
  const bar = page.getByRole('tablist', { name: 'Article languages' })
  await expect(bar, `the editor at ${page.url()}`).toBeVisible({ timeout: 20_000 })
  return bar
}

/** The note above a translation (needs update, update ready, failed checks). */
export function strip(page: Page) {
  return page.getByRole('status').filter({ hasText: /article changed|AI update|AI draft/ })
}

/**
 * Run the daily translation catch-up now, as the 03:40 schedule would, and
 * wait for it to finish.
 */
export async function runTranslationCatchUp(marker: string): Promise<void> {
  const sql = supportDb()
  const jobId = `e2e-${marker}-catch-up-${randomBytes(3).toString('hex')}`
  await sql`INSERT INTO job_queue (job_id, queue, payload, status, run_at, max_attempts)
    VALUES (${jobId}, 'help-center-translate-catch-up', ${sql.json({})}, 'pending', now(), 1)`
  const done = await pollFor(
    'the translation catch-up to finish',
    async () => {
      const [row] = await sql`SELECT status, last_error FROM job_queue WHERE job_id = ${jobId}`
      return row && row.status !== 'pending' && row.status !== 'running' ? row : null
    },
    { timeoutMs: 30_000 }
  )
  expect(done.status, String(done.last_error)).toBe('succeeded')
}

/** Wait until no translation job for this article is still waiting or running. */
export async function translationJobsSettled(articleId: string): Promise<void> {
  const sql = supportDb()
  await pollFor(
    'the translation jobs to settle',
    async () => {
      const [row] = await sql`SELECT count(*)::int AS n FROM job_queue
        WHERE queue = 'help-center-translate' AND payload->>'articleId' = ${articleId}
          AND status IN ('pending', 'running')`
      return row.n === 0 ? true : null
    },
    { timeoutMs: 45_000 }
  )
}
