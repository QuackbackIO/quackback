import { describe, test, expect, vi } from 'vitest'
import type { JSONContent } from '@tiptap/core'
import {
  markdownToTiptapJson,
  tiptapJsonToMarkdown,
  contentJsonToMarkdown,
  projectContentJsonToMarkdown,
  commentMarkdownToTiptapJson,
  githubMarkdownToTiptapJson,
  normalizeGitHubMarkdown,
  tiptapJsonToText,
  hasTextLeaf,
  hasImageNode,
  hasExternalLink,
  commentPlainText,
  noteMarkdownToTiptapJson,
  mentionNodesToText,
  markdownToEmailText,
  tiptapJsonToEmailText,
} from '../markdown-tiptap'
import { failOnParserFault } from './markdown-fault-log'

vi.mock('@/lib/server/logger', async () => (await import('./markdown-fault-log')).loggerModule())

// Plain text is expected here of a limit, never of a fault in the code.
failOnParserFault()

describe('markdownToTiptapJson', () => {
  test('converts a simple paragraph', () => {
    const result = markdownToTiptapJson('Hello world')
    expect(result.type).toBe('doc')
    expect(result.content).toBeDefined()
    expect(result.content!.length).toBeGreaterThan(0)
    expect(result.content![0].type).toBe('paragraph')
  })

  test('converts headings', () => {
    const result = markdownToTiptapJson('# Heading 1\n\n## Heading 2\n\n### Heading 3')
    const headings = result.content!.filter((n) => n.type === 'heading')
    expect(headings).toHaveLength(3)
    expect(headings[0].attrs?.level).toBe(1)
    expect(headings[1].attrs?.level).toBe(2)
    expect(headings[2].attrs?.level).toBe(3)
  })

  test('converts bold and italic marks', () => {
    const result = markdownToTiptapJson('This is **bold** and *italic* text')
    const paragraph = result.content![0]
    expect(paragraph.type).toBe('paragraph')
    const textNodes = paragraph.content!
    const boldNode = textNodes.find((n) => n.marks?.some((m) => m.type === 'bold'))
    const italicNode = textNodes.find((n) => n.marks?.some((m) => m.type === 'italic'))
    expect(boldNode).toBeDefined()
    expect(italicNode).toBeDefined()
  })

  test('converts bullet lists', () => {
    const result = markdownToTiptapJson('- Item 1\n- Item 2\n- Item 3')
    const bulletList = result.content!.find((n) => n.type === 'bulletList')
    expect(bulletList).toBeDefined()
    expect(bulletList!.content).toHaveLength(3)
  })

  test('converts ordered lists', () => {
    const result = markdownToTiptapJson('1. First\n2. Second\n3. Third')
    const orderedList = result.content!.find((n) => n.type === 'orderedList')
    expect(orderedList).toBeDefined()
    expect(orderedList!.content).toHaveLength(3)
  })

  test('converts code blocks with language', () => {
    const result = markdownToTiptapJson('```javascript\nconst x = 1\n```')
    const codeBlock = result.content!.find((n) => n.type === 'codeBlock')
    expect(codeBlock).toBeDefined()
    expect(codeBlock!.attrs?.language).toBe('javascript')
  })

  test('converts links', () => {
    const result = markdownToTiptapJson('[Click here](https://example.com)')
    const paragraph = result.content![0]
    const linkNode = paragraph.content!.find((n) => n.marks?.some((m) => m.type === 'link'))
    expect(linkNode).toBeDefined()
    const linkMark = linkNode!.marks!.find((m) => m.type === 'link')
    expect(linkMark!.attrs?.href).toBe('https://example.com')
  })

  test('converts images', () => {
    const result = markdownToTiptapJson('![Alt text](https://example.com/image.png)')
    expect(result.content!.map((n) => n.type)).toEqual(['paragraph'])
    const image = result.content![0].content!.find((n) => n.type === 'image')
    expect(image).toBeDefined()
    expect(image!.attrs?.src).toBe('https://example.com/image.png')
    expect(image!.attrs?.alt).toBe('Alt text')
  })

  describe('an image paragraph in a list item reads back in place', () => {
    const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
    const src = 'https://example.com/image.png'
    const image = { type: 'paragraph', content: [{ type: 'image', attrs: { src } }] }
    const outline = (node: JSONContent): unknown =>
      node.type === 'text'
        ? node.text
        : node.type === 'image'
          ? node.attrs?.src
          : [node.type, ...(node.content ?? []).map(outline)]
    const before: [string, JSONContent[]][] = [
      ['text', []],
      [
        'a nested list',
        [{ type: 'bulletList', content: [{ type: 'listItem', content: [paragraph('Inner')] }] }],
      ],
      ['a quote', [{ type: 'blockquote', content: [paragraph('Quoted')] }]],
      ['a code block', [{ type: 'codeBlock', content: [{ type: 'text', text: 'code' }] }]],
    ]
    test.each([
      ...before.map(([name, nodes]) => ['bulletList', name, nodes] as const),
      ['orderedList', 'text', []] as const,
      ['taskList', 'text', []] as const,
    ])('%s, after %s', (list, _name, nodes) => {
      const item =
        list === 'taskList' ? { type: 'taskItem', attrs: { checked: false } } : { type: 'listItem' }
      const doc: JSONContent = {
        type: 'doc',
        content: [
          { type: list, content: [{ ...item, content: [paragraph('Save'), ...nodes, image] }] },
        ],
      }
      expect(outline(markdownToTiptapJson(tiptapJsonToMarkdown(doc)))).toEqual(outline(doc))
    })
  })

  describe('text after another block in a list item stays formatted', () => {
    const outline = (node: JSONContent): unknown =>
      node.type === 'text'
        ? [node.text, ...(node.marks ?? []).map((mark) => mark.type)]
        : node.type === 'image'
          ? node.attrs?.src
          : [node.type, ...(node.content ?? []).map(outline)]
    const src = 'https://example.com/image.png'

    const formatted = ['paragraph', ['Then '], ['bold', 'bold'], [' and '], ['link', 'link']]
    const text = 'Then **bold** and [link](https://example.com)'
    const outer = (markdown: string) =>
      (markdownToTiptapJson(markdown) as JSONContent).content![0].content![0]

    test.each([
      ['a numbered list', '  1. Inner\n\n'],
      ['a task list', '  - [ ] Inner\n\n'],
      ['a heading', '  ## Inner\n\n'],
      ['a code block', '  ```\n  code\n  ```\n'],
      ['a table', '  | a | b |\n  |---|---|\n  | 1 | 2 |\n\n'],
    ])('after %s', (_name, before) => {
      const start = `- Save\n${before}  `
      expect(outline(outer(start + text).content!.at(-1)!)).toEqual(formatted)
      expect(outline(outer(`${start}![](${src})`).content!.at(-1)!)).toEqual(['paragraph', src])
    })

    test('an image alone in an item is one paragraph', () => {
      expect(outer(`- ![](${src})`).content!.map(outline)).toEqual([['paragraph', src]])
    })

    test('at the start of an item, with a nested list and more text after it', () => {
      const item = outer(`- ${text}\n  - ## Inner\n  ${text}`)
      expect(item.content!.map(outline)).toEqual([
        formatted,
        ['bulletList', ['listItem', ['paragraph', ['Inner']]]],
        formatted,
      ])
    })

    test.each([
      ['a numbered item', '- Save\n  1. Inner\n    ## Heading\n    '],
      ['a task item', '- - [ ] Inner\n    ## Heading\n    '],
    ])('in %s inside another list', (_name, start) => {
      const inner = outer(start + text).content!.at(-1)!.content![0]
      expect(inner.content!.map(outline)).toEqual([
        ['paragraph', ['Inner']],
        ['heading', ['Heading']],
        formatted,
      ])
    })
  })

  test.each([
    ['aligned on the right', '  9. A\n 10. B\n     Text\n 11. C', [['A'], ['B Text'], ['C']]],
    ['far apart', '       1. A\n   10. B', [['A'], ['B']]],
    ['in a nested list', '1. A\n    9. B\n   10. C\n2. D', [['A', [['B'], ['C']]], ['D']]],
    [
      'with a list under a later item',
      '  1. A\n2. B\n   1. C\n3. D',
      [['A'], ['B', [['C']]], ['D']],
    ],
    [
      'with a list in line with the first item',
      '   1. A\n2. B\n   1. C\n3. D',
      [['A'], ['B', [['C']]], ['D']],
    ],
    ['with a list that starts another way', '    2. A\n4) B\n   5. C', [['A'], ['B', [['C']]]]],
    [
      'with a list far under a later item',
      ' 1. A\n4. B\n   70. C\n  6. D',
      [['A'], ['B', [['C'], ['D']]]],
    ],
  ])('keeps every numbered item when they do not line up: %s', (_name, markdown, expected) => {
    const items = (list: JSONContent): unknown[] =>
      list.content!.map((item) =>
        item.content!.map((node) =>
          node.type === 'orderedList'
            ? items(node)
            : node.content!.map((child) => child.text!.replace(/\s+/g, ' ')).join('')
        )
      )
    const doc = markdownToTiptapJson(markdown) as JSONContent
    expect(doc.content).toHaveLength(1)
    expect(items(doc.content![0])).toEqual(expected)
  })

  describe('a numbered list that does not line up reads as if it did', () => {
    const code = (fence: string, indent: string) =>
      [fence, 'code', '  two', '', '2. run', 'a) x', fence].map((line) => indent + line).join('\n')

    test.each([
      ['backticks later', `9. A\n 10. B\n${code('```', '     ')}\n 11. C`],
      ['tildes later', `9. A\n 10. B\n${code('~~~', '     ')}\n 11. C`],
      ['indented code later', '9. A\n 10. B\n\n         code\n           two\n\n 11. C'],
      ['a fence closed at the margin', '9. A\n 10. B\n     ```\n     code\n```\n 11. C'],
      ['text at the margin', '9. A\n 10. B\ntext\n 11. C'],
      ['text that starts like a marker', '9. A\n 10. B\n     Total. text\nSum. text\n 11. C'],
      ['tabs', '9. A\n 10. B\n\ttext\n\t- Inner\n 11. C'],
    ])('%s', (_name, rest) => {
      const doc = markdownToTiptapJson(`   ${rest}`)
      expect(doc).toEqual(markdownToTiptapJson(` ${rest}`))
      expect(doc.content![0].content!.length).toBeGreaterThan(1)
    })

    test.each(['```', '~~~'])('%s under the item that sets the indent', (fence) => {
      const list = (indent: string) =>
        markdownToTiptapJson(`${indent}9. A\n${code(fence, `${indent}   `)}\n 10. B\n 11. C`)
      expect(list('   ')).toEqual(list(' '))
      expect(list('   ').content![0].content).toHaveLength(3)
    })
  })

  test.each([
    ['one space', ' ```\n code\n ```'],
    ['three spaces', '   ```\n   code\n   ```'],
    ['tildes', '  ~~~\n  code\n  ~~~'],
    ['a quote', '>  ```\n>  code\n>  ```'],
    ['a bullet item', '- Save\n\n   ```\n   code\n   ```'],
    ['a task item', '- [ ] Save\n   ```\n   code\n   ```'],
    ['a bullet in a numbered item', '1. Save\n   - Inner\n     ```\n     code\n     ```'],
  ])('keeps a code block whose fence is indented: %s', (_name, markdown) => {
    const blocks: JSONContent[] = []
    const collect = (node: JSONContent) => {
      if (node.type === 'codeBlock') blocks.push(node)
      node.content?.forEach(collect)
    }
    collect(markdownToTiptapJson(markdown) as JSONContent)
    expect(blocks.map((block) => block.content)).toEqual([[{ type: 'text', text: 'code' }]])
  })

  test.each(['```', '~~~'])(
    'takes only its own indent off the code in an indented %s fence',
    (fence) => {
      const lines = ['  key:', '    child: 1', '', ' less', '\tif a:', '\t\tb', '  \tc']
      const doc = markdownToTiptapJson([`  ${fence}`, ...lines, `  ${fence}`].join('\n'))
      expect(doc.content).toHaveLength(1)
      expect(doc.content![0].content).toEqual([
        { type: 'text', text: 'key:\n  child: 1\n\nless\n\tif a:\n\t\tb\n\tc' },
      ])
    }
  )

  test.each([
    ['ends in code', ['a', '  b'], 'a\n  b'],
    ['ends in blank lines', ['a', '  b', '', '', ''], 'a\n  b\n\n'],
  ])('keeps every line of an indented fence that is never closed: %s', (_name, lines, code) => {
    const doc = markdownToTiptapJson(
      ['```js', ...lines].map((line) => line && `  ${line}`).join('\n')
    )
    expect(doc.content![0].content).toEqual([{ type: 'text', text: code }])
    expect(doc).toEqual(markdownToTiptapJson(['```js', ...lines].join('\n')))
  })

  test.each(['```', '~~~'])('takes the indent of a %s fence off a line of spaces once', (fence) => {
    const doc = markdownToTiptapJson(` ${fence}js\n a\n    \n\n`)
    expect(doc.content![0].content).toEqual([{ type: 'text', text: 'a\n   \n' }])
  })

  test('converts blockquotes', () => {
    const result = markdownToTiptapJson('> This is a quote')
    const blockquote = result.content!.find((n) => n.type === 'blockquote')
    expect(blockquote).toBeDefined()
  })

  test('converts horizontal rules', () => {
    const result = markdownToTiptapJson('Above\n\n---\n\nBelow')
    const hr = result.content!.find((n) => n.type === 'horizontalRule')
    expect(hr).toBeDefined()
  })

  test('converts task lists', () => {
    const result = markdownToTiptapJson('- [x] Done\n- [ ] Not done')
    const taskList = result.content!.find((n) => n.type === 'taskList')
    expect(taskList).toBeDefined()
    expect(taskList!.content).toHaveLength(2)
  })

  test('handles empty string', () => {
    const result = markdownToTiptapJson('')
    expect(result.type).toBe('doc')
  })

  test('handles complex changelog-like content', () => {
    const markdown = `## New Features

- **Slack integration** - Two new ways to send feedback from Slack
- **AI signals** - AI-generated insights surfaced in the post modal

## Bug Fixes

- Fixed OAuth token exchange error
- Fixed widget vote highlights after SSO identify`

    const result = markdownToTiptapJson(markdown)
    expect(result.type).toBe('doc')
    const headings = result.content!.filter((n) => n.type === 'heading')
    expect(headings.length).toBeGreaterThanOrEqual(2)
    const lists = result.content!.filter((n) => n.type === 'bulletList')
    expect(lists.length).toBeGreaterThanOrEqual(2)
  })
})

describe('a task with a Unicode line or paragraph separator in it', () => {
  const task = (checked: boolean, text: string): JSONContent => ({
    type: 'taskItem',
    attrs: { checked },
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  })

  test.each([
    ['line separator', '\u2028'],
    ['paragraph separator', '\u2029'],
  ])('keeps its text and its checkbox: %s', (_name, separator) => {
    const line = `- [x] Send${separator}the invoice`
    const list = { type: 'taskList', content: [task(true, 'Send the invoice')] }
    expect(markdownToTiptapJson(line).content).toEqual([list])
    // With a plain bullet in the list, the parser reads its tasks elsewhere.
    expect(markdownToTiptapJson(`${line}\n- Call`).content![0]).toEqual(list)
    expect(markdownToTiptapJson(`- Call\n${line}`).content![1]).toEqual(list)
    expect(markdownToTiptapJson(`> ${line}`).content![0]!.content).toEqual([list])
  })

  test.each(['- [X] ', '+ [x] ', '* [x] ', '>- [x] '])(
    'is read with every way to write a task, and every separator in it: %s',
    (marker) => {
      const [node] = markdownToTiptapJson(`${marker}a\u2028b\u2029c`).content!
      const list = marker.startsWith('>') ? node!.content![0] : node
      expect(list).toEqual({ type: 'taskList', content: [task(true, 'a b c')] })
    }
  )

  test('reads the same again after it is written as Markdown', () => {
    const doc = markdownToTiptapJson('> - [ ] a\u2028b\n>   - [x] c\u2029d\n> - e')
    const markdown = tiptapJsonToMarkdown(doc)
    expect(markdown).toContain('- [ ] a b\n>   - [x] c d')
    expect(markdownToTiptapJson(markdown)).toEqual(doc)
  })

  test('other lines keep the separator', () => {
    const text = 'one\u2028two'
    expect(markdownToTiptapJson(`- [ ] a\u2028b\n\n${text}`).content![1]).toEqual({
      type: 'paragraph',
      content: [{ type: 'text', text }],
    })
  })
})

describe('tiptapJsonToMarkdown', () => {
  test('serializes a simple paragraph', () => {
    const json = {
      type: 'doc' as const,
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Hello world' }],
        },
      ],
    }
    const result = tiptapJsonToMarkdown(json)
    expect(result).toContain('Hello world')
  })

  test('serializes headings with # syntax', () => {
    const json = {
      type: 'doc' as const,
      content: [
        {
          type: 'heading',
          attrs: { level: 2 },
          content: [{ type: 'text', text: 'My Heading' }],
        },
      ],
    }
    const result = tiptapJsonToMarkdown(json)
    expect(result).toContain('## My Heading')
  })

  test('serializes bold marks', () => {
    const json = {
      type: 'doc' as const,
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'This is ' },
            { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
            { type: 'text', text: ' text' },
          ],
        },
      ],
    }
    const result = tiptapJsonToMarkdown(json)
    expect(result).toContain('**bold**')
  })

  test('round-trips markdown through JSON and back', () => {
    const original = '## Heading\n\nA paragraph with **bold** text.\n\n- Item 1\n- Item 2'
    const json = markdownToTiptapJson(original)
    const roundTripped = tiptapJsonToMarkdown(json)

    // Round-tripped should contain the same semantic content
    expect(roundTripped).toContain('## Heading')
    expect(roundTripped).toContain('**bold**')
    expect(roundTripped).toContain('Item 1')
    expect(roundTripped).toContain('Item 2')
  })
})

