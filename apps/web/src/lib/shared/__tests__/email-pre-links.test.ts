import { describe, expect, it } from 'vitest'
import { EMAIL_PRE_LANGUAGE, generateContentHTML } from '../content-html'
import { generateEmailContentHTML } from '../email-content-html'
import { MAX_PRE_LINKS, MAX_PRE_LINK_CHARS, preTextHtml } from '../email-pre-links'

const a = (href: string, text: string): string =>
  `<a href="${href}" class="text-primary underline" target="_blank" rel="noopener noreferrer">${text}</a>`

/** `html` with its tags taken out, again until none is left. */
function withoutTags(html: string): string {
  let text = html
  let before: string
  do {
    before = text
    text = text.replace(/<[^>]*>/g, '')
  } while (text !== before)
  return text
}

/** The text a reader sees: the HTML without its tags, character references read back. */
const shown = (html: string): string =>
  withoutTags(html).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

describe('preTextHtml', () => {
  it('links web addresses and leaves every character where it was', () => {
    const text = 'see  https://e.com/a?b=1&c=2#d\n\thttp://e.com,\nHTTPS://E.COM/Docs.'
    const html = preTextHtml(text)
    expect(html).toBe(
      `see  ${a('https://e.com/a?b=1&amp;c=2#d', 'https://e.com/a?b=1&amp;c=2#d')}\n\t` +
        `${a('http://e.com/', 'http://e.com')},\n${a('https://e.com/Docs', 'HTTPS://E.COM/Docs')}.`
    )
    expect(shown(html)).toBe(text)
  })

  it('links email addresses, with or without mailto', () => {
    expect(preTextHtml('Jo <jo.park+x@mail.e.com>, mailto:sam@e.org.')).toBe(
      `Jo &lt;${a('mailto:jo.park+x@mail.e.com', 'jo.park+x@mail.e.com')}&gt;, ` +
        `${a('mailto:sam@e.org', 'mailto:sam@e.org')}.`
    )
  })

  it('keeps the punctuation and brackets around an address out of the link', () => {
    expect(preTextHtml('(https://e.com/a_(b)) "https://e.com/c" <https://e.com/d>;')).toBe(
      `(${a('https://e.com/a_(b)', 'https://e.com/a_(b)')}) ` +
        `"${a('https://e.com/c', 'https://e.com/c')}" ` +
        `&lt;${a('https://e.com/d', 'https://e.com/d')}&gt;;`
    )
    expect(preTextHtml('url=https://e.com/x')).toBe(
      `url=${a('https://e.com/x', 'https://e.com/x')}`
    )
  })

  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt://e.com/%0aalert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:x',
    'file:///etc/passwd',
    'ftp://e.com/a',
    '//e.com/a',
    'http://',
    'https://?',
    'http:/e.com',
    'http://[::1',
    'a@b',
    '@e.com',
    'a@.com',
    'a@e.c0',
    'a@@e.com@',
    'www.e.com',
  ])('does not link %s', (text) => {
    const html = preTextHtml(`x ${text} y`)
    expect(html).not.toContain('<a')
    expect(html).not.toContain('<script')
    expect(shown(html)).toBe(`x ${text} y`)
  })

  it('writes no markup of the sender', () => {
    const text =
      'https://e.com/"onmouseover="alert(1) https://e.com/<img/src=x/onerror=alert(1)> ' +
      "https://e.com/'x'&y <b>a@e.com</b> javascript:https://e.com/z"
    const html = preTextHtml(text)
    expect(shown(html)).toBe(text)
    // Every tag written is a link of the one fixed shape, or its end.
    for (const tag of html.match(/<[^>]*>/g) ?? []) {
      expect(tag).toMatch(
        /^(<\/a>|<a href="(https?:\/\/|mailto:)[^"<>]*" class="text-primary underline" target="_blank" rel="noopener noreferrer">)$/
      )
    }
    expect(html).toContain(a('https://e.com/z', 'https://e.com/z'))
    expect(html).not.toMatch(/href="javascript/i)
  })

  it('links no more than a set number of addresses, and none longer than a set length', () => {
    const many = preTextHtml('https://e.com/a\n'.repeat(MAX_PRE_LINKS + 50))
    expect(many.match(/<a /g)).toHaveLength(MAX_PRE_LINKS)
    expect(shown(many)).toBe('https://e.com/a\n'.repeat(MAX_PRE_LINKS + 50))
    const long = `https://e.com/${'a'.repeat(MAX_PRE_LINK_CHARS)}`
    expect(preTextHtml(long)).toBe(long)
  })

  it.each([
    ['addresses', 'https://e.com/a b@e.com '],
    ['the start of an address, over and over', 'http://'],
    ['schemes with no gap', 'http://http://https://'],
    ['at signs', 'a@'],
    ['at signs with no gap', '@@.@'],
    ['one unbroken address', 'https://e.com/aaaaaaaaaaaa'],
    ['brackets', 'https://e.com/(((( ))))'],
    ['dots after a name', 'a@e.com......'],
  ])('reads a million characters of %s in time that follows their length', (_name, unit) => {
    const timed = (size: number): number => {
      const text = unit.repeat(Math.ceil(size / unit.length))
      let best = Number.POSITIVE_INFINITY
      for (let i = 0; i < 3; i++) {
        const started = performance.now()
        const html = preTextHtml(text)
        best = Math.min(best, performance.now() - started)
        expect(shown(html)).toBe(text)
      }
      return best
    }
    const small = timed(250_000)
    const large = timed(1_000_000)
    expect(large).toBeLessThan(Math.max(small, 20) * 9)
    expect(large).toBeLessThan(2_000)
  })
})

