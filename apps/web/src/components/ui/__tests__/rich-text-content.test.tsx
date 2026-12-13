// @vitest-environment jsdom
/**
 * Tests for mention rendering in generateContentHTML and RichTextContent.
 *
 *  - generateContentHTML emits a styled <span class="mention"> with
 *    data-principal-id and data-display-name attrs.
 *  - Attribute values are HTML-escaped so they survive a malicious label
 *    without breaking out of the attribute.
 *  - RichTextContent runs the output through DOMPurify on the client. The
 *    allow-list must include both data attributes so the hover-card overlay
 *    can resolve the chip by principalId.
 */

import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import type { JSONContent } from '@tiptap/core'
import { EMAIL_PRE_LANGUAGE, generateContentHTML } from '@/lib/shared/content-html'
import { generateEmailContentHTML } from '@/lib/shared/email-content-html'
import { RichTextContent } from '../rich-text-content'

describe('generateContentHTML — mention nodes', () => {
  it('emits styled span with data attributes for mention nodes', () => {
    const html = generateContentHTML({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Hi ' },
            { type: 'mention', attrs: { id: 'principal_jane', label: 'Jane Doe' } },
          ],
        },
      ],
    })
    expect(html).toContain('class="mention"')
    expect(html).toContain('data-principal-id="principal_jane"')
    expect(html).toContain('data-display-name="Jane Doe"')
    expect(html).toContain('@Jane Doe')
  })

  it('escapes attribute values to prevent injection', () => {
    const html = generateContentHTML({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'mention',
              attrs: { id: 'principal_x', label: 'Evil"><script>x</script>' },
            },
          ],
        },
      ],
    })
    expect(html).not.toContain('<script>')
    expect(html).toContain('&quot;')
    expect(html).toContain('&lt;script&gt;')
  })

  it('skips mention nodes that have no id', () => {
    const html = generateContentHTML({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'mention', attrs: { label: 'NoId' } }],
        },
      ],
    })
    expect(html).not.toContain('class="mention"')
  })
})

describe('RichTextContent — mention chip survives DOMPurify', () => {
  it('retains data-principal-id and data-display-name after sanitization', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'mention', attrs: { id: 'principal_x', label: 'X' } }],
        },
      ],
    }
    const { container } = render(<RichTextContent content={doc} />)
    const chip = container.querySelector('.mention') as HTMLElement | null
    expect(chip).not.toBeNull()
    expect(chip!.getAttribute('data-principal-id')).toBe('principal_x')
    expect(chip!.getAttribute('data-display-name')).toBe('X')
    expect(chip!.textContent).toBe('@X')
  })
})

describe('RichTextContent — embed placeholder survives DOMPurify', () => {
  it('retains data-quackback-embed/kind/id after sanitization', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'quackbackEmbed',
          attrs: { kind: 'post', id: 'post_01ktjwt5tyf6br9mw521h13n6n' },
        },
      ],
    }
    const { container } = render(<RichTextContent content={doc} />)
    const placeholder = container.querySelector('[data-quackback-embed]') as HTMLElement | null
    expect(placeholder).not.toBeNull()
    expect(placeholder!.getAttribute('data-kind')).toBe('post')
    expect(placeholder!.getAttribute('data-id')).toBe('post_01ktjwt5tyf6br9mw521h13n6n')
  })

  it('keeps a ticket embed (the card a teammate shares into a thread)', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'quackbackEmbed',
          attrs: { kind: 'ticket', id: 'ticket_01ktjwt5tyf6br9mw521h13n6n' },
        },
      ],
    }
    const { container } = render(<RichTextContent content={doc} />)
    const placeholder = container.querySelector('[data-quackback-embed]') as HTMLElement | null
    expect(placeholder).not.toBeNull()
    expect(placeholder!.getAttribute('data-kind')).toBe('ticket')
    expect(placeholder!.getAttribute('data-id')).toBe('ticket_01ktjwt5tyf6br9mw521h13n6n')
  })
})

describe('RichTextContent: the preformatted text of an email', () => {
  it('keeps the links and the wrapping once the page has cleaned the HTML', () => {
    const written =
      '-- \nJo  Park\nhttps://e.com/jo jo@e.com\njavascript:alert(1) <img src=x onerror=alert(1)>'
    const content = {
      type: 'doc',
      content: [
        {
          type: 'codeBlock',
          attrs: { language: EMAIL_PRE_LANGUAGE },
          content: [{ type: 'text', text: written }],
        },
      ],
    }
    // Content that is not a message: the same text, with nothing linked.
    const plain = render(<RichTextContent content={content} />)
    expect(plain.container.querySelector('pre')?.textContent).toBe(written)
    expect(plain.container.querySelector('a')).toBeNull()
    expect(plain.container.querySelector('img')).toBeNull()

    const { container } = render(
      <RichTextContent content={content} toHtml={generateEmailContentHTML} />
    )
    const pre = container.querySelector('pre')
    expect(pre?.textContent).toBe(written)
    expect(pre?.getAttribute('style')).toContain('white-space')
    expect(pre?.className).toContain('whitespace-pre-wrap')
    expect(container.querySelector('img')).toBeNull()
    const links = [...container.querySelectorAll('a')]
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      'https://e.com/jo',
      'mailto:jo@e.com',
    ])
    for (const link of links) {
      expect(link.getAttribute('target')).toBe('_blank')
      expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    }
  })
})
