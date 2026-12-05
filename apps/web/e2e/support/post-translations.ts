/**
 * Helpers for the feedback post translation specs (area LANG-POST): a board
 * of German posts of its own, the fake AI's answers for their titles and
 * bodies, and the kept translations as the app stores them.
 *
 * The titles call carries only titles (`t-<marker>`); the post page's call
 * carries the title and body (`b-<marker>`), and its rule is scripted last,
 * so the newest matching rule answers each call.
 */
import { createHash } from 'node:crypto'
import type { Playwright } from '@playwright/test'
import { toUuid } from '@quackback/ids'
import { expect } from './fixtures'
import { supportDb } from './db'
import { fakeAi } from './fake-ai-client'
import { ticketApi } from './tickets'

export interface GermanPost {
  id: string
  title: string
  body: string
  /** The French the fake AI answers with. */
  french: { title: string; body: string }
}

export interface GermanBoard {
  id: string
  slug: string
  posts: [GermanPost, GermanPost]
  remove: () => Promise<void>
}

/** A public board with two German posts, each with its French translation ready. */
export async function seedGermanBoard(
  playwright: Playwright,
  baseURL: string | undefined,
  marker: string
): Promise<GermanBoard> {
  const api = await ticketApi(playwright, baseURL)
  const created = async (path: string, data: Record<string, unknown>) => {
    const res = await api.post(path, { data })
    expect(res.status(), await res.text()).toBe(201)
    return (await res.json()) as { data: { id: string; slug?: string } }
  }
  const board = (await created('/api/v1/boards', { name: `Ideen ${marker}` })).data
  const words = [
    {
      title: `Dunkelmodus t-${marker}`,
      body: `Bitte einen Dunkelmodus b-${marker}.`,
      french: {
        title: `Mode sombre t-${marker}`,
        body: `Un mode sombre, s’il vous plaît b-${marker}.`,
      },
    },
    {
      title: `CSV-Export t-${marker}`,
      body: `Bitte einen Export als CSV x-${marker}.`,
      french: {
        title: `Export CSV t-${marker}`,
        body: `Un export CSV, s’il vous plaît x-${marker}.`,
      },
    },
  ]
  const posts = [] as unknown as [GermanPost, GermanPost]
  for (const w of words) {
    const post = await created('/api/v1/posts', {
      boardId: board.id,
      title: w.title,
      content: w.body,
    })
    posts.push({ id: post.data.id, ...w })
  }
  return {
    id: board.id,
    slug: board.slug ?? '',
    posts,
    remove: async () => {
      await api.delete(`/api/v1/boards/${board.id}`).catch(() => undefined)
      await api.dispose()
    },
  }
}

/** The board's slug as stored (the create answer may leave it out). */
export async function boardSlug(boardId: string): Promise<string> {
  const [row] =
    await supportDb()`SELECT slug FROM boards WHERE id = ${toUuid(boardId as `board_${string}`)}`
  return row.slug as string
}

/** Script the fake AI's French titles for the board, then the first post's body. */
export async function scriptFrench(board: GermanBoard, marker: string): Promise<void> {
  await fakeAi.script({
    marker: `t-${marker}`,
    json: {
      titles: board.posts.map((p) => ({ id: p.id, sameLanguage: false, title: p.french.title })),
    },
  })
  const [first] = board.posts
  await fakeAi.script({
    marker: `b-${marker}`,
    json: {
      sourceLanguage: 'de',
      sameLanguage: false,
      title: first.french.title,
      body: first.french.body,
    },
  })
}

/** The opening words of the two post translation prompts (post-translation.prompt.ts). */
const TITLES_PROMPT = 'You translate the titles of feedback posts'
const BODY_PROMPT = 'You translate a feedback post on'

/**
 * Post translation calls the fake AI received for this marker. Other AI work
 * on a new post (embeddings, similar posts, summaries) carries its words too,
 * so only prompts that open as a translation are counted.
 */
export async function translationCalls(
  marker: string
): Promise<{ titles: number; bodies: number }> {
  const asked = await fakeAi.requests({ contains: marker, endpoint: 'chat' })
  return {
    titles: asked.filter((r) => r.text.includes(TITLES_PROMPT)).length,
    bodies: asked.filter((r) => r.text.includes(BODY_PROMPT)).length,
  }
}

/** Keep a French translation of a post as the app would, title and body. */
export async function keepFrench(post: GermanPost): Promise<void> {
  const sql = supportDb()
  const postUuid = toUuid(post.id as `post_${string}`)
  const [row] = await sql`SELECT title, content FROM posts WHERE id = ${postUuid}`
  const hash = createHash('sha256')
    .update(JSON.stringify({ v: 1, title: row.title, content: row.content }))
    .digest('hex')
  const contentJson = {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: post.french.body }] }],
  }
  await sql`INSERT INTO post_translations
      (id, post_id, locale, title, content, content_json, same_language, source_hash)
    VALUES (gen_random_uuid(), ${postUuid}, 'fr', ${post.french.title}, ${post.french.body},
      ${sql.json(contentJson)}, false, ${hash})
    ON CONFLICT (post_id, locale) DO NOTHING`
  await sql`UPDATE posts SET content_language = 'de' WHERE id = ${postUuid}`
}

/** The kept translations of a post, by language. */
export async function keptLocales(postId: string): Promise<string[]> {
  const rows = await supportDb()`SELECT locale FROM post_translations
    WHERE post_id = ${toUuid(postId as `post_${string}`)} ORDER BY locale`
  return rows.map((r) => r.locale as string)
}

/** The French name of a language, as the reader's browser says it. */
export function frenchName(tag: string): string {
  return new Intl.DisplayNames(['fr'], { type: 'language' }).of(tag) ?? tag
}

/**
 * A public roadmap with one column whose status the board's first post moves
 * to, so the post shows as a roadmap card. Removes it all, post first.
 */
export async function seedGermanRoadmap(
  playwright: Playwright,
  baseURL: string | undefined,
  board: GermanBoard,
  word: string
): Promise<{ id: string; remove: () => Promise<void> }> {
  const api = await ticketApi(playwright, baseURL)
  const created = async (path: string, data: Record<string, unknown>) => {
    const res = await api.post(path, { data })
    expect(res.status(), await res.text()).toBe(201)
    return ((await res.json()) as { data: { id: string } }).data.id
  }
  const statusId = await created('/api/v1/statuses', {
    name: `Geplant ${word}`,
    slug: `geplant_${word}`,
    color: '#3b82f6',
    category: 'active',
    showOnRoadmap: true,
  })
  const [first] = board.posts
  const moved = await api.patch(`/api/v1/posts/${first.id}`, { data: { statusId } })
  expect(moved.ok(), await moved.text()).toBe(true)
  const id = await created('/api/v1/roadmaps', {
    name: `Als Nächstes ${word}`,
    slug: `naechstes-${word}`,
    visibility: 'public',
    columns: [{ statusId, name: `Bald ${word}`, color: '#3b82f6', position: 0 }],
  })
  return {
    id,
    remove: async () => {
      await api.delete(`/api/v1/roadmaps/${id}`).catch(() => undefined)
      await api.delete(`/api/v1/posts/${first.id}`).catch(() => undefined)
      await api.delete(`/api/v1/statuses/${statusId}`).catch(() => undefined)
      await api.dispose()
    },
  }
}