describe('contentJsonToMarkdown', () => {
  const imageDoc = {
    type: 'doc' as const,
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Shipped a thing.' }] },
      {
        type: 'image',
        attrs: { src: 'https://cdn.example.com/shot.png', alt: 'Screenshot', title: null },
      },
    ],
  }

  test('serializes image nodes the stored markdown dropped', () => {
    // The reported bug: the API returned text-only markdown because the stored
    // `content` column lost images. Deriving from contentJson restores them.
    const result = contentJsonToMarkdown(imageDoc, 'Shipped a thing.')
    expect(result).toContain('Shipped a thing.')
    expect(result).toContain('![Screenshot](https://cdn.example.com/shot.png)')
  })

  test('serializes resizableImage nodes (the type the editor actually stores)', () => {
    // UI uploads are stored as `resizableImage`, which @tiptap/markdown's Image
    // extension does not know — they must be normalized to `image` first.
    const resizableDoc = {
      type: 'doc' as const,
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Look:' }] },
        {
          type: 'resizableImage',
          attrs: { src: 'https://cdn.example.com/r.png', alt: 'Resized', title: null, width: 400 },
        },
      ],
    }
    const result = contentJsonToMarkdown(resizableDoc, 'Look:')
    expect(result).toContain('![Resized](https://cdn.example.com/r.png)')
  })

  test('keeps mentions (as @label) when restoring an image', () => {
    // The server manager has no mention extension, so re-serializing must not
    // drop it; normalize it to the @label text instead.
    const doc = {
      type: 'doc' as const,
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'cc ' },
            { type: 'mention', attrs: { id: 'p1', label: 'Alice' } },
          ],
        },
        { type: 'image', attrs: { src: 'https://cdn.example.com/s.png', alt: 'S', title: null } },
      ],
    }
    const result = contentJsonToMarkdown(doc, 'cc @Alice')
    expect(result).toContain('@Alice')
    expect(result).toContain('![S](https://cdn.example.com/s.png)')
  })

  test('keeps images when they coexist with a YouTube embed', () => {
    const doc = {
      type: 'doc' as const,
      content: [
        { type: 'image', attrs: { src: 'https://cdn.example.com/s.png', alt: 'S', title: null } },
        { type: 'youtube', attrs: { src: 'https://youtu.be/abc' } },
      ],
    }
    const result = contentJsonToMarkdown(doc, 'stale stored markdown')
    expect(result).toContain('![S](https://cdn.example.com/s.png)')
    expect(result).toContain('https://youtu.be/abc')
  })

  test('keeps images when they coexist with emoji and Quackback embeds', () => {
    const doc = {
      type: 'doc' as const,
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Launch ' },
            { type: 'emoji', attrs: { name: 'tada', emoji: '🎉' } },
          ],
        },
        { type: 'resizableImage', attrs: { src: 'https://cdn.example.com/s.png', alt: 'S' } },
        { type: 'quackbackEmbed', attrs: { kind: 'post', id: 'post_123' } },
      ],
    }
    const result = contentJsonToMarkdown(doc, 'stale stored markdown')
    expect(result).toContain('🎉')
    expect(result).toContain('![S](https://cdn.example.com/s.png)')
    // The serializer escapes markdown punctuation in literal text, so the
    // placeholder arrives as `\[Embedded post: post\_123\]`. Compare with the
    // escapes stripped: what matters is that the embed survives the round trip,
    // not which characters the serializer chose to protect.
    expect(result.replace(/\\/g, '')).toContain('[Embedded post: post_123]')
  })

  test('projects the persisted Unicode emoji glyph', () => {
    const doc = {
      type: 'doc' as const,
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Luck ' },
            { type: 'emoji', attrs: { name: 'crossed_fingers', emoji: '🤞' } },
          ],
        },
      ],
    }
    const result = projectContentJsonToMarkdown(doc, 'fallback')
    expect(result).toContain('🤞')
    expect(result).not.toContain(':crossed_fingers:')
  })

  test('projects current text for an image-free structured-only edit', () => {
    const doc = {
      type: 'doc' as const,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'New structured text' }] }],
    }
    expect(projectContentJsonToMarkdown(doc, 'stale text')).toContain('New structured text')
  })

  test('returns the stored markdown verbatim for image-free content', () => {
    // No images means the stored column is already faithful; don't re-serialize
    // (and risk reformatting) what was correct.
    const noImageDoc = {
      type: 'doc' as const,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Just text' }] }],
    }
    expect(contentJsonToMarkdown(noImageDoc, '_Just_ text')).toBe('_Just_ text')
  })

  test.each([null, undefined])(
    'falls back to stored markdown when contentJson is %s (legacy rows)',
    (value) => {
      expect(contentJsonToMarkdown(value, '# Legacy\n\nPlain markdown')).toBe(
        '# Legacy\n\nPlain markdown'
      )
    }
  )

  test('falls back when contentJson has no real content', () => {
    expect(contentJsonToMarkdown({ type: 'doc', content: [] }, 'fallback text')).toBe(
      'fallback text'
    )
  })

  test('falls back instead of throwing on malformed contentJson', () => {
    // A corrupt/unexpected shape must never 500 a read endpoint.
    const malformed = { not: 'a real doc' } as unknown as Parameters<
      typeof contentJsonToMarkdown
    >[0]
    expect(contentJsonToMarkdown(malformed, 'safe fallback')).toBe('safe fallback')
  })

  test.each([
    ['content is a string', { type: 'doc', content: 'oops' }],
    ['content is an object', { type: 'doc', content: { bad: 1 } }],
  ])('falls back when %s (image scan must not throw)', (_label, doc) => {
    // The image scan runs before the serialize try/catch, so a row whose
    // `content` is present but not an array must not throw a read into a 500.
    const malformed = doc as unknown as Parameters<typeof contentJsonToMarkdown>[0]
    expect(contentJsonToMarkdown(malformed, 'safe fallback')).toBe('safe fallback')
  })
})

