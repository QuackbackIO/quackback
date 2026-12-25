/**
 * The bound on how much of an incoming message's HTML is converted.
 *
 * Three things are pinned: a body within the limit is the same string and
 * converts to the same content; a longer body is cut where the parser reads
 * the kept part cleanly, so nothing half-written reaches the output; and the
 * time a conversion takes follows the limit, not the size of the message.
 */
import { describe, expect, it } from 'vitest'
import { capEmailHtml, MAX_INBOUND_HTML_CHARS } from '../cap-email-html'
import { emailHtmlToContent } from '../email-html-to-content'

/** Cap then convert, the way an incoming message is handled. */
function convert(html: string, limit?: number) {
  return emailHtmlToContent(capEmailHtml(html, limit).html)
}

describe('capEmailHtml', () => {
  it('is 1 MB of markup', () => {
    expect(MAX_INBOUND_HTML_CHARS).toBe(1_048_576)
  })

  it('returns a body within the limit as the same string', () => {
    const html = '<div dir="ltr">Hello from <b>html</b> &amp; friends.</div>'
    const capped = capEmailHtml(html)
    expect(capped).toEqual({ html, truncated: false })
    expect(capEmailHtml(html, html.length)).toEqual({ html, truncated: false })
  })

  it('leaves the conversion of a body within the limit unchanged', () => {
    const html =
      '<div>Line one</div><div>Line <b>two</b> &amp; a <a href="https://acme.example/a">link</a></div>' +
      '<ul><li>first</li><li>second</li></ul>'
    expect(convert(html)).toEqual(emailHtmlToContent(html))
  })

  it('keeps a prefix no longer than the limit when the body is longer', () => {
    const html = '<p>abcdefghij</p>'.repeat(50)
    const capped = capEmailHtml(html, 200)
    expect(capped.truncated).toBe(true)
    expect(capped.html.length).toBeLessThanOrEqual(200)
    expect(html.startsWith(capped.html)).toBe(true)
  })

  it('cuts before a tag the limit falls inside', () => {
    const head = '<p>kept text</p>'
    const html = `${head}<a href="https://acme.example/a/long/path" title="a title">link text</a><p>tail</p>`
    // Every position inside the opening <a ...> tag steps back to its start.
    for (let limit = head.length + 1; limit < html.indexOf('>link'); limit++) {
      expect(capEmailHtml(html, limit).html).toBe(head)
    }
  })

  it('cuts before a closing tag the limit falls inside', () => {
    const html = '<p>kept <b>bold</b> text</p><p>tail</p>'
    const at = html.indexOf('</b>') + 2
    expect(capEmailHtml(html, at).html).toBe('<p>kept <b>bold')
  })

  it('keeps a whole tag that ends exactly at the limit', () => {
    const html = '<p>kept</p><p>tail</p>'
    expect(capEmailHtml(html, '<p>kept</p>'.length).html).toBe('<p>kept</p>')
  })

  it('cuts before a character reference the limit falls inside', () => {
    for (const entity of ['&amp;', '&#8364;', '&#x20AC;', '&nbsp;']) {
      const head = '<p>fish '
      const html = `${head}${entity} chips</p><p>tail</p>`
      for (let limit = head.length + 1; limit < head.length + entity.length; limit++) {
        expect(capEmailHtml(html, limit).html).toBe(head)
      }
      expect(capEmailHtml(html, head.length + entity.length).html).toBe(head + entity)
    }
  })

  it('does not step back over an ampersand that is plain text', () => {
    const html = '<p>salt & vinegar crisps</p><p>tail</p>'
    const limit = html.indexOf('vinegar') + 3
    expect(capEmailHtml(html, limit).html).toBe('<p>salt & vin')
  })

  it('does not split a surrogate pair', () => {
    const head = '<p>party '
    const html = `${head}\u{1F389} time</p>`
    const capped = capEmailHtml(html, head.length + 1).html
    expect(capped).toBe(head)
    expect(capEmailHtml(html, head.length + 2).html).toBe(`${head}\u{1F389}`)
  })

  it('leaves no partial markup or reference in the converted text', () => {
    const unit =
      '<p>Fish &amp; chips at <a href="https://acme.example/menu?x=1&amp;y=2" title="Menu">the caf&eacute;</a> \u{1F389}</p>'
    const html = unit.repeat(40)
    const whole = emailHtmlToContent(unit).text
    // Whatever position the limit lands on, the text is a clean prefix of the
    // full conversion: no stray "<a", "href", "&am" or broken character.
    const full = emailHtmlToContent(html).text
    for (let limit = unit.length; limit < unit.length * 3; limit++) {
      const { text } = convert(html, limit)
      expect(full.startsWith(text.trimEnd())).toBe(true)
      expect(text).not.toMatch(/[<>]|href|&[a-z#]|�/)
      expect(text.startsWith(whole)).toBe(true)
    }
  })

  it('still keeps the body when one unfinished tag is longer than the look-back', () => {
    // An opening tag that never ends cannot be stepped back over without
    // emptying the body, so the cut stays at the limit and the parser drops
    // the unfinished tag.
    const html = `<p>Hello there.</p><img src="${'a'.repeat(20_000)}`
    const capped = capEmailHtml(html, 10_000)
    expect(capped.html.length).toBe(10_000)
    expect(emailHtmlToContent(capped.html).text).toBe('Hello there.')
  })

  it('converts the start of a body that is over the limit', () => {
    const para = (label: string) => `<p>${label} ${'word '.repeat(400)}</p>`
    let html = para('FIRST-PARAGRAPH')
    while (html.length <= MAX_INBOUND_HTML_CHARS) html += para('filler')
    html += para('LAST-PARAGRAPH')

    const { text, contentJson } = convert(html)
    expect(contentJson).not.toBeNull()
    expect(text).toContain('FIRST-PARAGRAPH')
    expect(text).not.toContain('LAST-PARAGRAPH')
    expect(text.length).toBeLessThanOrEqual(MAX_INBOUND_HTML_CHARS)
  })

  it('bounds conversion time by the limit, not by the size of the message', () => {
    // Ordinary paragraphs, twelve times the limit. Converting all of it takes
    // several times the bound below; converting the capped body does not.
    const para = `<p>${'An ordinary sentence in a long message. '.repeat(32)}</p>\n`
    const html = para.repeat(Math.ceil((12 * MAX_INBOUND_HTML_CHARS) / para.length))

    const started = performance.now()
    const { text } = convert(html)
    const elapsedMs = performance.now() - started

    expect(text).toContain('An ordinary sentence')
    expect(elapsedMs).toBeLessThan(30_000)
  }, 180_000)
})

describe('capEmailHtml on a body made long by what no conversion reads', () => {
  const words = '<p>the whole <b>message</b></p>'

  it.each([
    ['an embedded image', `<img src="data:image/png;base64,${'A'.repeat(5_000)}" alt="shot">`],
    ['a style sheet', `<style>${'.a{color:red}'.repeat(400)}</style>`],
    ['a script', `<script>${'x();'.repeat(1_200)}</script>`],
    ['a comment', `<!--[if gte mso 9]><xml>${'<o:x>y</o:x>'.repeat(400)}</xml><![endif]-->`],
  ])('leaves out %s ahead of the words instead of cutting the words off', (_name, unread) => {
    const capped = capEmailHtml(`${unread}${words}`, 1_000)

    expect(capped.truncated).toBe(false)
    expect(capped.html.endsWith(words)).toBe(true)
    expect(emailHtmlToContent(capped.html).text).toBe(emailHtmlToContent(`${unread}${words}`).text)
  })

  it.each([
    ['a title that names a tag', '<title>Re: the <style> tag</title>', ''],
    ['a title that holds a comment mark', '<title>a <!-- b</title>', ''],
    ['an inline drawing', '<p>before</p><svg><defs><style/></defs><path/></svg>', 'before\n'],
  ])('keeps the words after %s', (_name, head, before) => {
    const image = `<img src="data:image/png;base64,${'A'.repeat(5_000)}">`
    const capped = capEmailHtml(`${head}<p>words</p>${image}<p>more</p>`, 1_000)

    expect(capped.truncated).toBe(false)
    expect(emailHtmlToContent(capped.html).text).toBe(`${before}words\nmore`)
  })

  it('cuts what is still too long once those are left out', () => {
    const html = `<style>${'.a{}'.repeat(500)}</style>${'<p>abcdefghij</p>'.repeat(100)}`
    const capped = capEmailHtml(html, 400)

    expect(capped.truncated).toBe(true)
    expect(capped.html.length).toBeLessThanOrEqual(400)
    expect(capped.html.startsWith('<style></style><p>abcdefghij</p>')).toBe(true)
  })

  it('returns a body within the limit untouched, whatever it holds', () => {
    const html = `<!-- note --><style>p{}</style>${words}`
    expect(capEmailHtml(html).html).toBe(html)
  })
})
