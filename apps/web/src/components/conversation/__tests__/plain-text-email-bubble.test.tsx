// @vitest-environment jsdom
/**
 * An inbound email with only a text/plain part is stored as `content` with no
 * rich document. Its bubble shows the characters the sender typed: nothing in
 * it is read as markup, line breaks are kept, and bare web addresses are
 * links. Messages from every other route keep their Markdown rendering.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render as renderRTL } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { AgentMessageBubble } from '../message-bubble'
import { VisitorMessageBubble } from '../visitor-message-bubble'
import type { AgentConversationMessageDTO } from '@/lib/shared/conversation/types'
import type { TiptapContent } from '@/lib/shared/db-types'
import en from '@/locales/en.json'

function render(ui: React.ReactNode) {
  return renderRTL(ui, {
    wrapper: ({ children }) => (
      <IntlProvider locale="en" messages={en}>
        {children}
      </IntlProvider>
    ),
  })
}

afterEach(cleanup)

function message(
  content: string,
  viaEmail: boolean,
  contentJson: TiptapContent | null = null
): AgentConversationMessageDTO {
  return {
    id: 'conversation_msg_1' as never,
    conversationId: 'conversation_1' as never,
    ticketId: null,
    senderType: 'visitor',
    content,
    contentJson,
    createdAt: '2026-10-02T10:59:00.000Z',
    author: { principalId: 'principal_1' as never, displayName: 'Noor', avatarUrl: null },
    attachments: [],
    citations: [],
    isAssistant: false,
    isInternal: false,
    viaEmail,
    systemEvent: null,
    reactions: [],
    flaggedAt: null,
    postSuggestion: null,
    translatedFrom: null,
  }
}

const EMAIL_TEXT = [
  'It was saved as UTF-16 by Excel. Re-saving as UTF-8 fixed it.',
  'This line follows a single line break.',
  '',
  'A URL https://files.customer.test/a?b=1&c=2 and *stars* and _underscores_ and # hash.',
  '',
  '',
  '# not a heading',
  '> not a quote',
  '- not a list item',
  '1. not a numbered item',
  '| a | b |',
  '|---|---|',
  '[label](https://link.test/x) ![alt](https://img.test/y.png) [ref]',
  'back\\slash \\*escaped\\* `ticks` ~~tildes~~ **double** __double__',
  '    four spaces of indent',
  '<b>not html</b> &amp; x < y',
  '---',
  'end',
].join('\n')

for (const surface of ['admin', 'visitor'] as const) {
  function bubble(content: string, viaEmail: boolean, contentJson: TiptapContent | null = null) {
    const { container } = render(
      surface === 'admin' ? (
        <AgentMessageBubble message={message(content, viaEmail, contentJson)} />
      ) : (
        <VisitorMessageBubble
          side="self"
          content={content}
          contentJson={contentJson}
          viaEmail={viaEmail}
          messageId="conversation_msg_1"
        />
      )
    )
    return container.querySelector('[data-message-id="conversation_msg_1"]') as HTMLElement
  }

  describe(`a text-only email in the ${surface} bubble`, () => {
    it('shows exactly the characters that were sent', () => {
      const body = bubble(EMAIL_TEXT, true).querySelector('[data-plain-text-message]')
      expect(body?.textContent).toBe(EMAIL_TEXT)
    })

    it('reads nothing as markup', () => {
      const root = bubble(EMAIL_TEXT, true)
      expect(
        root.querySelectorAll(
          'em, strong, h1, h2, h3, blockquote, ul, ol, li, table, pre, code, del, hr, img, b'
        )
      ).toHaveLength(0)
    })

    it('keeps line breaks, blank lines and indentation', () => {
      const body = bubble(EMAIL_TEXT, true).querySelector('[data-plain-text-message]')
      expect(body?.className).toContain('whitespace-pre-wrap')
    })

    it('links bare web addresses and nothing else', () => {
      const links = [...bubble(EMAIL_TEXT, true).querySelectorAll('a')]
      expect(links.map((a) => a.getAttribute('href'))).toEqual([
        'https://files.customer.test/a?b=1&c=2',
        'https://link.test/x',
        'https://img.test/y.png',
      ])
      expect(links.map((a) => a.textContent)).toEqual([
        'https://files.customer.test/a?b=1&c=2',
        'https://link.test/x',
        'https://img.test/y.png',
      ])
      for (const a of links) {
        expect(a.getAttribute('target')).toBe('_blank')
        expect(a.getAttribute('rel')).toBe('noopener noreferrer')
      }
    })

    it('links only http and https addresses', () => {
      const lines = [
        'javascript:alert(1)',
        'data:text/html,<script>alert(1)</script>',
        'https:javascript:alert(1)',
        'file:///etc/passwd',
        'ftp://files.test/a',
        'mailto:a@b.test',
        'www.a.test',
        'a@b.test',
        'JAVASCRIPT:https://x.test/',
        'https://q.test/x"onmouseover="alert(1)',
        "https://s.test/x'onmouseover='alert(1)",
        'https://lt.test/x<script>',
        '*https://em.test/x* _https://em.test/y_',
      ]
      const text = lines.join('\n')
      const root = bubble(text, true)
      const links = [...root.querySelectorAll('a')]
      expect(links.map((a) => a.getAttribute('href'))).toEqual([
        'https://x.test/',
        'https://q.test/x',
        'https://s.test/x',
        'https://lt.test/x',
        'https://em.test/x',
        'https://em.test/y',
      ])
      for (const a of links) {
        expect(a.attributes).toHaveLength(4) // href, target, rel, class
        expect(a.querySelectorAll('*')).toHaveLength(0)
      }
      expect(root.querySelectorAll('script')).toHaveLength(0)
      expect(root.querySelector('[data-plain-text-message]')?.textContent).toBe(text)
    })

    it('leaves sentence punctuation after an address out of the link', () => {
      const text = 'See https://a.test/x. Or (https://b.test/y), or https://c.test/p_(q)!'
      const root = bubble(text, true)
      expect([...root.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
        'https://a.test/x',
        'https://b.test/y',
        'https://c.test/p_(q)',
      ])
      expect(root.querySelector('[data-plain-text-message]')?.textContent).toBe(text)
    })

    it('trims a long run of closing brackets after an address in one pass', () => {
      const text = `https://a.test/p_(q)${')'.repeat(200_000)} end`
      const started = performance.now()
      const root = bubble(text, true)
      // Rescanning the address for every bracket would take far longer than this.
      expect(performance.now() - started).toBeLessThan(5_000)
      expect(root.querySelector('a')?.getAttribute('href')).toBe('https://a.test/p_(q)')
      expect(root.querySelector('[data-plain-text-message]')?.textContent).toBe(text)
    })

    it('renders a large body as one block, not one element per line', () => {
      const line =
        '2026-12-11T16:00:00Z req_b6589fc6ab0d ERROR *checkout* failed order=ord_c82cf120'
      const text = Array.from({ length: 1200 }, (_, i) => `${line} ${i}`).join('\n')
      expect(text.length).toBeGreaterThan(90_000)
      const body = bubble(text, true).querySelector('[data-plain-text-message]')
      expect(body?.textContent).toBe(text)
      expect(body?.querySelectorAll('*')).toHaveLength(0)
    })

    it('keeps the rich document for an email that has an HTML part', () => {
      const doc: TiptapContent = {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'From the HTML part' }] }],
      }
      const root = bubble('From the *text* part', true, doc)
      expect(root.textContent).toContain('From the HTML part')
      expect(root.querySelector('[data-plain-text-message]')).toBeNull()
    })

    it('still renders Markdown for a message that did not arrive by email', () => {
      const root = bubble('some *stars* here', false)
      expect(root.querySelector('em')?.textContent).toBe('stars')
      expect(root.querySelector('[data-plain-text-message]')).toBeNull()
    })
  })
}

describe('a translated email with an HTML part in the admin bubble', () => {
  const doc: TiptapContent = {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Bonjour du HTML' }] }],
  }
  const translation = {
    label: 'Translated from French',
    translatedContent: 'Hello *world*\n# next line',
    originalContent: null,
    onToggleOriginal: () => {},
  }

  it('shows the translation as plain text', () => {
    const { container } = render(
      <AgentMessageBubble
        message={message('Bonjour *monde*', true, doc)}
        translation={{ ...translation, showingOriginal: false }}
      />
    )
    const body = container.querySelector('[data-plain-text-message]')
    expect(body?.textContent).toBe('Hello *world*\n# next line')
    expect(container.querySelectorAll('em, h1')).toHaveLength(0)
  })

  it('still reads the translation of a message from another route as Markdown', () => {
    const { container } = render(
      <AgentMessageBubble
        message={message('Bonjour *monde*', false, doc)}
        translation={{ ...translation, showingOriginal: false }}
      />
    )
    expect(container.querySelector('em')?.textContent).toBe('world')
    expect(container.querySelector('[data-plain-text-message]')).toBeNull()
  })
})

describe('a translated text-only email in the admin bubble', () => {
  it('shows the translation as plain text too', () => {
    const { container } = render(
      <AgentMessageBubble
        message={message('Bonjour *monde*', true)}
        translation={{
          label: 'Translated from French',
          translatedContent: 'Hello *world*\n# next line',
          originalContent: null,
          showingOriginal: false,
          onToggleOriginal: () => {},
        }}
      />
    )
    const body = container.querySelector('[data-plain-text-message]')
    expect(body?.textContent).toBe('Hello *world*\n# next line')
    expect(container.querySelectorAll('em, h1')).toHaveLength(0)
  })
})
