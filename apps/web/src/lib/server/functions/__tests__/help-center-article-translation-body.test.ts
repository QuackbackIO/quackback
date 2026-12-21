/**
 * The article editor opens a translation with its rich body. A translation
 * saved as Markdown only (as 0.16.1 saved one written by hand) has no stored
 * rich body, so the editor gets one built from the Markdown instead of an
 * empty page.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({ row: null as Record<string, unknown> | null }))

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const chain = {
      validator() {
        return chain
      },
      handler<T>(fn: T) {
        return fn
      },
    }
    return chain
  },
}))
vi.mock('../auth-helpers', () => ({ requireAuth: async () => ({}) }))
vi.mock('@/lib/server/domains/help-center/help-center-translations.service', () => ({
  getArticleTranslation: async () => hoisted.row,
}))

const { getArticleTranslationFn } =
  (await import('../help-center-article-languages')) as unknown as {
    getArticleTranslationFn: (args: {
      data: { articleId: string; locale: string }
    }) => Promise<{ content: string; contentJson: unknown } | null>
  }

const translation = (extra: Record<string, unknown>) => ({
  locale: 'de',
  title: 'Konto einrichten',
  description: null,
  content: '## Schritte\n\nGehe zu **Einstellungen**.\n\n- Name\n- Foto',
  status: 'published',
  updatedAt: new Date('2026-11-20T10:00:00.000Z'),
  ...extra,
})

/** Every node type in a document, depth first. */
function nodeTypes(node: unknown): string[] {
  if (!node) return []
  const n = node as { type?: string; marks?: { type: string }[]; content?: unknown[] }
  return [
    ...(n.type ? [n.type] : []),
    ...(n.marks ?? []).map((m) => `mark:${m.type}`),
    ...(n.content ?? []).flatMap(nodeTypes),
  ]
}

const read = () => getArticleTranslationFn({ data: { articleId: 'article_1', locale: 'de' } })

beforeEach(() => {
  hoisted.row = null
})

describe('a translation in the article editor', () => {
  it('opens a Markdown-only translation with a rich body built from its Markdown', async () => {
    hoisted.row = translation({ contentJson: null })
    const result = await read()
    const types = nodeTypes(result?.contentJson)
    expect(types[0]).toBe('doc')
    expect(types).toEqual(
      expect.arrayContaining(['heading', 'paragraph', 'mark:bold', 'bulletList', 'listItem'])
    )
    expect(JSON.stringify(result?.contentJson)).toContain('Einstellungen')
    // The Markdown itself is returned untouched.
    expect(result?.content).toBe(translation({}).content)
  })

  it('keeps a stored rich body as it is', async () => {
    const stored = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Gespeichert' }] }],
    }
    hoisted.row = translation({ contentJson: stored })
    expect((await read())?.contentJson).toEqual(stored)
  })

  it('is null when the article has no version in the language', async () => {
    expect(await read()).toBeNull()
  })
})