describe('commentMarkdownToTiptapJson', () => {
  test('plain text becomes a paragraph', () => {
    const result = commentMarkdownToTiptapJson('Hello world')
    expect(result.type).toBe('doc')
    expect(result.content![0].type).toBe('paragraph')
  })

  test('renders headings, bold, italic, lists, code, links', () => {
    const md =
      '## Heading\n\n**bold** and *italic*\n\n- one\n- two\n\n`inline` and [link](https://example.com)'
    const result = commentMarkdownToTiptapJson(md)
    const types = new Set(result.content!.map((n) => n.type))
    expect(types.has('heading')).toBe(true)
    expect(types.has('bulletList')).toBe(true)
    expect(types.has('paragraph')).toBe(true)
  })

  test('image markdown produces an image node', () => {
    const result = commentMarkdownToTiptapJson('![alt](https://example.com/x.png)')
    const hasImage = JSON.stringify(result).includes('"type":"image"')
    expect(hasImage).toBe(true)
  })

  test('table markdown produces a table node', () => {
    const md = '| a | b |\n|---|---|\n| 1 | 2 |'
    const result = commentMarkdownToTiptapJson(md)
    const hasTable = JSON.stringify(result).includes('"type":"table"')
    expect(hasTable).toBe(true)
  })

  test('javascript: links are stripped or escaped', () => {
    const result = commentMarkdownToTiptapJson('[click](javascript:alert(1))')
    const json = JSON.stringify(result)
    expect(json.toLowerCase()).not.toContain('javascript:')
  })

  test('data: links are stripped', () => {
    const result = commentMarkdownToTiptapJson('[click](data:text/html,<h1>x</h1>)')
    const json = JSON.stringify(result)
    expect(json.toLowerCase()).not.toContain('data:')
  })

  test('script tags in markdown do not produce script nodes', () => {
    const result = commentMarkdownToTiptapJson('<script>alert(1)</script>\n\nHello')
    const json = JSON.stringify(result)
    expect(json).not.toContain('"type":"script"')
  })

  test('single newline stays in one paragraph (same as posts)', () => {
    const result = commentMarkdownToTiptapJson('line one\nline two')
    const json = JSON.stringify(result)
    expect(json).toContain('line one')
    expect(json).toContain('line two')
  })

  test('Unicode emoji characters in markdown survive as plain text', () => {
    // The composer inserts emojis as native Unicode chars. When the
    // markdown round-trips through the server parser (used by API clients
    // that POST `content` only), the emoji must survive in the resulting
    // doc — otherwise React renders empty paragraphs where users typed
    // smileys.
    const result = commentMarkdownToTiptapJson('Hello 😀 world!')
    const json = JSON.stringify(result)
    expect(json).toContain('😀')
  })
})

