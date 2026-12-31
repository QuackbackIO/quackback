import { describe, expect, it } from 'vitest'
import type { JSONContent } from '@tiptap/core'
import { sanitizeTiptapContent } from '@/lib/server/sanitize-tiptap'
import type { TiptapContent } from '@/lib/shared/schemas/posts'
import { MAX_STORED_DEPTH, MAX_STORED_NODES, wrapBlockImages } from '../block-images'

const image = (src = 'https://cdn.example.com/a.png'): JSONContent => ({
  type: 'image',
  attrs: { src },
})
const paragraph = (...content: JSONContent[]): JSONContent => ({ type: 'paragraph', content })
const doc = (...content: JSONContent[]): JSONContent => ({ type: 'doc', content })
const count = (node: JSONContent, type: string): number =>
  (node.type === type ? 1 : 0) + (node.content ?? []).reduce((n, c) => n + count(c, type), 0)
/** A quote nested until its child sits at `depth`. */
const nested = (depth: number, leaf: JSONContent): JSONContent => {
  let node = leaf
  for (let i = 1; i < depth; i++) node = { type: 'blockquote', content: [node] }
  return doc(node)
}

describe('wrapBlockImages', () => {
  it.each(['blockquote', 'listItem', 'taskItem', 'tableCell', 'tableHeader'])(
    'gives an image in a %s its own paragraph',
    (type) => {
      expect(wrapBlockImages(doc({ type, content: [image('a'), image('b')] }))).toEqual(
        doc({ type, content: [paragraph(image('a')), paragraph(image('b'))] })
      )
    }
  )

  it('returns the same object when every image is already in text', () => {
    const input = doc(
      paragraph({ type: 'text', text: 'a' }, image()),
      { type: 'heading', attrs: { level: 2 }, content: [image()] },
      { type: 'horizontalRule' }
    )
    expect(wrapBlockImages(input)).toBe(input)
  })

  it('leaves its input and the untouched branches as they are', () => {
    const kept = paragraph({ type: 'text', text: 'a' })
    const input = doc(kept, image())
    const before = structuredClone(input)
    expect(wrapBlockImages(input).content![0]).toBe(kept)
    expect(input).toEqual(before)
  })

  it('never costs an image at the depth limit', () => {
    for (let depth = MAX_STORED_DEPTH - 2; depth <= MAX_STORED_DEPTH; depth++) {
      const wrapped = wrapBlockImages(nested(depth, image()))
      expect(count(wrapped, 'paragraph')).toBe(depth < MAX_STORED_DEPTH ? 1 : 0)
      expect(count(sanitizeTiptapContent(wrapped as TiptapContent), 'image')).toBe(1)
    }
  })

  it('never costs content at the node limit', () => {
    const last = paragraph({ type: 'text', text: 'last' })
    for (const spare of [0, 1]) {
      // The document, the closing paragraph and its text, an image and its paragraph.
      const rules = MAX_STORED_NODES - 5 + 1 - spare
      const input = doc(
        image(),
        ...Array.from({ length: rules }, () => ({ type: 'horizontalRule' })),
        last
      )
      const wrapped = wrapBlockImages(input)
      expect(wrapped === input).toBe(spare === 0)
      expect(sanitizeTiptapContent(wrapped as TiptapContent).content!.at(-1)).toEqual(last)
    }
  })

  it('walks a document nested past the call stack', () => {
    expect(() => wrapBlockImages(nested(50_000, image()))).not.toThrow()
  })
})
