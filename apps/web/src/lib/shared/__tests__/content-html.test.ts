/**
 * The pure TipTap-JSON → HTML serializer extracted from the rich-text editor so
 * it can run server-side (e.g. outbound conversation email) with no React,
 * tiptap-react, or browser globals. These pin the block/mark rendering the email
 * body relies on, and the text-node escaping that stops stored content from
 * injecting raw HTML into a recipient's inbox.
 */
import { describe, it, expect } from 'vitest'
import type { JSONContent } from '@tiptap/core'
import { EMAIL_TEXT_LANGUAGE, generateContentHTML } from '../content-html'

describe('generateContentHTML', () => {
  it('preserves an ordered list start while refusing invalid attribute values', () => {
    expect(generateContentHTML({ type: 'orderedList', attrs: { start: 7 } })).toBe(
      '<ol start="7"></ol>'
    )
    for (const start of ['7" onclick="alert(1)', Infinity, 1000000000, 1.5]) {
      expect(generateContentHTML({ type: 'orderedList', attrs: { start } })).toBe('<ol></ol>')
    }
  })
  it('preserves zero and negative list starts', () => {
    for (const start of [0, -3, 999999999]) {
      expect(generateContentHTML({ type: 'orderedList', attrs: { start } })).toBe(
        `<ol start="${start}"></ol>`
      )
    }
  })

  it('renders an uploaded video with native controls', () => {
    const html = generateContentHTML({
      type: 'doc',
      content: [
        {
          type: 'video',
          attrs: {
            src: '/api/storage/portal-media/recording.mp4',
            mimeType: 'video/mp4',
            title: 'Bug recording',
          },
        },
      ],
    })
    expect(html).toContain('<video')
    expect(html).toContain('controls')
    expect(html).toContain('preload="metadata"')
    expect(html).toContain('/api/storage/portal-media/recording.mp4')
  })

  it('renders QuickTime and M4V recordings with browser playback MIME types', () => {
    const quickTime = generateContentHTML({
      type: 'video',
      attrs: {
        src: '/api/storage/portal-media/recording.mov',
        mimeType: 'video/quicktime',
      },
    })
    const m4v = generateContentHTML({
      type: 'video',
      attrs: {
        src: '/api/storage/portal-media/recording.m4v',
        mimeType: 'video/x-m4v',
      },
    })
    expect(quickTime).toContain('type="video/quicktime"')
    expect(m4v).toContain('type="video/mp4"')
  })

  it('refuses executable video sources', () => {
    expect(
      generateContentHTML({
        type: 'doc',
        content: [{ type: 'video', attrs: { src: 'javascript:alert(1)' } }],
      })
    ).toBe('')
  })
  it('renders paragraphs with bold and italic marks', () => {
    const html = generateContentHTML({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Hello ' },
            { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
            { type: 'text', text: ' and ' },
            { type: 'text', text: 'italic', marks: [{ type: 'italic' }] },
          ],
        },
      ],
    })
    expect(html).toBe('<p>Hello <strong>bold</strong> and <em>italic</em></p>')
  })

  it('renders bullet lists, unwrapping single-paragraph list items', () => {
    const html = generateContentHTML({
      type: 'doc',
      content: [
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }],
            },
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'two' }] }],
            },
          ],
        },
      ],
    })
    expect(html).toBe('<ul><li>one</li><li>two</li></ul>')
  })

  it('renders ordered lists', () => {
    const html = generateContentHTML({
      type: 'doc',
      content: [
        {
          type: 'orderedList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'first' }] }],
            },
          ],
        },
      ],
    })
    expect(html).toBe('<ol><li>first</li></ol>')
  })

  it('renders a code block, escaping its contents and carrying the language class', () => {
    const html = generateContentHTML({
      type: 'doc',
      content: [
        {
          type: 'codeBlock',
          attrs: { language: 'ts' },
          content: [{ type: 'text', text: 'const x = 1 < 2' }],
        },
      ],
    })
    expect(html).toContain('<pre')
    expect(html).toContain('class="language-ts"')
    expect(html).toContain('const x = 1 &lt; 2')
  })

  it('renders the text of a long email as text that wraps, and code as code', () => {
    const block = (language: string) =>
      generateContentHTML({
        type: 'doc',
        content: [
          {
            type: 'codeBlock',
            attrs: { language },
            content: [{ type: 'text', text: 'a <b>\n\nc' }],
          },
        ],
      })
    expect(block(EMAIL_TEXT_LANGUAGE)).toBe(
      '<pre class="not-prose rounded-lg bg-muted p-4 overflow-x-auto whitespace-pre-wrap font-sans">' +
        '<code class="language-email-text font-sans">a &lt;b&gt;\n\nc</code></pre>'
    )
    expect(block('plaintext')).toBe(
      '<pre class="not-prose rounded-lg bg-muted p-4 overflow-x-auto"><code class="language-plaintext">a &lt;b&gt;\n\nc</code></pre>'
    )
  })

  it('renders an image node with a sanitized src', () => {
    const html = generateContentHTML({
      type: 'doc',
      content: [
        {
          type: 'image',
          attrs: { src: 'https://cdn.example.com/a.png', alt: 'shot' },
        },
      ],
    })
    expect(html).toContain('<img')
    expect(html).toContain('src="https://cdn.example.com/a.png"')
    expect(html).toContain('alt="shot"')
  })

  it('does not force a 1:1 aspect-ratio when width and height are absent', () => {
    const html = generateContentHTML({
      type: 'doc',
      content: [{ type: 'resizableImage', attrs: { src: 'https://cdn.example.com/a.png' } }],
    })
    expect(html).toContain('<img')
    expect(html).not.toContain('aspect-ratio')
  })

  it('keeps the natural aspect ratio when stored width/height disagree with the image', () => {
    // Pre-#539 pastes stored the extension default 500×500 for any screenshot.
    const html = generateContentHTML({
      type: 'doc',
      content: [
        {
          type: 'resizableImage',
          attrs: { src: 'https://cdn.example.com/wide.png', width: 500, height: 500 },
        },
      ],
    })
    expect(html).toContain('aspect-ratio: auto 500 / 500')
    expect(html).not.toMatch(/aspect-ratio:\s*500/)
  })

  it('drops an image with an unsafe (javascript:) src', () => {
    const html = generateContentHTML({
      type: 'doc',
      content: [{ type: 'image', attrs: { src: 'javascript:alert(1)' } }],
    })
    expect(html).not.toContain('<img')
  })

  it('renders a mention chip with escaped data attributes', () => {
    const html = generateContentHTML({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'mention', attrs: { id: 'principal_jane', label: 'Jane' } }],
        },
      ],
    })
    expect(html).toContain('class="mention"')
    expect(html).toContain('data-principal-id="principal_jane"')
    expect(html).toContain('@Jane')
  })

  it('escapes <script> in text nodes so stored content cannot inject HTML', () => {
    const html = generateContentHTML({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: '<script>alert(1)</script> & <b>x</b>' }],
        },
      ],
    })
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &lt;b&gt;x&lt;/b&gt;')
  })

  it('renders a combined document (paragraph + bold + list + code + image) as expected HTML', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Intro ' },
            { type: 'text', text: 'strong', marks: [{ type: 'bold' }] },
          ],
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'item' }] }],
            },
          ],
        },
        {
          type: 'codeBlock',
          attrs: { language: 'js' },
          content: [{ type: 'text', text: 'x()' }],
        },
        { type: 'image', attrs: { src: 'https://cdn.example.com/z.png', alt: '' } },
      ],
    }
    const html = generateContentHTML(doc)
    expect(html).toBe(
      '<p>Intro <strong>strong</strong></p>' +
        '<ul><li>item</li></ul>' +
        '<pre class="not-prose rounded-lg bg-muted p-4 overflow-x-auto"><code class="language-js">x()</code></pre>' +
        '<img src="https://cdn.example.com/z.png" alt="" loading="lazy" decoding="async" class="max-w-full h-auto rounded-lg"  />'
    )
  })

  it('emits the Unicode char when an emoji node carries attrs.emoji', () => {
    const html = generateContentHTML({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'emoji', attrs: { name: 'crossed_fingers', emoji: '🤞' } }],
        },
      ],
    })
    expect(html).toContain('🤞')
    expect(html).toContain('data-type="emoji"')
    expect(html).not.toContain(':crossed_fingers:')
  })

  it('keeps the anchor id when the root node is itself a heading', () => {
    const html = generateContentHTML({
      type: 'heading',
      attrs: { level: 2 },
      content: [{ type: 'text', text: 'Getting started' }],
    })
    expect(html).toBe('<h2 id="getting-started">Getting started</h2>')
  })
})