describe('githubMarkdownToTiptapJson', () => {
  test('turns a literal backslash-n body into real line breaks', () => {
    expect(normalizeGitHubMarkdown('Steps:\\n1. Open Safari')).toBe('Steps:\n1. Open Safari')
    const result = githubMarkdownToTiptapJson(
      'Steps:\\n1. Open checkout on Safari 17\\n2. Submit payment'
    )
    const json = JSON.stringify(result)
    expect(json).not.toContain('\\n')
    expect(json).toContain('Steps:')
    expect(json).toContain('Open checkout')
    expect(json).toContain('orderedList')
  })
})

describe('tiptapJsonToText', () => {
  test('keeps an emoji node as its character', () => {
    const doc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Nice ' },
            { type: 'emoji', attrs: { emoji: '🎉' } },
            { type: 'text', text: ' work' },
          ],
        },
      ],
    }
    expect(tiptapJsonToText(doc)).toBe('Nice 🎉 work')
  })

  test('joins multiple paragraphs with a newline', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'First paragraph.' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Second paragraph.' }] },
      ],
    }
    expect(tiptapJsonToText(doc)).toBe('First paragraph.\nSecond paragraph.')
  })

  test('renders a bullet list as one item per line', () => {
    const doc = {
      type: 'doc',
      content: [
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item 1' }] }],
            },
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item 2' }] }],
            },
          ],
        },
      ],
    }
    expect(tiptapJsonToText(doc)).toBe('Item 1\nItem 2')
  })

  test('renders an image node as [image]', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Look:' }] },
        { type: 'chatImage', attrs: { src: 'https://cdn.example.com/x.png' } },
      ],
    }
    expect(tiptapJsonToText(doc)).toContain('[image]')
  })

  test('a mention with an empty or missing label never falls back to its principal id', () => {
    for (const attrs of [{ id: 'principal_x', label: '' }, { id: 'principal_x' }] as Record<
      string,
      string
    >[]) {
      const text = tiptapJsonToText({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'mention', attrs }] }],
      })
      expect(text).toBe('@someone')
    }
  })

  test('renders a mention as @label', () => {
    const doc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'cc ' },
            { type: 'mention', attrs: { id: 'p1', label: 'Alice' } },
          ],
        },
      ],
    }
    expect(tiptapJsonToText(doc)).toBe('cc @Alice')
  })

  test('a hard break becomes a newline', () => {
    const doc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'line one' },
            { type: 'hardBreak' },
            { type: 'text', text: 'line two' },
          ],
        },
      ],
    }
    expect(tiptapJsonToText(doc)).toBe('line one\nline two')
  })

  test('an empty doc returns an empty string', () => {
    expect(tiptapJsonToText({ type: 'doc', content: [] })).toBe('')
  })

  test('an image-only doc still renders [image] (callers, not this helper, decide whether to use it)', () => {
    const doc = {
      type: 'doc',
      content: [{ type: 'chatImage', attrs: { src: 'https://cdn.example.com/x.png' } }],
    }
    expect(tiptapJsonToText(doc)).toBe('[image]')
  })
})

describe('hasTextLeaf', () => {
  test('true for a doc with real text', () => {
    const doc = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }],
    }
    expect(hasTextLeaf(doc)).toBe(true)
  })

  test('false for an image-only doc', () => {
    const doc = {
      type: 'doc',
      content: [{ type: 'chatImage', attrs: { src: 'https://cdn.example.com/x.png' } }],
    }
    expect(hasTextLeaf(doc)).toBe(false)
  })

  test('false for a doc whose only text node is whitespace', () => {
    const doc = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '   ' }] }],
    }
    expect(hasTextLeaf(doc)).toBe(false)
  })

  test('false for null/undefined', () => {
    expect(hasTextLeaf(null)).toBe(false)
    expect(hasTextLeaf(undefined)).toBe(false)
  })
})

describe('hasImageNode / hasExternalLink / commentPlainText', () => {
  const imageDoc = {
    type: 'doc',
    content: [{ type: 'image', attrs: { src: 'https://cdn.example.com/x.png' } }],
  }
  const linkDoc = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: 'click',
            marks: [{ type: 'link', attrs: { href: 'https://evil.example' } }],
          },
        ],
      },
    ],
  }
  const mentionDoc = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'mention', attrs: { id: 'principal_x', label: 'Ada' } }],
      },
    ],
  }

  test('hasImageNode finds image and resizableImage', () => {
    expect(hasImageNode(imageDoc)).toBe(true)
    expect(
      hasImageNode({ type: 'doc', content: [{ type: 'resizableImage', attrs: { src: 'x' } }] })
    ).toBe(true)
    expect(hasImageNode(linkDoc)).toBe(false)
    expect(hasImageNode(null)).toBe(false)
  })

  test('hasExternalLink finds http(s) link marks and not mentions', () => {
    expect(hasExternalLink(linkDoc)).toBe(true)
    expect(hasExternalLink(mentionDoc)).toBe(false)
    expect(hasExternalLink(null, 'see https://evil.example/path')).toBe(true)
    expect(hasExternalLink(null, 'no urls here')).toBe(false)
  })

  test('hasExternalLink ignores same-origin and internal product URLs', () => {
    const origin = 'https://acme.example'
    expect(hasExternalLink(null, `${origin}/b/ideas/posts/post_01abc`, origin)).toBe(false)
    expect(hasExternalLink(null, 'https://other.example/page', origin)).toBe(true)
  })

  test('commentPlainText yields [image] for image-only comments', () => {
    expect(commentPlainText({ content: '', contentJson: imageDoc })).toBe('[image]')
  })

  test('commentPlainText parses image markdown when JSON is absent', () => {
    expect(commentPlainText({ content: '![alt](https://example.com/x.png)' })).toBe('[image]')
  })
})