describe('generateEmailContentHTML for the preformatted text of an email', () => {
  const block = (language: string, text: string): string =>
    generateEmailContentHTML({
      type: 'doc',
      content: [{ type: 'codeBlock', attrs: { language }, content: [{ type: 'text', text }] }],
    })

  it('shows it as body text in a fixed-width font that wraps, with its addresses linked', () => {
    const html = block(EMAIL_PRE_LANGUAGE, '-- \nJo  Park\nhttps://e.com/jo')
    expect(html).toBe(
      '<pre class="not-prose my-[1.25em] whitespace-pre-wrap font-mono text-[0.875em] first:mt-0 last:mb-0" style="white-space:pre-wrap">' +
        `-- \nJo  Park\n${a('https://e.com/jo', 'https://e.com/jo')}</pre>`
    )
    expect(html).not.toContain('bg-muted')
  })

  it('links no more than the set number of addresses in a document of many blocks', () => {
    const blocks = Array.from({ length: 80 }, () => ({
      type: 'codeBlock',
      attrs: { language: EMAIL_PRE_LANGUAGE },
      content: [{ type: 'text', text: 'https://e.com/a\n'.repeat(100) }],
    }))
    const html = generateEmailContentHTML({ type: 'doc', content: blocks })
    expect(html.match(/<a /g)).toHaveLength(MAX_PRE_LINKS)
    expect(shown(html).match(/https:\/\/e\.com\/a\n/g)).toHaveLength(8_000)
    // A document rendered after it has a budget of its own.
    const one = generateEmailContentHTML({ type: 'doc', content: blocks.slice(0, 1) })
    expect(one.match(/<a /g)).toHaveLength(100)
  })

  it('leaves code as code, with nothing linked', () => {
    expect(block('', 'see https://e.com/a')).toBe(
      '<pre class="not-prose rounded-lg bg-muted p-4 overflow-x-auto"><code class="language-">see https://e.com/a</code></pre>'
    )
  })

  it('writes every other content as generateContentHTML does', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'A & B' }] },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'see https://e.com/a',
              marks: [{ type: 'link', attrs: { href: 'https://e.com/a' } }],
            },
          ],
        },
        {
          type: 'codeBlock',
          attrs: { language: 'ts' },
          content: [{ type: 'text', text: 'a@e.com' }],
        },
      ],
    }
    expect(generateEmailContentHTML(doc)).toBe(generateContentHTML(doc))
  })
})

describe('generateContentHTML for the preformatted text of an email', () => {
  it('shows the same block with its text escaped and nothing linked', () => {
    const html = generateContentHTML({
      type: 'doc',
      content: [
        {
          type: 'codeBlock',
          attrs: { language: EMAIL_PRE_LANGUAGE },
          content: [{ type: 'text', text: 'Jo <jo@e.com> & https://e.com/jo' }],
        },
      ],
    })
    expect(html).toBe(
      '<pre class="not-prose my-[1.25em] whitespace-pre-wrap font-mono text-[0.875em] first:mt-0 last:mb-0" style="white-space:pre-wrap">' +
        'Jo &lt;jo@e.com&gt; &amp; https://e.com/jo</pre>'
    )
  })
})
