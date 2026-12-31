import { describe, it, expect } from 'vitest'
import {
  createPostSchema,
  createPublicPostSchema,
  editPostSchema,
  TIPTAP_MAX_DEPTH,
  tiptapContentSchema,
} from '../posts'
import { commentSchema } from '../comments'
import { generateId } from '@quackback/ids'

describe('tiptapContentSchema', () => {
  it('accepts link marks with null title attribute', () => {
    const input = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Check out ' },
            {
              type: 'text',
              text: 'https://example.com',
              marks: [
                {
                  type: 'link',
                  attrs: {
                    href: 'https://example.com',
                    target: '_blank',
                    rel: 'noopener noreferrer nofollow',
                    class: null,
                    title: null,
                  },
                },
              ],
            },
          ],
        },
      ],
    }
    const result = tiptapContentSchema.safeParse(input)
    expect(result.success).toBe(true)
  })

  it('accepts link marks without optional attrs', () => {
    const input = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'a link',
              marks: [
                {
                  type: 'link',
                  attrs: { href: 'https://example.com' },
                },
              ],
            },
          ],
        },
      ],
    }
    const result = tiptapContentSchema.safeParse(input)
    expect(result.success).toBe(true)
  })

  it('rejects mark attrs with non-primitive values', () => {
    const input = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'bad',
              marks: [
                {
                  type: 'bold',
                  attrs: { evil: { nested: 'object' } },
                },
              ],
            },
          ],
        },
      ],
    }
    const result = tiptapContentSchema.safeParse(input)
    expect(result.success).toBe(false)
  })
})

describe('createPublicPostSchema metadata', () => {
  const post = (metadata: Record<string, string>) =>
    createPublicPostSchema.parse({ boardId: 'board_x', title: 'T', metadata }).metadata

  it('keeps ordinary session context as sent', () => {
    expect(post({ plan: 'pro', page: 'https://example.com/settings' })).toEqual({
      plan: 'pro',
      page: 'https://example.com/settings',
    })
  })

  it('keeps the first 50 keys and drops the rest, without refusing the post', () => {
    const many = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, 'v']))
    const kept = post(many)!
    expect(Object.keys(kept)).toHaveLength(50)
    expect(kept.k0).toBe('v')
    expect(kept.k50).toBeUndefined()
  })

  it('drops a key over 100 characters or a value over 1,000, keeping the others', () => {
    expect(post({ ['k'.repeat(101)]: 'v', ok: 'yes' })).toEqual({ ok: 'yes' })
    expect(post({ long: 'v'.repeat(1001), ok: 'yes' })).toEqual({ ok: 'yes' })
    expect(post({ ['k'.repeat(100)]: 'v'.repeat(1000) })).toEqual({
      ['k'.repeat(100)]: 'v'.repeat(1000),
    })
  })

  it('stores nothing oversized from the crafted 400 KB payload', () => {
    const heavy = Object.fromEntries(
      Array.from({ length: 2000 }, (_, i) => [`k${i}`, 'v'.repeat(200)])
    )
    const kept = post(heavy)!
    expect(Object.keys(kept)).toHaveLength(50)
    expect(JSON.stringify(kept).length).toBeLessThan(50 * (100 + 1000 + 10))
  })
})

/** A doc whose single branch is `levels` blockquotes around one text node. */
function nestedDoc(levels: number) {
  let node: Record<string, unknown> = { type: 'text', text: 'x' }
  for (let i = 0; i < levels; i++) node = { type: 'blockquote', content: [node] }
  return { type: 'doc', content: [node] }
}

describe('tiptapContentSchema nesting', () => {
  // The doc is depth 0 and the innermost text node is depth `levels + 1`.
  it('accepts a document nested exactly to the limit', () => {
    expect(tiptapContentSchema.safeParse(nestedDoc(TIPTAP_MAX_DEPTH - 1)).success).toBe(true)
  })

  it('refuses a document one level past the limit', () => {
    const result = tiptapContentSchema.safeParse(nestedDoc(TIPTAP_MAX_DEPTH))
    expect(result.success).toBe(false)
    expect(result.error?.issues.map((issue) => issue.message)).toEqual([
      'Content is nested too deeply',
    ])
  })

  it('refuses an extremely deep document as a validation failure, not a thrown error', () => {
    for (const levels of [2_000, 20_000, 150_000]) {
      const result = tiptapContentSchema.safeParse(nestedDoc(levels))
      expect(result.success, String(levels)).toBe(false)
    }
  })

  it('refuses a deep document inside the public post schema', () => {
    const result = createPublicPostSchema.safeParse({
      boardId: 'board_x',
      title: 'T',
      content: 'x',
      contentJson: nestedDoc(20_000),
    })
    expect(result.success).toBe(false)
  })

  it('still refuses a value that is not a document', () => {
    for (const value of [null, 'doc', 7, [], { type: 'paragraph' }]) {
      expect(tiptapContentSchema.safeParse(value).success, JSON.stringify(value)).toBe(false)
    }
  })
})

describe('post and comment text limits', () => {
  const board = { boardId: 'board_x', title: 'T' }

  it('caps post content at 10,000 characters on every create and edit schema', () => {
    const atLimit = 'x'.repeat(10_000)
    const over = `${atLimit}x`
    const schemas = [
      [createPublicPostSchema, board],
      [createPostSchema, { ...board, boardId: generateId('board'), tagIds: [] }],
      [editPostSchema, { ...board, boardId: generateId('board'), tagIds: [] }],
    ] as const
    for (const [schema, rest] of schemas) {
      expect(schema.safeParse({ ...rest, content: atLimit }).success).toBe(true)
      expect(schema.safeParse({ ...rest, content: over }).success).toBe(false)
    }
  })

  it('caps a post title at 200 characters', () => {
    const attempt = (title: string) =>
      createPublicPostSchema.safeParse({ boardId: 'board_x', title, content: '' }).success
    expect(attempt('x'.repeat(200))).toBe(true)
    expect(attempt('x'.repeat(201))).toBe(false)
  })

  it('caps comment content at 5,000 characters', () => {
    expect(commentSchema.safeParse({ content: 'x'.repeat(5_000) }).success).toBe(true)
    expect(commentSchema.safeParse({ content: 'x'.repeat(5_001) }).success).toBe(false)
  })
})