describe('noteMarkdownToTiptapJson', () => {
  const ID = 'principal_01m98exay6e8h9qgfsgckp2crm'
  const firstParagraphOf = (doc: { content?: Array<{ content?: unknown }> }) =>
    doc.content?.[0]?.content as unknown as Array<Record<string, unknown>>
  const firstParagraph = (md: string) => firstParagraphOf(noteMarkdownToTiptapJson(md))
  const mentionsIn = (doc: unknown) =>
    JSON.stringify(doc)
      .match(/"type":"mention","attrs":\{[^}]*\}/g)
      ?.map((m) => JSON.parse(m.slice(m.indexOf('{'))) as Record<string, string>) ?? []

  test('reads the composer mention directive as a mention node', () => {
    expect(firstParagraph(`Heads up [@ id="${ID}" label="Quinn Johnson"] please look`)).toEqual([
      { type: 'text', text: 'Heads up ' },
      { type: 'mention', attrs: expect.objectContaining({ id: ID, label: 'Quinn Johnson' }) },
      { type: 'text', text: ' please look' },
    ])
  })

  test.each([
    ['quoted label', `[@ id="${ID}" label="Ann "Bee" Cee"]`, { id: ID, label: 'Ann "Bee" Cee' }],
    ['bracket in label', `[@ id="${ID}" label="A]B"]`, { id: ID, label: 'A]B' }],
    ['no label', `[@ id="${ID}"]`, { id: ID }],
    ['extra attribute', `[@ id="${ID}" label="L" char="#"]`, { id: ID, label: 'L' }],
  ])('reads the directive as the composer writes it: %s', (_name, directive, attrs) => {
    expect(firstParagraph(`Hi ${directive} bye`)).toEqual([
      { type: 'text', text: 'Hi ' },
      { type: 'mention', attrs: expect.objectContaining(attrs) },
      { type: 'text', text: ' bye' },
    ])
  })

  test('reads two mentions in one line', () => {
    const nodes = firstParagraph(`[@ id="a" label="One"] and [@ id="b" label="Two"]`)
    expect(nodes.filter((n) => n.type === 'mention').map((n) => n.attrs)).toEqual([
      expect.objectContaining({ id: 'a', label: 'One' }),
      expect.objectContaining({ id: 'b', label: 'Two' }),
    ])
  })

  test('a line opening with a mention and a colon stays a paragraph', () => {
    expect(firstParagraph(`[@ id="${ID}" label="Casey"]: https://x.test/a`)).toEqual([
      { type: 'mention', attrs: expect.objectContaining({ id: ID, label: 'Casey' }) },
      expect.objectContaining({ type: 'text' }),
      expect.anything(),
    ])
    const text = JSON.stringify(noteMarkdownToTiptapJson(`[@ id="${ID}" label="Casey"]: FYI`))
    expect(text).toContain('"mention"')
    expect(text).toContain(': FYI')
    expect(text).not.toContain('\\\\:')
  })

  test('a bracket starting with @ but naming no id stays text', () => {
    expect(firstParagraph('ping [@channel] and [@ label="Nobody"] now')).toEqual([
      { type: 'text', text: 'ping [@channel] and [@ label="Nobody"] now' },
    ])
  })

  test('a directive with an empty id stays text', () => {
    expect(firstParagraph('ping [@ id="" label="Nobody"] now')).toEqual([
      { type: 'text', text: 'ping [@ id="" label="Nobody"] now' },
    ])
  })

  test('an escaped directive stays text, read as plain markdown reads it', () => {
    const md = `see \\[@ id="${ID}" label="A"] and [@ id="b" label="B"]`
    const doc = noteMarkdownToTiptapJson(md)
    expect(firstParagraphOf(doc)).toEqual([
      { type: 'text', text: `see [@ id="${ID}" label="A"] and ` },
      { type: 'mention', attrs: expect.objectContaining({ id: 'b', label: 'B' }) },
    ])
    const escapedOnly = `see \\[@ id="${ID}" label="A"] now`
    expect(noteMarkdownToTiptapJson(escapedOnly)).toEqual(markdownToTiptapJson(escapedOnly))
  })

  test('an escaped backslash before a directive leaves the directive a mention', () => {
    const nodes = firstParagraph(`a \\\\[@ id="${ID}" label="A"]`)
    expect(nodes).toEqual([
      { type: 'text', text: 'a \\' },
      { type: 'mention', attrs: expect.objectContaining({ id: ID, label: 'A' }) },
    ])
  })

  test.each([
    ['an image alt', `![[@ id="a" label="A"]](https://x.test/i.png)`, '"alt":"@A"'],
    ['an angle link target', `[t](<[@ id="a" label="A"]>)`, '"href":"@A"'],
    ['a link title', `[t](https://x.test '[@ id="a" label="A"]')`, '"title":"@A"'],
  ])('a directive in %s reads as @Name, and other mentions still count', (_name, part, kept) => {
    const doc = noteMarkdownToTiptapJson(`${part} and [@ id="b" label="B"]`)
    const json = JSON.stringify(doc)
    const mentions = firstParagraphOf(doc).filter((n) => n.type === 'mention')
    expect(mentions).toEqual([
      { type: 'mention', attrs: expect.objectContaining({ id: 'b', label: 'B' }) },
    ])
    expect(json).toContain(kept)
    expect(json).not.toContain('id=')
    expect(json).not.toMatch(/[-]/)
  })

  test('a directive as a link target reads as plain markdown reads it: text, with the mention in it', () => {
    expect(firstParagraph(`see [docs]([@ id="a" label="A"]) and more`)).toEqual([
      { type: 'text', text: 'see [docs](' },
      { type: 'mention', attrs: { id: 'a', label: 'A' } },
      { type: 'text', text: ') and more' },
    ])
  })

  test('a directive as a link definition target keeps its line, with the mention in it', () => {
    expect(firstParagraph('[FYI]: [@ id="a" label="A"]')).toEqual([
      { type: 'text', text: '[FYI]: ' },
      { type: 'mention', attrs: { id: 'a', label: 'A' } },
    ])
    const doc = noteMarkdownToTiptapJson(
      '[Owner]: [@ id="a" label="A"]\nplease take this one [@ id="b" label="B"]'
    )
    expect(firstParagraphOf(doc)).toEqual([
      { type: 'text', text: '[Owner]: ' },
      { type: 'mention', attrs: { id: 'a', label: 'A' } },
      { type: 'text', text: '\nplease take this one ' },
      { type: 'mention', attrs: { id: 'b', label: 'B' } },
    ])
  })

  test.each([
    ['a quote ending the next line', '[FYI]: [@ id="a" label="A"]\nplease look"', '\nplease look"'],
    ['a lone quote after it', '[Owner]: [@ id="a" label="A"] "', ' "'],
    ['a quote alone on the next line', '[FYI]: [@ id="a" label="A"]\n"', '\n"'],
    [
      'a quote two lines down',
      '[FYI]: [@ id="a" label="A"]\nplease look at this\nand that"',
      '\nplease look at this\nand that"',
    ],
  ])('a directive as a link definition target keeps its line with %s', (_name, md, after) => {
    const [label] = md.split(' [@') as [string]
    expect(firstParagraph(md)).toEqual([
      { type: 'text', text: `${label} ` },
      { type: 'mention', attrs: { id: 'a', label: 'A' } },
      { type: 'text', text: after },
    ])
  })

  test('a backslash in a label escapes what follows it, as plain markdown reads it', () => {
    // Markdown reads `\'` as a quote inside the title, so the title holds the
    // directive and the link stands; that directive reads as @Name.
    const doc = noteMarkdownToTiptapJson(
      `see [l](https://x.test '[@ id="e" label="a\\'"]') and [@ id="q" label="Quinn"]`
    )
    expect(mentionsIn(doc)).toEqual([{ id: 'q', label: 'Quinn' }])
    expect(firstParagraphOf(doc)[1]).toEqual(
      expect.objectContaining({ text: 'l', marks: [expect.objectContaining({ type: 'link' })] })
    )
  })

  test('a later paragraph is untouched by a definition target with a quote below it', () => {
    const doc = noteMarkdownToTiptapJson(
      '[FYI]: [@ id="a" label="A"]\nplease look\nand that"\n\nnext [@ id="b" label="B"]'
    )
    expect(mentionsIn(doc)).toEqual([
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
    ])
  })

  test('a directive in a double-quoted link definition title keeps its line, as markdown does', () => {
    const json = JSON.stringify(
      noteMarkdownToTiptapJson('[FYI]: https://x.test "[@ id="a" label="A"]"')
    )
    expect(json).toContain('"text":"[FYI]: "')
    expect(json).toContain('"mention"')
    expect(json).not.toMatch(/[-]/)
  })

  test('a quote in a label in a single-quoted definition title: the line reads as text, with its mention', () => {
    const doc = noteMarkdownToTiptapJson(
      `[x]: https://x.test '[@ id="e" label="it's"]'\n\n` +
        '**Note** id="main"] stays, and [@ id="q" label="Quinn"] should be notified'
    )
    const json = JSON.stringify(doc)
    expect(json).toContain(`"text":" '"},{"type":"mention","attrs":{"id":"e","label":"it's"}}`)
    expect(json).toContain('"text":" id=\\"main\\"] stays, and "')
    expect(json).not.toContain('@someone')
    expect(doc.content?.[1]?.content).toContainEqual({
      type: 'mention',
      attrs: { id: 'q', label: 'Quinn' },
    })
  })

  test.each([
    [
      'in the title',
      `[x]: https://x.test '[@ id="e" label="it's"]\nplease [@ id="q" label="Quinn"] look'`,
    ],
    [
      'on the next line',
      `[x]: https://x.test\n'[@ id="e" label="it's"]\n[@ id="q" label="Quinn"] look'`,
    ],
    [
      'in a link title',
      `see [l](https://x.test '[@ id="e" label="it's"]\nplease [@ id="q" label="Quinn"] look')`,
    ],
    [
      'in a parenthesised title',
      `[x]: https://x.test ([@ id="e" label="a)b"]\n[@ id="q" label="Quinn"] look)`,
    ],
    [
      'a quote, a letter, then a parenthesis',
      `see [l](https://x.test '[@ id="e" label="x'y) z"]') [@ id="q" label="Quinn"]`,
    ],
    [
      'an open parenthesis in a parenthesised title',
      `[x]: https://x.test ([@ id="e" label="a(b"]\n[@ id="q" label="Quinn"] look)`,
    ],
    ['< in an angle-bracket target', `[t](<[@ id="e" label="a<b"]>) [@ id="q" label="Quinn"]`],
    ['> in an angle-bracket target', `[t](<[@ id="e" label="a>b"]>) [@ id="q" label="Quinn"]`],
  ])(
    'a quote, parenthesis or angle bracket in one label never turns another mention into text (%s)',
    (_name, md) => {
      // Markdown reads these lines as a paragraph, so both directives are mentions.
      expect(mentionsIn(noteMarkdownToTiptapJson(md))).toEqual([
        { id: 'e', label: expect.any(String) },
        { id: 'q', label: 'Quinn' },
      ])
      expect(JSON.stringify(noteMarkdownToTiptapJson(md))).not.toMatch(/@Quinn|id=/)
    }
  )

  test('a directive markdown drops in a table, as it drops any text there, does not turn off the others', () => {
    const md =
      '| owner | [@ id="q" label="Quinn"] |\n|---|---|\n| r | b | cc [@ id="e" label="Emily"]'
    const json = JSON.stringify(noteMarkdownToTiptapJson(md))
    expect(json).toContain('{"type":"mention","attrs":{"id":"q","label":"Quinn"}}')
    expect(json).not.toContain('"e"')
    expect(json).not.toContain('Emily')
    expect(JSON.stringify(markdownToTiptapJson(md))).not.toContain('Emily')
  })

  test('a directive as link text keeps the mention and leaves no id anywhere', () => {
    for (const md of [
      `![[@ id="e" label="E"]](https://x.test/i.png)\n\n[@ id="q" label="Quinn"](https://x.test/profile) please look`,
      '| owner | [@ id="q" label="Quinn"](https://x.test) |\n|---|---|\n| r | b | cc [@ id="e" label="Emily"]',
    ]) {
      const json = JSON.stringify(noteMarkdownToTiptapJson(md))
      expect(json).toContain('{"type":"mention","attrs":{"id":"q","label":"Quinn"}}')
      expect(json).not.toMatch(/id=|"e"/)
    }
  })

  test('a directive right after a bare URL reads as @Name, and other mentions still count', () => {
    const doc = noteMarkdownToTiptapJson(
      '[@ id="b" label="B"] see https://x.test/a[@ id="a" label="A"]'
    )
    const json = JSON.stringify(doc)
    expect(firstParagraphOf(doc)[0]).toEqual({
      type: 'mention',
      attrs: expect.objectContaining({ id: 'b', label: 'B' }),
    })
    expect(json).toContain('https://x.test/a@A')
    expect(json).not.toContain('"a"')
    expect(json).not.toMatch(/[-]/)
  })

  test('a directive written as text is escaped, so its label stays plain', () => {
    const json = JSON.stringify(
      noteMarkdownToTiptapJson('see https://x.test/a[@ id="a" label="x *y* [y](z) ~~s~~ <b>"]')
    )
    expect(json).toContain('"text":" *y* [y](z) ~~s~~ <b>"')
    expect(json).not.toMatch(/"(italic|strike|bold)"|"href":"z"|"a"/)
  })

  test('a pipe in a label written as text stays in its table cell', () => {
    const md = '| h | i |\n|---|---|\n| see https://x.test/a[@ id="a" label="p|q"] | z |'
    const json = JSON.stringify(noteMarkdownToTiptapJson(md))
    expect(json).toContain('@p|q')
    expect(json).toContain('"text":"z"')
  })

  test('a mention a neighbour written as text pulls into a bare URL reads as @Name there', () => {
    const doc = noteMarkdownToTiptapJson(
      'see www.x.test/[@ id="a" label="A"][@ id="b" label="B"] tail [@ id="c" label="C"]'
    )
    expect(firstParagraphOf(doc)).toEqual([
      { type: 'text', text: 'see ' },
      {
        type: 'text',
        text: 'www.x.test/@A@B',
        marks: [{ type: 'link', attrs: { href: 'http://www.x.test/@A@B', title: null } }],
      },
      { type: 'text', text: ' tail ' },
      { type: 'mention', attrs: { id: 'c', label: 'C' } },
    ])
  })

  test('code and ordinary text are left alone when a directive is written as text', () => {
    const doc = noteMarkdownToTiptapJson(
      `![[@ id="a" label="it's"]](https://x.test/i.png)\n\n` +
        'use id="main" and `[@ id="c" label="C"]` then [@ id="d" label="D"]'
    )
    const json = JSON.stringify(doc)
    expect(json).toContain(`"alt":"@it's"`)
    expect(json).toContain('use id=\\"main\\" and ')
    expect(json).toContain('"text":"[@ id=\\"c\\" label=\\"C\\"]"')
    expect(json).toContain('{"type":"mention","attrs":{"id":"d","label":"D"}}')
    expect(json).not.toContain('id=\\"a')
  })

  test('a directive with no label, where it cannot be a mention, reads as @someone', () => {
    const json = JSON.stringify(noteMarkdownToTiptapJson('![[@ id="a"]](https://x.test/i.png)'))
    expect(json).toContain('"alt":"@someone"')
  })

  test('a directive nested in a label leaves no id in the label', () => {
    const doc = noteMarkdownToTiptapJson('[@ id="c" label="[@ id="q" label="Q"]"] tail')
    const json = JSON.stringify(doc)
    expect(json).not.toContain('id=')
    expect(json).not.toContain('"q"')
    expect(firstParagraphOf(doc)[0]).toEqual({ type: 'mention', attrs: { id: 'c' } })
  })

  test('placeholder-like characters in the note do not turn off mentions', () => {
    const doc = noteMarkdownToTiptapJson('x %\uE0000 00"0"\uE001% [@ id="b" label="B"]')
    expect(firstParagraphOf(doc)).toEqual([
      { type: 'text', text: 'x %\uE0000 00"0"\uE001% ' },
      { type: 'mention', attrs: expect.objectContaining({ id: 'b', label: 'B' }) },
    ])
  })

  test.each([
    ['hex', '&#xE000;', '&#xE001;'],
    ['upper hex with zeros', '&#X0E000;', '&#X0E001;'],
    ['decimal', '&#57344;', '&#57345;'],
    ['decimal with zeros', '&#0057344;', '&#0057345;'],
  ])("private-use characters spelled as references (%s) stay the note's own text", (_n, a, b) => {
    const typed = `%${a}0 ${b}%`
    const shown = ' %\uE0000 \uE001%'
    // The placeholder of an image's directive does not survive into its alt.
    const image = firstParagraph(`![[@ id="q" label="Quinn"]](u) ${typed}`)
    expect(image).toEqual([
      { type: 'image', attrs: expect.objectContaining({ src: 'u', alt: '@Quinn' }) },
      { type: 'text', text: shown },
    ])
    // The typed text does not become a second mention.
    const doc = noteMarkdownToTiptapJson(`[@ id="q" label="Quinn"] and ${typed}`)
    expect(mentionsIn(doc)).toHaveLength(1)
    expect(firstParagraphOf(doc)).toEqual([
      { type: 'mention', attrs: { id: 'q', label: 'Quinn' } },
      { type: 'text', text: ` and${shown}` },
    ])
  })

  test('a placeholder-shaped reference to no directive is kept as typed', () => {
    expect(firstParagraph('[@ id="q" label="Quinn"] keep %&#xE000;9 &#xE001;% this')).toEqual([
      { type: 'mention', attrs: { id: 'q', label: 'Quinn' } },
      { type: 'text', text: ' keep %\uE0009 \uE001% this' },
    ])
  })

  test('an escaped directive whose label runs into a real one still mentions it', () => {
    const doc = noteMarkdownToTiptapJson('\\[@ id="x" label="oops [@ id="q" label="Quinn"] tail')
    expect(firstParagraphOf(doc)).toEqual([
      { type: 'text', text: '[@ id="x" label="oops ' },
      { type: 'mention', attrs: { id: 'q', label: 'Quinn' } },
      { type: 'text', text: ' tail' },
    ])
    expect(JSON.stringify(doc)).not.toContain('id=\\"q\\"')
  })

  test('a directive inside code stays code, as written', () => {
    const directive = `[@ id="${ID}" label="Q"]`
    const inline = noteMarkdownToTiptapJson(`see \`${directive}\``)
    expect(JSON.stringify(inline)).not.toContain('"mention"')
    expect(firstParagraphOf(inline)).toContainEqual(expect.objectContaining({ text: directive }))
    const block = noteMarkdownToTiptapJson(`\`\`\`\n${directive}\n\`\`\``)
    expect(JSON.stringify(block)).not.toContain('"mention"')
    expect(JSON.stringify(block)).toContain(JSON.stringify(directive).slice(1, -1))
  })

  test('a mention keeps the marks around it', () => {
    expect(firstParagraph(`**[@ id="${ID}" label="Q"]**`)).toEqual([
      { type: 'mention', attrs: { id: ID, label: 'Q' }, marks: [{ type: 'bold' }] },
    ])
  })

  test('emphasis next to a directive opens and closes as markdown reads it', () => {
    expect(firstParagraph('_it_[@ id="a" label="A"] please')).toEqual([
      { type: 'text', text: 'it', marks: [{ type: 'italic' }] },
      { type: 'mention', attrs: { id: 'a', label: 'A' } },
      { type: 'text', text: ' please' },
    ])
    expect(firstParagraph('**[@ id="a" label="A"]**please')).toEqual([
      { type: 'text', text: '**' },
      { type: 'mention', attrs: { id: 'a', label: 'A' } },
      { type: 'text', text: '**please' },
    ])
    expect(firstParagraph('_[@ id="a" label="A"]_[@ id="b" label="B"]')).toEqual([
      { type: 'mention', attrs: { id: 'a', label: 'A' }, marks: [{ type: 'italic' }] },
      { type: 'mention', attrs: { id: 'b', label: 'B' } },
    ])
  })

  test('posts and comments keep the directive as text', () => {
    const directive = `[@ id="${ID}" label="Quinn"]`
    for (const doc of [
      markdownToTiptapJson(`Hi ${directive}`),
      commentMarkdownToTiptapJson(`Hi ${directive}`),
    ]) {
      expect(JSON.stringify(doc)).not.toContain('"mention"')
      expect(firstParagraphOf(doc)).toEqual([{ type: 'text', text: `Hi ${directive}` }])
    }
  })
})

describe('noteMarkdownToTiptapJson over generated notes', () => {
  // A seeded generator (mulberry32), so a failure names an input that replays.
  function random(seed: number) {
    let a = seed >>> 0
    return () => {
      a = (a + 0x6d2b79f5) >>> 0
      let t = a
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  const LABELS = ['Quinn', 'Ann Bee', "it's", 'x"y', 'a]b', '*em*', 'p|q', '`c`', '', 'Ann "Bee"']
  const PIECES = [
    '[',
    ']',
    '(',
    ')',
    '](',
    '![',
    '<',
    '>',
    '**',
    '_',
    '`',
    '```\n',
    '|',
    '\n|---|---|\n',
    '\n',
    '\n\n',
    '> ',
    '- ',
    '# ',
    '[x]: ',
    'https://x.test/',
    'www.x.test/',
    '"',
    "'",
    ' id="w9"] ',
    '<!-- ',
    ' -->',
    '[@',
    '&amp;',
    '',
    ':',
    '[ref]',
    '\\',
  ]
  const liveId = (n: number) => `principal_live${n}x`
  const escapedId = 'principal_escapedx'

  function generate(next: () => number): string {
    const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)] as T
    let md = ''
    const parts = 4 + Math.floor(next() * 24)
    let words = 0
    for (let i = 0; i < parts; i++) {
      const roll = next()
      // A backslash right before a directive escapes it; only the escaped
      // fragment below may do that, so its id is told apart from live ones.
      const safe = md.endsWith('\\') ? `${md} ` : md
      if (roll < 0.3) {
        md = `${safe}[@ id="${liveId(Math.floor(next() * 4))}" label="${pick(LABELS)}"]`
      } else if (roll < 0.35) {
        md = `${safe}\\[@ id="${escapedId}" label="E"]`
      } else if (roll < 0.6) {
        md += `w${words++}`
      } else {
        md += pick(PIECES)
      }
      md += pick(['', '', ' ', '\n'])
    }
    return md
  }

  /** Every string in the doc outside mention attributes and code, joined. */
  function visibleStrings(node: unknown, inCode = false): string[] {
    if (typeof node === 'string') return inCode ? [] : [node]
    if (Array.isArray(node)) return node.flatMap((child) => visibleStrings(child, inCode))
    if (!node || typeof node !== 'object') return []
    const value = node as Record<string, unknown>
    if (value.type === 'mention') return []
    const code =
      inCode ||
      value.type === 'codeBlock' ||
      (Array.isArray(value.marks) &&
        value.marks.some((mark: { type?: unknown }) => mark?.type === 'code'))
    return Object.values(value).flatMap((child) => visibleStrings(child, code))
  }

  function mentions(node: unknown): Array<{ id: string }> {
    if (Array.isArray(node)) return node.flatMap(mentions)
    if (!node || typeof node !== 'object') return []
    const value = node as { type?: string; attrs?: { id: string }; content?: unknown }
    if (value.type === 'mention' && value.attrs) return [value.attrs]
    return mentions(value.content)
  }

  test('holds the note invariants over 1,500 generated notes', () => {
    const next = random(1727)
    for (let run = 0; run < 1500; run++) {
      const md = generate(next)
      const doc = noteMarkdownToTiptapJson(md)
      const json = JSON.stringify(doc)
      const context = `input: ${JSON.stringify(md)}`

      // No placeholder character the note did not hold, and nothing left of a
      // placeholder's body (the notes hold no `%` and no `00"`).
      for (const char of json.match(/[-]/g) ?? []) {
        expect(md.includes(char), context).toBe(true)
      }
      expect(visibleStrings(doc).join('\n'), context).not.toMatch(/%|00"/)
      // Only directives written in the note become mentions.
      for (const mention of mentions(doc)) {
        expect(md, context).toContain(`id="${mention.id}"`)
      }
      // A live id is never stored outside a mention node, apart from code.
      expect(visibleStrings(doc).join('\n'), context).not.toMatch(/principal_live/)
      // No text main's plain parse keeps is lost, and none is invented.
      const plain = JSON.stringify(markdownToTiptapJson(md))
      for (const word of plain.match(/w\d+/g) ?? []) expect(json, context).toContain(word)
      for (const word of json.match(/w\d+/g) ?? []) expect(md, context).toContain(word)
    }
  })

  test('an odd line never turns off a mention on a later line', () => {
    const next = random(99)
    for (let run = 0; run < 1500; run++) {
      const odd = generate(next)
      const context = `input: ${JSON.stringify(odd)}`
      // Only where plain markdown reads the last line as ordinary text.
      const plain = markdownToTiptapJson(`${odd}\n\nZZTAIL`)
      if (!visibleStrings(plain).some((text) => text.includes('ZZTAIL'))) continue
      const doc = noteMarkdownToTiptapJson(`${odd}\n\nZZTAIL [@ id="principal_tail" label="T"]`)
      expect(mentions(doc), context).toContainEqual({ id: 'principal_tail', label: 'T' })
    }
  })
})

describe('mentionNodesToText', () => {
  const ID = 'principal_01m98exay6e8h9qgfsgckp2crm'

  test('replaces a mention at any depth with its @Label text, keeping the rest', () => {
    const doc = {
      type: 'doc',
      content: [
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [
                    { type: 'text', text: 'Ask ' },
                    { type: 'mention', attrs: { id: ID, label: 'Quinn Johnson' } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }
    const out = mentionNodesToText(doc)
    expect(JSON.stringify(out)).not.toContain(ID)
    expect(out.content?.[0].content?.[0].content?.[0].content).toEqual([
      { type: 'text', text: 'Ask ' },
      { type: 'text', text: '@Quinn Johnson' },
    ])
    // The input doc is left as it was.
    expect(JSON.stringify(doc)).toContain(ID)
  })

  test('a mention with no label reads as @someone', () => {
    const out = mentionNodesToText({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: ID } }] }],
    })
    expect(out.content?.[0].content).toEqual([{ type: 'text', text: '@someone' }])
  })
})

describe('markdownToEmailText', () => {
  test('reads emphasis, code and headings as their words', () => {
    expect(markdownToEmailText('## Title\n\nA **bold**, _soft_ and `coded` ~~old~~ word.')).toBe(
      'Title\n\nA bold, soft and coded old word.'
    )
  })

  test('separates paragraphs and list items with a blank line and keeps list markers', () => {
    expect(markdownToEmailText('Intro\n\n- one\n- two\n\n3. three\n4. four\n\n- [ ] todo')).toBe(
      ['Intro', '- one', '- two', '3. three', '4. four', '- todo'].join('\n\n')
    )
  })

  test('keeps the address of a link whose text is not the address', () => {
    expect(markdownToEmailText('See [the guide](https://example.com/guide).')).toBe(
      'See the guide (https://example.com/guide).'
    )
    expect(markdownToEmailText('See https://example.com/guide now')).toBe(
      'See https://example.com/guide now'
    )
  })

  test('leaves plain words with markdown-looking characters alone', () => {
    const plain = 'price is 3 * 4 * 5 for snake_case_name, 1 < 2'
    expect(markdownToEmailText(plain)).toBe(plain)
  })

  test('keeps words written inside angle brackets, escaped or not', () => {
    expect(markdownToEmailText('Replace <your-api-key> with **the** key')).toBe(
      'Replace <your-api-key> with the key'
    )
    expect(markdownToEmailText('Replace &lt;your-api-key&gt; with the key, 1 &lt; 2')).toBe(
      'Replace <your-api-key> with the key, 1 < 2'
    )
    expect(markdownToEmailText('Wrap it in `<div>` then <script>alert(1)</script>')).toBe(
      'Wrap it in <div> then <script>alert(1)</script>'
    )
    expect(markdownToEmailText('Mail <https://example.com/a> today')).toBe(
      'Mail https://example.com/a today'
    )
  })

  test.each([
    ['a bare email address', 'Email me at jane@example.com.'],
    ['bare web addresses', 'See https://example.com and www.example.com ok'],
    ['an address with a trailing slash', 'See https://example.com/ now'],
    ['an address with a letter outside ASCII', 'https://example.com/ü?q=a'],
    ['an email address in angle brackets', 'Write to <a@b.c> today'],
    ['a mention whose label is an email address', 'Thanks @a@b.com for this'],
  ])('reads %s as it was written', (_name, written) => {
    expect(markdownToEmailText(written)).toBe(written)
  })

  // A stored doc went through the sanitizer, which rewrites an address (a
  // trailing slash, an added scheme, percent-encoding, a lower-cased host).
  test.each([
    ['a bare email address', 'Email me at jane@example.com.'],
    ['bare web addresses', 'See https://example.com and www.example.com ok'],
    ['an address with a letter outside ASCII', 'https://example.com/ü?q=a'],
    ['an address with capitals in its host', 'See https://Example.com/Path and Example.com'],
    ['a link written with its own address', '[support@example.com](mailto:support@example.com)'],
  ])('reads %s in a stored doc without repeating the address', (_name, written) => {
    const words = tiptapJsonToEmailText(commentMarkdownToTiptapJson(written))
    expect(words).not.toContain('(')
    expect(words).not.toContain('mailto:')
  })

  test('adds the address once after a formatted link in a stored doc', () => {
    expect(
      tiptapJsonToEmailText(
        commentMarkdownToTiptapJson('Open [the **reset** page](https://example.com/reset) now')
      )
    ).toBe('Open the reset page (https://example.com/reset) now')
  })

  test('adds the address once after a link that breaks across lines', () => {
    const link = [{ type: 'link', attrs: { href: 'https://example.com/reset' } }]
    expect(
      tiptapJsonToEmailText({
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'the reset', marks: link },
              { type: 'hardBreak', marks: link },
              { type: 'text', text: 'page', marks: link },
            ],
          },
        ],
      })
    ).toBe('the reset\npage (https://example.com/reset)')
  })

  test('writes out only a web address for an image', () => {
    const image = (attrs: Record<string, string>) => ({ type: 'resizableImage', attrs })
    expect(
      tiptapJsonToEmailText({
        type: 'doc',
        content: [
          image({ src: 'data:image/png;base64,AAAA', alt: 'the error' }),
          image({ src: '/api/storage/a.png', alt: '' }),
          image({ src: 'https://x.test/a.png', alt: '' }),
        ],
      })
    ).toBe('[image: the error]\n\n[image]\n\n[image: https://x.test/a.png]')
  })

  test('adds no address to a link whose text already is the address', () => {
    expect(markdownToEmailText('[support@example.com](mailto:support@example.com)')).toBe(
      'support@example.com'
    )
    expect(markdownToEmailText('[example.com/a](https://example.com/a/)')).toBe('example.com/a')
  })

  test('adds the address once after a link that holds formatted words', () => {
    expect(markdownToEmailText('Open [the **reset** page](https://example.com/reset) now')).toBe(
      'Open the reset page (https://example.com/reset) now'
    )
  })

  test('keeps the address of an image, with its description when it has one', () => {
    expect(
      markdownToEmailText('![the error](https://x.test/a.png) and ![](https://x.test/b.png)')
    ).toBe('[image: the error https://x.test/a.png] and [image: https://x.test/b.png]')
  })

  test('keeps a reference definition line and the words that point at it', () => {
    expect(markdownToEmailText('See [the guide][g] here\n\n[g]: https://example.com/guide')).toBe(
      'See [the guide][g] here\n\n[g]: https://example.com/guide'
    )
    expect(markdownToEmailText('Intro\n\n[1]: https://example.com/unused')).toBe(
      'Intro\n\n[1]: https://example.com/unused'
    )
  })

  test('keeps every level of a deeply nested list', () => {
    const levels = Array.from({ length: 14 }, (_, i) => `level ${i + 1}`)
    const text = markdownToEmailText(levels.map((l, i) => `${'  '.repeat(i)}- ${l}`).join('\n'))
    for (const level of levels) expect(text).toContain(level)
  })

  test('returns empty for blank input and the input itself when nothing reads as text', () => {
    expect(markdownToEmailText('  \n ')).toBe('')
    expect(markdownToEmailText('**')).toBe('**')
  })
})
