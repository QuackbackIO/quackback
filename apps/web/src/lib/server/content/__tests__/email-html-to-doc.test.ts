// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  emailHtmlToDoc,
  MAX_ADDRESS_CHARS,
  MAX_ALT_CHARS,
  MAX_CONTAINER_DEPTH,
  MAX_LINK_CHARS,
  plainBlocksAsDoc,
  textAsPlainDoc,
} from '../email-html-to-doc'
import {
  MAX_TIPTAP_NODES,
  sanitizeTiptapContent,
  tiptapContentFitsLimits,
} from '@/lib/server/sanitize-tiptap'
import { tiptapJsonToText } from '@/lib/server/markdown-tiptap'
import {
  EMAIL_PRE_LANGUAGE,
  EMAIL_TEXT_LANGUAGE,
  generateContentHTML,
} from '@/lib/shared/content-html'
import { emailHtmlToContent } from '../email-html-to-content'

type Node = { type: string; text?: string; content?: Node[]; marks?: unknown[]; attrs?: unknown }

const doc = (html: string): Node[] => (emailHtmlToDoc(html) as Node).content ?? []
const text = (value: string, ...marks: unknown[]): Node =>
  marks.length > 0 ? { type: 'text', text: value, marks } : { type: 'text', text: value }
const paragraph = (...content: Node[]): Node => ({ type: 'paragraph', content })
const link = (href: string) => ({ type: 'link', attrs: { href } })
const BREAK: Node = { type: 'hardBreak' }
const storedText = (html: string): string =>
  tiptapJsonToText(sanitizeTiptapContent(emailHtmlToDoc(html)))

function nodesOfType(node: Node, type: string, found: Node[] = []): Node[] {
  if (node.type === type) found.push(node)
  for (const child of node.content ?? []) nodesOfType(child, type, found)
  return found
}

describe('emailHtmlToDoc: paragraphs and lines', () => {
  it('makes a paragraph of each p and of loose text', () => {
    expect(doc('one<p>two</p>three<p>four</p>')).toEqual([
      paragraph(text('one')),
      paragraph(text('two')),
      paragraph(text('three')),
      paragraph(text('four')),
    ])
  })

  it('collapses white space and trims the ends of a line', () => {
    expect(doc('<p>  a \n\t b  <b> c </b>  d  </p>')).toEqual([
      paragraph(text('a b '), text('c ', { type: 'bold' }), text('d')),
    ])
  })

  it('makes one line break a break and two or more a new paragraph', () => {
    expect(doc('<p>a<br>b<br><br>c<br /><br><br>d</p>')).toEqual([
      paragraph(text('a'), BREAK, text('b')),
      paragraph(text('c')),
      paragraph(text('d')),
    ])
  })

  it('drops breaks at the start and end of a block, and empty blocks', () => {
    expect(doc('<p><br>a<br></p><p></p><p> &nbsp; </p><p><br></p><p>b</p>')).toEqual([
      paragraph(text('a')),
      paragraph(text('b')),
    ])
  })

  it('keeps a non-breaking space inside a line', () => {
    expect(doc('<p>a&nbsp;&nbsp;b</p>')).toEqual([paragraph(text('a  b'))])
  })

  it('reads characters that markdown gives a meaning as the characters they are', () => {
    const typed = '*a* _b_ `c` [d](e) # f > g | h | 1. i ~~~ \\ http'
    expect(doc(`<p>${typed.replace(/>/g, '&gt;')}</p>`)).toEqual([paragraph(text(typed))])
  })
})

describe('emailHtmlToDoc: marks, links and images', () => {
  it('maps each inline tag to its mark, in a fixed order', () => {
    expect(
      doc(
        '<p><b>a</b><strong>b</strong><i>c</i><em>d</em><u>e</u><s>f</s><del>g</del><strike>h</strike><i><b>j</b></i></p>'
      )
    ).toEqual([
      paragraph(
        text('ab', { type: 'bold' }),
        text('cd', { type: 'italic' }),
        text('e', { type: 'underline' }),
        text('fgh', { type: 'strike' }),
        text('j', { type: 'bold' }, { type: 'italic' })
      ),
    ])
  })

  it('gives code text the code mark alone', () => {
    expect(doc('<p><b>a <code>b <i>c</i></code></b></p>')).toEqual([
      paragraph(text('a ', { type: 'bold' }), text('b c', { type: 'code' })),
    ])
  })

  it('keeps the link around code, and the link code is around', () => {
    const href = 'https://e.com/commit/abc'
    expect(
      doc(
        `<p><a href="${href}"><code>abc1234</code></a> <code>a <a href="${href}">b</a></code></p>`
      )
    ).toEqual([
      paragraph(
        text('abc1234', { type: 'code' }, link(href)),
        text(' '),
        text('a ', { type: 'code' }),
        text('b', { type: 'code' }, link(href))
      ),
    ])
  })

  it('counts the address of a link around code toward the most a document may hold', () => {
    const href = `https://e.com/${'x'.repeat(MAX_ADDRESS_CHARS - 20)}`
    const runs = Math.ceil(MAX_LINK_CHARS / href.length) + 5
    const built = emailHtmlToDoc(
      `<p><a href="${href}">${'<code>a</code>b'.repeat(runs)}</a></p>`
    ) as Node
    const linked = nodesOfType(built, 'text').filter((node) =>
      (node.marks as Array<{ type: string }> | undefined)?.some((mark) => mark.type === 'link')
    )
    expect(linked.length).toBe(Math.floor(MAX_LINK_CHARS / href.length))
    expect(storedText(`<p><a href="${href}">${'<code>a</code>b'.repeat(runs)}</a></p>`)).toBe(
      'ab'.repeat(runs)
    )
  })

  it('keeps a link and the marks inside it', () => {
    expect(
      doc('<p><a href="https://e.com/?a=1&amp;b=2">go <b>now</b></a> <a>bare</a></p>')
    ).toEqual([
      paragraph(
        text('go ', link('https://e.com/?a=1&b=2')),
        text('now', { type: 'bold' }, link('https://e.com/?a=1&b=2')),
        text(' bare')
      ),
    ])
  })

  it('links a web or mail address written out in text, without the punctuation around it', () => {
    expect(
      doc('<p>See (https://e.com/a_b?x=1). Mail &lt;jo.p+x@mail.example.com&gt;, ok?</p>')
    ).toEqual([
      paragraph(
        text('See ('),
        text('https://e.com/a_b?x=1', link('https://e.com/a_b?x=1')),
        text('). Mail <'),
        text('jo.p+x@mail.example.com', link('mailto:jo.p+x@mail.example.com')),
        text('>, ok?')
      ),
    ])
  })

  it('keeps a closing bracket on an address when its opening bracket is inside the address', () => {
    const wiki = 'https://en.wikipedia.org/wiki/Foo_(bar)'
    expect(
      doc(
        `<p>${wiki} and (see ${wiki}). https://e.com/a) [https://e.com/b] https://e.com/[c]{d}</p>`
      )
    ).toEqual([
      paragraph(
        text(wiki, link(wiki)),
        text(' and (see '),
        text(wiki, link(wiki)),
        text('). '),
        text('https://e.com/a', link('https://e.com/a')),
        text(') ['),
        text('https://e.com/b', link('https://e.com/b')),
        text('] '),
        text('https://e.com/[c]{d}', link('https://e.com/[c]{d}'))
      ),
    ])
    expect(doc('<p>https://e.com/a(b)).</p>')).toEqual([
      paragraph(text('https://e.com/a(b)', link('https://e.com/a(b)')), text(').')),
    ])
  })

  it('links a web address whose scheme is written in capitals', () => {
    expect(doc('<p>HTTPS://E.COM/Up Http://e.com/x</p>')).toEqual([
      paragraph(
        text('HTTPS://E.COM/Up', link('HTTPS://E.COM/Up')),
        text(' '),
        text('Http://e.com/x', link('Http://e.com/x'))
      ),
    ])
  })

  it('links an address that starts with www', () => {
    expect(doc('<p>at www.example.com/x?y=1, yes</p>')).toEqual([
      paragraph(
        text('at '),
        text('www.example.com/x?y=1', link('http://www.example.com/x?y=1')),
        text(', yes')
      ),
    ])
  })

  it('does not link what only resembles an address', () => {
    const typed =
      'http:// https://. a@b a@b.c @x.com x@.com x@y..com http ftp://x.y/z www.x www. a@@b.com'
    expect(doc(`<p>${typed}</p>`)).toEqual([paragraph(text(typed))])
  })

  it('does not link inside a link or inside code', () => {
    expect(
      nodesOfType(emailHtmlToDoc('<a href="https://a.b/">https://c.d/</a>') as Node, 'text')
    ).toEqual([text('https://c.d/', link('https://a.b/'))])
    expect(doc('<p><code>https://c.d/</code></p>')).toEqual([
      paragraph(text('https://c.d/', { type: 'code' })),
    ])
  })

  it('drops a link address longer than the limit and keeps the text it was on', () => {
    const longest = `https://e.com/${'x'.repeat(MAX_ADDRESS_CHARS - 14)}`
    expect(doc(`<p><a href="${longest}">go <b>now</b></a></p>`)).toEqual([
      paragraph(text('go ', link(longest)), text('now', { type: 'bold' }, link(longest))),
    ])
    expect(doc(`<p><a href="${longest}x">go <b>now</b></a> on</p>`)).toEqual([
      paragraph(text('go '), text('now', { type: 'bold' }), text(' on')),
    ])
  })

  it('stops storing link addresses once they come to the most a document may hold', () => {
    // Runs that alternate between plain and bold, so each stores the address again.
    const href = `https://e.com/${'x'.repeat(986)}`
    const fits = Math.floor(MAX_LINK_CHARS / href.length)
    const [block] = doc(`<p><a href="${href}">${'a<b>b</b>'.repeat(1_000)}</a> end</p>`)

    const linked = (block.content ?? []).filter((node) =>
      (node.marks ?? []).some((mark) => (mark as { type: string }).type === 'link')
    )
    expect(linked).toHaveLength(fits)
    expect(block.content?.slice(0, fits)).toEqual(linked)
    // Past the total the text and its other marks stay.
    expect(block.content?.[fits + (fits % 2)]).toEqual(text('a'))
    expect(block.content?.[fits + (fits % 2) + 1]).toEqual(text('b', { type: 'bold' }))
    expect(
      nodesOfType(block, 'text')
        .map((node) => node.text)
        .join('')
    ).toBe(`${'ab'.repeat(1_000)} end`)
  })

  it('stores the address of one link once, however long its text, when the text is one run', () => {
    const href = `https://e.com/${'x'.repeat(5_000)}`
    expect(doc(`<p><a href="${href}">a<i></i>b<i></i>c</a></p>`)).toEqual([
      paragraph(text('abc', link(href))),
    ])
  })

  it('does not link an address written out in text that is longer than the limit', () => {
    const longest = `https://e.com/${'x'.repeat(MAX_ADDRESS_CHARS - 14)}`
    expect(doc(`<p>see ${longest} now</p>`)).toEqual([
      paragraph(text('see '), text(longest, link(longest)), text(' now')),
    ])
    expect(doc(`<p>see ${longest}x now</p>`)).toEqual([paragraph(text(`see ${longest}x now`))])
  })

  it('keeps an image whose address is longer than a link may be, as it is stored once', () => {
    const src = `https://e.com/${'x'.repeat(MAX_ADDRESS_CHARS)}`
    expect(nodesOfType(emailHtmlToDoc(`<p>a <img src="${src}"> b</p>`) as Node, 'image')).toEqual([
      { type: 'image', attrs: { src, alt: '' } },
    ])
  })

  it('cuts a long image description, never between the halves of a character', () => {
    const [image] = nodesOfType(
      emailHtmlToDoc(`<img src="s" alt="${'a'.repeat(MAX_ALT_CHARS - 1)}\u{1F600}tail">`) as Node,
      'image'
    )
    expect(image.attrs).toEqual({ src: 's', alt: 'a'.repeat(MAX_ALT_CHARS - 1) })
  })

  it('reads the address of an image from its own attribute, not from the text of another', () => {
    expect(doc('<p>a<img alt=" src=https://evil.example/t.gif?u=1 ">b</p>')).toEqual([
      paragraph(text('ab')),
    ])
    expect(doc('<p><a title=" href=https://evil.example ">text</a></p>')).toEqual([
      paragraph(text('text')),
    ])
  })

  it('keeps an image in the line it is in', () => {
    expect(
      doc('<p>a <img src="https://e.com/i.png" alt="pic" /> b</p><img src="cid:x" />')
    ).toEqual([
      paragraph(
        text('a '),
        { type: 'image', attrs: { src: 'https://e.com/i.png', alt: 'pic' } },
        text(' b')
      ),
      paragraph({ type: 'image', attrs: { src: 'cid:x', alt: '' } }),
    ])
  })
})

describe('emailHtmlToDoc: text that arrives in pieces', () => {
  it('joins pieces with the same marks into one run', () => {
    expect(doc('<p>a<b></b>b<i></i> c <u></u> d</p>')).toEqual([paragraph(text('ab c d'))])
    expect(doc('<p><b>a</b><b> b </b><b> c</b> d</p>')).toEqual([
      paragraph(text('a b c', { type: 'bold' }), text(' d')),
    ])
  })

  it('trims the end of a line back through the pieces, and through runs of spaces alone', () => {
    expect(doc('<p>a <b></b>&nbsp;<i></i> <br>b</p>')).toEqual([
      paragraph(text('a'), BREAK, text('b')),
    ])
    expect(doc('<p>a<b> </b><i>&nbsp;</i></p><p>b</p>')).toEqual([
      paragraph(text('a')),
      paragraph(text('b')),
    ])
    expect(doc('<p><b>&nbsp;</b><br>x</p>')).toEqual([paragraph(text('x'))])
  })

  it('counts a run as one node however many pieces it came in', () => {
    const html = `<p>${' a<b></b>'.repeat(20_000)}</p><p>end</p>`
    const built = emailHtmlToDoc(html) as Node
    expect(nodesOfType(built, 'codeBlock')).toEqual([])
    expect(built.content).toEqual([
      paragraph(text('a '.repeat(20_000).trimEnd())),
      paragraph(text('end')),
    ])
  })

  it('moves the run being read into the closing block when the nodes run out', () => {
    const html = `${'<p>x</p>'.repeat(3_000)}<p>last<b></b> line<b></b> whole</p>`
    const built = emailHtmlToDoc(html) as Node
    expect(tiptapContentFitsLimits(built)).toBe(true)
    expect(nodesOfType(built, 'codeBlock')[0].content?.[0].text?.endsWith('last line whole')).toBe(
      true
    )
  })
})

describe('emailHtmlToDoc: the numbered paragraphs Outlook writes for a list', () => {
  const item = (...content: Node[]): Node => ({
    type: 'listItem',
    content: [paragraph(...content)],
  })

  it('makes a numbered list of paragraphs that open with a number and no-break spaces', () => {
    expect(
      doc('<p>1.&nbsp;&nbsp;&nbsp; One</p><p>2.&nbsp;&nbsp;&nbsp; Two <b>bold</b></p>')
    ).toEqual([
      {
        type: 'orderedList',
        content: [item(text('One')), item(text('Two '), text('bold', { type: 'bold' }))],
      },
    ])
    expect(doc('<div>1)&nbsp;One</div>')).toEqual([
      { type: 'orderedList', content: [item(text('One'))] },
    ])
  })

  it('makes an item of each line of a paragraph that opens with a number', () => {
    // One div a line is how Gmail and Outlook on the web write lines; each arrives as a line break.
    expect(doc('1.&nbsp; One<br>2.&nbsp; Two<br>3.&nbsp;<b>Three</b><br>')).toEqual([
      {
        type: 'orderedList',
        content: [item(text('One')), item(text('Two')), item(text('Three', { type: 'bold' }))],
      },
    ])
  })

  it('keeps a line that opens with no number in the item before it', () => {
    expect(doc('<p>1.&nbsp; One<br>more<br>2.&nbsp; Two<br>2.&nbsp;</p>')).toEqual([
      {
        type: 'orderedList',
        content: [item(text('One'), BREAK, text('more')), item(text('Two'), BREAK, text('2.'))],
      },
    ])
    expect(doc('<p>intro<br>1.&nbsp; One</p>')).toEqual([
      paragraph(text('intro'), BREAK, text('1.\u00a0 One')),
    ])
  })

  it('starts the list at the number of its first item', () => {
    expect(doc('<p>3.&nbsp; Three</p><p>4.&nbsp; Four</p>')).toEqual([
      {
        type: 'orderedList',
        attrs: { start: 3 },
        content: [item(text('Three')), item(text('Four'))],
      },
    ])
  })

  it('starts a new list after anything that comes between', () => {
    expect(doc('<p>1.&nbsp; One</p><p>plain</p><p>2.&nbsp; Two</p>')).toEqual([
      { type: 'orderedList', content: [item(text('One'))] },
      paragraph(text('plain')),
      { type: 'orderedList', attrs: { start: 2 }, content: [item(text('Two'))] },
    ])
    expect(doc('<p>1.&nbsp; One</p><blockquote><p>2.&nbsp; Two</p></blockquote>')).toEqual([
      { type: 'orderedList', content: [item(text('One'))] },
      {
        type: 'blockquote',
        content: [{ type: 'orderedList', attrs: { start: 2 }, content: [item(text('Two'))] }],
      },
    ])
  })

  it.each([
    ['a number typed with a space after it', '<p>1. Item</p>', '1. Item'],
    ['a number with a tab after it', '<p>1.\tItem</p>', '1. Item'],
    ['a year', '<p>2026.&nbsp; A year</p>', '2026.\u00a0 A year'],
    ['a letter', '<p>a.&nbsp; Item</p>', 'a.\u00a0 Item'],
    ['a number alone', '<p>1.&nbsp;&nbsp;</p>', '1.'],
    ['a heading', '<h2>1.&nbsp; Title</h2>', '1.\u00a0 Title'],
    ['an item of a list', '<ul><li>1.&nbsp; x</li></ul>', '1.\u00a0 x'],
    ['a number in bold', '<p><b>1.</b>&nbsp; Item</p>', '1.\u00a0 Item'],
  ])('leaves %s as it was written', (_name, html, written) => {
    const built = emailHtmlToDoc(html) as Node
    expect(nodesOfType(built, 'orderedList')).toEqual([])
    expect(
      nodesOfType(built, 'text')
        .map((node) => node.text)
        .join('')
    ).toBe(written)
  })

  it('leaves the paragraph as it was written where the document has no levels left for a list', () => {
    const html = `${'<blockquote>'.repeat(MAX_CONTAINER_DEPTH)}<p>1.&nbsp; deep</p>`
    const built = emailHtmlToDoc(html) as Node
    expect(tiptapContentFitsLimits(built)).toBe(true)
    expect(nodesOfType(built, 'orderedList')).toEqual([])
    expect(storedText(html)).toBe('1.\u00a0 deep')
  })

  it('keeps a message of numbered paragraphs inside what a stored document holds', () => {
    for (const line of [(body: string) => `<p>${body}</p>`, (body: string) => `${body}<br>`]) {
      const html = Array.from({ length: 6_000 }, (_, i) => line(`${(i % 99) + 1}.&nbsp; item ${i}`))
      const built = emailHtmlToDoc(html.join('')) as Node
      expect(tiptapContentFitsLimits(built)).toBe(true)
      const stored = storedText(html.join(''))
      expect(stored).toContain('item 0')
      expect(stored).toContain('item 5999')
    }
  })
})

describe('emailHtmlToDoc: blocks', () => {
  it('maps h1 to h3 to headings and h4 to h6 to paragraphs', () => {
    expect(doc('<h1>a</h1><h3>b <i>c</i></h3><h4>d</h4><p>e</p>')).toEqual([
      { type: 'heading', attrs: { level: 1 }, content: [text('a')] },
      {
        type: 'heading',
        attrs: { level: 3 },
        content: [text('b '), text('c', { type: 'italic' })],
      },
      paragraph(text('d')),
      paragraph(text('e')),
    ])
  })

  it('keeps preformatted code as a code block, white space and all', () => {
    expect(
      doc(
        '<pre><code>\n  a\n    <b>b</b> &lt;c&gt;<br>d\n\n</code></pre><pre>\n<code>x</code>y</pre><pre><code> \n</code></pre>'
      )
    ).toEqual([
      { type: 'codeBlock', attrs: { language: '' }, content: [text('  a\n    b <c>\nd')] },
      { type: 'codeBlock', attrs: { language: '' }, content: [text('xy')] },
    ])
  })

  it('keeps preformatted text that is not code as it was written, in a block of text that wraps', () => {
    const pre = (value: string): Node => ({
      type: 'codeBlock',
      attrs: { language: EMAIL_PRE_LANGUAGE },
      content: [text(value)],
    })
    expect(
      doc(
        '<p>Bye</p><pre class="moz-signature" cols="72">-- \nJo <b>Park</b>\nhttps://e.com/jo</pre>'
      )
    ).toEqual([paragraph(text('Bye')), pre('-- \nJo Park\nhttps://e.com/jo')])
    expect(
      doc(
        '<pre style="white-space: pre-wrap">Hello,\r\n\r\nFirst\n  second<br>third\n \n\nBye\n</pre>'
      )
    ).toEqual([pre('Hello,\r\n\r\nFirst\n  second\nthird\n \n\nBye')])
  })

  it.each([
    ['leading indentation', '{\n  "a": {\n\t\t"b": 1\n    }\n}'],
    ['indentation on the first line', '    a\n  b'],
    ['runs of spaces', 'id    name      total\n1     Jo   Park    3.50'],
    ['the signature separator', 'Thanks\n-- \nJo'],
    ['spaces at the end of the last line', 'a  \nb  '],
  ])('keeps %s in preformatted text', (_name, written) => {
    const converted = emailHtmlToContent(`<p>x</p><pre>${written}</pre>`)
    expect(converted.contentJson?.content?.[1]).toEqual({
      type: 'codeBlock',
      attrs: { language: EMAIL_PRE_LANGUAGE },
      content: [{ type: 'text', text: written }],
    })
    expect(converted.text).toBe(`x\n${written}`.trimEnd())
  })

  it('keeps a long line of preformatted text as one line, shown wrapped', () => {
    const line = `${'word '.repeat(4_000)}end`
    const converted = emailHtmlToContent(`<pre>  ${line}\nnext</pre>`)
    expect(converted.contentJson?.content).toEqual([
      {
        type: 'codeBlock',
        attrs: { language: EMAIL_PRE_LANGUAGE },
        content: [{ type: 'text', text: `  ${line}\nnext` }],
      },
    ])
    const html = generateContentHTML(converted.contentJson!)
    expect(html).toContain('whitespace-pre-wrap')
    expect(html).toContain('font-mono')
  })

  it('writes the address of a link in preformatted text after its text', () => {
    expect(
      storedText(
        '<pre>see <a href="https://e.com/a">the  page</a>\nor <a href="https://e.com/b">https://e.com/b</a></pre>'
      )
    ).toBe('see the  page (https://e.com/a)\nor https://e.com/b')
  })

  it('reads a pre that does not open with code as text, and one inside another once', () => {
    const pre = (value: string): Node => ({
      type: 'codeBlock',
      attrs: { language: EMAIL_PRE_LANGUAGE },
      content: [text(value)],
    })
    expect(doc('<pre>a <code>b</code></pre><pre>\n\n<code>c</code></pre><pre></pre>d')).toEqual([
      pre('a b'),
      pre('c'),
      paragraph(text('d')),
    ])
    expect(doc('<pre>a\n<pre>  b\nc</pre>d\ne</pre>f\ng')).toEqual([
      pre('a\n  b\nc\nd\ne'),
      paragraph(text('f g')),
    ])
  })

  it('starts a line for each block inside preformatted text', () => {
    expect(
      storedText(
        '<pre>x\n  a<p>b</p>c<p>d</p><p>e</p>\n<p>f</p>\n<ul><li>g</li><li>h</li></ul><blockquote>i</blockquote><h2>j</h2>k <b>l</b> <i>m</i></pre>'
      )
    ).toBe('x\n  a\nb\nc\nd\ne\n\nf\n\ng\nh\ni\nj\nk l m')
    expect(
      emailHtmlToContent('<pre><div>x</div><div>  a</div><div>b</div><span>c</span> d</pre>').text
    ).toBe('x\n  a\nb\nc d')
    expect(storedText('<pre><code>a<p>b</p>c</code></pre>')).toBe('abc')
  })

  it('keeps preformatted text in the quote or list item it is in', () => {
    const pre: Node = {
      type: 'codeBlock',
      attrs: { language: EMAIL_PRE_LANGUAGE },
      content: [text('a\n  b')],
    }
    expect(doc('<blockquote><pre>a\n  b</pre></blockquote>')).toEqual([
      { type: 'blockquote', content: [pre] },
    ])
    expect(doc('<ul><li><pre>a\n  b</pre></li></ul>')).toEqual([
      {
        type: 'bulletList',
        content: [{ type: 'listItem', content: [{ type: 'paragraph' }, pre] }],
      },
    ])
  })

  it('keeps the indentation of preformatted text that comes after the nodes run out', () => {
    const html = `${'<p>x</p>'.repeat(9_000)}<pre>a\n    b  c\n-- \nd</pre>`
    const built = emailHtmlToDoc(html)
    expect(tiptapContentFitsLimits(built)).toBe(true)
    expect(storedText(html).endsWith('x\n\na\n    b  c\n-- \nd')).toBe(true)
  })

  it('builds lists, nested lists and items of several paragraphs', () => {
    const item = (...content: Node[]): Node => ({ type: 'listItem', content })
    expect(doc('<ul><li>a</li><li><p>b</p><p>c</p><ol><li>d</li></ol></li></ul>')).toEqual([
      {
        type: 'bulletList',
        content: [
          item(paragraph(text('a'))),
          item(paragraph(text('b')), paragraph(text('c')), {
            type: 'orderedList',
            content: [item(paragraph(text('d')))],
          }),
        ],
      },
    ])
  })

  it('starts every list item with a paragraph, and gives loose list content an item', () => {
    const item = (...content: Node[]): Node => ({ type: 'listItem', content })
    expect(doc('<ul>loose<li><pre><code>x</code></pre></li><ul><li>y</li></ul></ul>')).toEqual([
      {
        type: 'bulletList',
        content: [
          item(paragraph(text('loose'))),
          item(
            { type: 'paragraph' },
            { type: 'codeBlock', attrs: { language: '' }, content: [text('x')] }
          ),
          item(
            { type: 'paragraph' },
            { type: 'bulletList', content: [item(paragraph(text('y')))] }
          ),
        ],
      },
    ])
  })

  it('drops lists, items and quotes that hold nothing, and reads a stray item as a paragraph', () => {
    expect(
      doc('<ul><li></li><li> <br></li></ul><blockquote><ul></ul></blockquote><li>a</li>')
    ).toEqual([paragraph(text('a'))])
  })

  it('keeps a quote and what is inside it', () => {
    expect(doc('<blockquote>a<br>b<blockquote><p>c</p></blockquote></blockquote>d')).toEqual([
      {
        type: 'blockquote',
        content: [
          paragraph(text('a'), BREAK, text('b')),
          { type: 'blockquote', content: [paragraph(text('c'))] },
        ],
      },
      paragraph(text('d')),
    ])
  })

  it('reads tags closed out of order or never closed', () => {
    expect(storedText('<ul><li>a<blockquote>b</li></ul>c</blockquote><b>d<p>e')).toBe(
      'a\nb\nc\nd\ne'
    )
  })
})

describe('emailHtmlToDoc: the limits of a stored document', () => {
  it.each([
    ['quotes', '<blockquote>', '</blockquote>'],
    ['lists', '<ul><li>', '</li></ul>'],
    ['numbered lists in quotes', '<blockquote><ol><li>', '</li></ol></blockquote>'],
  ])('keeps the text of %s nested far deeper than it holds', (_name, open, close) => {
    const html = `${open.repeat(300)}<p>innermost</p>${close.repeat(300)}<p>after</p>`
    const built = emailHtmlToDoc(html)
    expect(tiptapContentFitsLimits(built)).toBe(true)
    expect(storedText(html)).toBe('innermost\nafter')
  })

  it('keeps the levels it has room for', () => {
    const built = emailHtmlToDoc(`${'<blockquote>'.repeat(40)}x`) as Node
    expect(nodesOfType(built, 'blockquote')).toHaveLength(MAX_CONTAINER_DEPTH)
  })

  it('keeps the levels that sit side by side at the deepest level', () => {
    const html = `${'<ul><li>'.repeat(30)}a</li><li>b</li></ul>c${'</li></ul>'.repeat(29)}`
    expect(tiptapContentFitsLimits(emailHtmlToDoc(html))).toBe(true)
    expect(storedText(html)).toBe('a\nb\nc')
  })

  it.each([
    ['paragraphs', (i: number) => `<p>line ${i}</p>`],
    ['lines', (i: number) => `line ${i}<br>`],
    ['list items', (i: number) => `<li>line ${i}</li>`],
    ['marked words', (i: number) => `<p><b>line</b> <i>${i}</i></p>`],
    ['addresses', (i: number) => `<p>line ${i} https://e.com/${i} a${i}@e.com</p>`],
    ['code blocks', (i: number) => `<pre><code>line ${i}</code></pre>`],
    ['preformatted blocks', (i: number) => `<pre>line ${i}</pre>`],
    ['preformatted lines', (i: number) => `${i === 0 ? '<pre>' : ''}line ${i}\n`],
    ['quotes', (i: number) => `<blockquote>line ${i}</blockquote>`],
    ['images', (i: number) => `<p>line ${i}<img src="https://e.com/${i}.png" /></p>`],
  ])('keeps every line of 9,000 %s', (name, unit) => {
    const body = Array.from({ length: 9_000 }, (_, i) => unit(i)).join('')
    const html = name === 'list items' ? `<ul>${body}</ul>` : body
    const built = emailHtmlToDoc(html)

    expect(tiptapContentFitsLimits(built)).toBe(true)
    const lines = storedText(html)
      .split('\n')
      .filter((line) => line.startsWith('line'))
    expect(lines).toHaveLength(9_000)
    expect(lines[8_999].startsWith('line 8999')).toBe(true)
  })

  it('puts what it has no nodes for in one closing code block', () => {
    const built = emailHtmlToDoc('<p>x</p>'.repeat(9_000)) as Node
    const blocks = nodesOfType(built, 'codeBlock')
    expect(blocks).toHaveLength(1)
    expect(built.content?.[built.content.length - 1]).toBe(blocks[0])
    expect(nodesOfType(built, 'paragraph').length).toBeGreaterThan(2_000)
  })

  it('marks the closing block as text to wrap, with a blank line between its paragraphs', () => {
    const html = `${'<p>x</p>'.repeat(2_481)}${'<p>one<br>two</p><p>three</p>'.repeat(20)}<ul><li>four</li><li>five</li></ul>`
    const blocks = nodesOfType(emailHtmlToDoc(html) as Node, 'codeBlock')
    expect(blocks).toHaveLength(1)
    expect(blocks[0].attrs).toEqual({ language: EMAIL_TEXT_LANGUAGE })
    const lines = blocks[0].content?.[0].text?.split('\n') ?? []
    expect(lines.slice(0, 6)).toEqual(['one', 'two', '', 'three', '', 'one'])
    expect(lines.slice(-3)).toEqual(['', 'four', 'five'])
    // Code the sender wrote stays code.
    expect(doc('<pre><code>x</code></pre>')[0].attrs).toEqual({ language: '' })
  })

  it('writes the address of a link after its text in the closing block', () => {
    const html =
      `${'<p>x</p>'.repeat(2_481)}<p>see <a href="https://e.com/a?b=1&amp;c=2">the <b>docs</b></a>, ` +
      `<a href="https://e.com/b">https://e.com/b</a>, <a href="mailto:jo@e.com">jo@e.com</a>, ` +
      `<a>no address</a> and <a href="https://e.com/${'y'.repeat(MAX_ADDRESS_CHARS)}">too long</a></p>`
    const blocks = nodesOfType(emailHtmlToDoc(html) as Node, 'codeBlock')
    expect(blocks[0].content?.[0].text?.split('\n').at(-1)).toBe(
      'see the docs (https://e.com/a?b=1&c=2), https://e.com/b, jo@e.com, no address and too long'
    )
  })

  it('writes the address of a link that was open when the nodes ran out', () => {
    const html = `${'<p>x</p>'.repeat(2_485)}<p><a href="https://e.com/a">${'<b>a</b>b'.repeat(4)}</a> end</p>`
    expect(storedText(html).endsWith('abababab (https://e.com/a) end')).toBe(true)
  })

  it('does not split the line it runs out of nodes on', () => {
    const html = `${'<p>x</p>'.repeat(2_481)}${'<p>one <b>two</b> three<br>four</p>'.repeat(20)}`
    const blocks = nodesOfType(emailHtmlToDoc(html) as Node, 'codeBlock')
    expect(blocks).toHaveLength(1)
    expect(blocks[0].content?.[0].text?.split('\n').slice(0, 2)).toEqual(['one two three', 'four'])
    expect(storedText(html).split('one two three\nfour')).toHaveLength(21)
  })

  it('gives quoted and unquoted text past the node limit closing blocks of their own', () => {
    const quote = (words: string): string => `<blockquote><p>${words}</p></blockquote>`
    const html =
      `${'<p>x</p>'.repeat(2_500)}<p>mine one</p>${quote('quoted one')}${quote('quoted two')}` +
      `<p>mine two</p><blockquote>${quote('quoted three')}</blockquote><p>mine three</p>`
    const built = emailHtmlToDoc(html) as Node
    const code = (words: string): Node => ({
      type: 'codeBlock',
      attrs: { language: EMAIL_TEXT_LANGUAGE },
      content: [text(words)],
    })

    expect(tiptapContentFitsLimits(built)).toBe(true)
    expect(built.content?.slice(-4)).toEqual([
      { type: 'blockquote', content: [code('quoted one\n\nquoted two')] },
      code('mine two'),
      { type: 'blockquote', content: [code('quoted three')] },
      code('mine three'),
    ])
    expect(nodesOfType(built, 'codeBlock')[0].content?.[0].text?.endsWith('x\n\nmine one')).toBe(
      true
    )
  })

  it('keeps every word, in a document that fits, however often the text goes in and out of quotes', () => {
    const html = `${'<p>x</p>'.repeat(2_500)}${'<p>mine</p><blockquote><p>theirs</p></blockquote>'.repeat(500)}<p>end</p>`
    const built = emailHtmlToDoc(html) as Node

    expect(tiptapContentFitsLimits(built)).toBe(true)
    expect(nodesOfType(built, 'codeBlock').length).toBeLessThanOrEqual(8)
    const stored = storedText(html)
    expect(stored.match(/mine/g)).toHaveLength(500)
    expect(stored.match(/theirs/g)).toHaveLength(500)
    expect(stored.endsWith('end')).toBe(true)
  })

  it.each([
    ['unquoted', '<p>x</p>'.repeat(2_500), ''],
    ['quoted', `<blockquote>${'<p>x</p>'.repeat(2_500)}`, '</blockquote>'],
  ])(
    'labels no words wrongly past the last closing block, starting from %s text',
    (_, start, end) => {
      const turn = (i: number): string =>
        `<p>mine ${i}</p><blockquote><p>theirs ${i}</p><pre>theirs a\n\ntheirs b</pre></blockquote>`
      const turns = Array.from({ length: 20 }, (_item, i) => turn(i)).join('')
      const built = emailHtmlToDoc(`${start}${end}${turns}`) as Node

      expect(tiptapContentFitsLimits(built)).toBe(true)
      expect(nodesOfType(built, 'codeBlock')).toHaveLength(8)
      const lines: Array<[string, boolean]> = []
      for (const block of built.content ?? []) {
        for (const code of nodesOfType(block, 'codeBlock')) {
          for (const line of code.content?.[0].text?.split('\n') ?? []) {
            lines.push([line, block.type === 'blockquote'])
          }
        }
      }
      const words = (from: string): Array<[string, boolean]> =>
        lines.filter(([line]) => line.includes(from))
      expect(words('mine')).toHaveLength(20)
      expect(words('mine').filter(([line, quoted]) => quoted || line.startsWith('>'))).toEqual([])
      expect(words('theirs')).toHaveLength(60)
      expect(words('theirs').filter(([line, quoted]) => !quoted && !line.startsWith('> '))).toEqual(
        []
      )
      expect(words('theirs').filter(([line, quoted]) => quoted && line.startsWith('>'))).toEqual([])
    }
  )

  it('keeps the last closing block a quote when all of it is quoted', () => {
    const turns = '<p>mine</p><blockquote>theirs</blockquote>'.repeat(4)
    const built = emailHtmlToDoc(`${'<p>x</p>'.repeat(2_500)}${turns}`) as Node
    expect(nodesOfType(built, 'codeBlock')).toHaveLength(8)
    expect(built.content?.[built.content.length - 1]).toEqual({
      type: 'blockquote',
      content: [
        { type: 'codeBlock', attrs: { language: EMAIL_TEXT_LANGUAGE }, content: [text('theirs')] },
      ],
    })
  })

  it('keeps the finished lines of the paragraph it runs out of nodes in, formatting and all', () => {
    // One div a line arrives as one long paragraph of lines.
    const line = (i: number): string => `line ${i} <a href="https://e.com/${i}">link ${i}</a><br>`
    const html = Array.from({ length: 3_000 }, (_, i) => line(i)).join('')
    const built = emailHtmlToDoc(html) as Node

    expect(tiptapContentFitsLimits(built)).toBe(true)
    const [paragraphNode, block] = built.content ?? []
    expect(built.content).toHaveLength(2)
    const links = (paragraphNode.content ?? []).filter((node) => node.marks)
    expect(links.length).toBeGreaterThan(1_000)
    expect(paragraphNode.content?.[paragraphNode.content.length - 1]).toEqual(
      links[links.length - 1]
    )
    // The closing block starts with the first whole line that did not fit.
    // The closing block starts with the first whole line that did not fit, and keeps its address.
    const kept = links.length
    expect(
      block.content?.[0].text?.startsWith(`line ${kept} link ${kept} (https://e.com/${kept})\n`)
    ).toBe(true)
    expect(storedText(html).split('\n')).toEqual(
      Array.from({ length: 3_000 }, (_, i) =>
        i < kept ? `line ${i} link ${i}` : `line ${i} link ${i} (https://e.com/${i})`
      )
    )
  })

  it('adds no closing block to a message that fits', () => {
    const built = emailHtmlToDoc('<p>x</p>'.repeat(2_000)) as Node
    expect(nodesOfType(built, 'codeBlock')).toEqual([])
    expect(nodesOfType(built, 'paragraph')).toHaveLength(2_000)
  })
})

describe('what the document has no nodes for', () => {
  // Past these the document has no nodes left, and text goes into the closing block.
  const full = '<p>w</p>'.repeat(2_500)
  const closingText = (html: string): string => {
    const blocks = doc(`${full}${html}`)
    const last = blocks[blocks.length - 1]
    expect(last.type).toBe('codeBlock')
    expect(last.attrs).toEqual({ language: EMAIL_TEXT_LANGUAGE })
    return last.content?.[0].text ?? ''
  }

  it('writes an image as a word of its own, with its description', () => {
    const text = closingText(
      '<p>before<img src="https://e.com/a.png" alt="diagram">after</p>' +
        '<p>one <img src="https://e.com/b.png"> two</p><p><img src="https://e.com/c.png"></p>'
    )
    expect(text.endsWith('before [image: diagram] after\n\none [image] two\n\n[image]')).toBe(true)
  })

  it('writes the image that is the first thing with no node', () => {
    // Paragraphs up to the last node, so that the image is what does not fit.
    for (let count = 2_470; count < 2_500; count++) {
      const built = emailHtmlToDoc(
        `${'<p>w</p>'.repeat(count)}<p>before<img src="https://e.com/a.png">after</p>`
      )
      const stored = tiptapJsonToText(sanitizeTiptapContent(built))
      expect(stored).toMatch(/before\s?\[image\]\s?after$/)
      expect(tiptapContentFitsLimits(built)).toBe(true)
    }
  })

  it('writes the address of a link around an image after it', () => {
    expect(
      closingText('<p><a href="https://e.com/x"><img src="https://e.com/a.png"></a> end</p>')
    ).toMatch(/\n\n\[image\] \(https:\/\/e\.com\/x\) end$/)
  })

  it('writes no image the sanitizer left no address on', () => {
    expect(closingText('<p>a<img alt="x">b</p>').endsWith('\n\nab')).toBe(true)
  })

  it('keeps preformatted text as it was written', () => {
    expect(
      closingText('<pre>def f():\n    return 1\n\tx  y</pre><p>z</p>').endsWith(
        'w\n\ndef f():\n    return 1\n\tx  y\n\nz'
      )
    ).toBe(true)
  })
})

describe('an image in preformatted text', () => {
  it('is written as a word of its own in text', () => {
    expect(
      doc('<pre>a<img src="https://e.com/a.png" alt="shot">b\n  c <img src="cid:x"> d</pre>')
    ).toEqual([
      {
        type: 'codeBlock',
        attrs: { language: EMAIL_PRE_LANGUAGE },
        content: [text('a [image: shot] b\n  c [image] d')],
      },
    ])
  })

  it('is left out of code', () => {
    expect(doc('<pre><code>a<img src="https://e.com/a.png">b</code></pre>')).toEqual([
      { type: 'codeBlock', attrs: { language: '' }, content: [text('ab')] },
    ])
  })
})

describe('plainBlocksAsDoc', () => {
  const pre = (value: string): Node => ({
    type: 'codeBlock',
    attrs: { language: EMAIL_PRE_LANGUAGE },
    content: [text(value)],
  })

  it('makes a block of text of each preformatted block, as it was written', () => {
    expect(
      plainBlocksAsDoc([
        { text: 'one\ntwo', pre: false },
        { text: 'def f():\n    return 1\n\n\tx  y  ', pre: true },
        { text: '   ', pre: true },
        { text: 'three', pre: false },
      ])
    ).toEqual({
      type: 'doc',
      content: [
        paragraph(text('one'), BREAK, text('two')),
        pre('def f():\n    return 1\n\n\tx  y  '),
        paragraph(text('three')),
      ],
    })
  })

  it('keeps preformatted text as it was written in the closing block too', () => {
    // Room for seven nodes: the document, a paragraph of one line, a preformatted block and the closing block.
    expect(
      plainBlocksAsDoc(
        [
          { text: 'a', pre: false },
          { text: '  b', pre: true },
          { text: 'c\nd', pre: false },
          { text: '  e\n\n    f', pre: true },
          { text: 'g', pre: false },
        ],
        7
      )
    ).toEqual({
      type: 'doc',
      content: [
        paragraph(text('a')),
        pre('  b'),
        {
          type: 'codeBlock',
          attrs: { language: EMAIL_TEXT_LANGUAGE },
          content: [text('c\nd\n\n  e\n\n    f\n\ng')],
        },
      ],
    })
  })

  it('stays inside what a stored document holds whatever the blocks are', () => {
    const blocks = Array.from({ length: 2 * MAX_TIPTAP_NODES }, (_, i) => ({
      text: `  line ${i}`,
      pre: i % 2 === 0,
    }))
    const built = plainBlocksAsDoc(blocks)
    expect(tiptapContentFitsLimits(built)).toBe(true)
    const stored = tiptapJsonToText(sanitizeTiptapContent(built))
    expect(
      stored
        .split('\n')
        .filter(Boolean)
        .map((line) => line.trim())
    ).toEqual(blocks.map((block) => block.text.trim()))
  })
})

describe('textAsPlainDoc', () => {
  it('makes a paragraph of each block of lines and a break of each line', () => {
    expect(textAsPlainDoc('one  \n two\n\n\nthree\n')).toEqual({
      type: 'doc',
      content: [paragraph(text('one'), BREAK, text('two')), paragraph(text('three'))],
    })
    expect(textAsPlainDoc(' \n\n')).toEqual({ type: 'doc', content: [] })
  })

  it('puts the lines past what a stored document holds in one closing block', () => {
    // Room for eleven nodes: the document, two paragraphs of two lines and the closing block.
    expect(textAsPlainDoc('a\nb\n\nc\nd\n\ne\nf\n\ng', 11)).toEqual({
      type: 'doc',
      content: [
        paragraph(text('a'), BREAK, text('b')),
        paragraph(text('c'), BREAK, text('d')),
        {
          type: 'codeBlock',
          attrs: { language: EMAIL_TEXT_LANGUAGE },
          content: [text('e\nf\n\ng')],
        },
      ],
    })
    expect(JSON.stringify(textAsPlainDoc('a\nb\n\nc', 7))).not.toContain('codeBlock')
  })

  it('keeps every line of a text with more lines than a stored document holds', () => {
    const lines = Array.from({ length: 3 * MAX_TIPTAP_NODES }, (_, i) => `line ${i}`)
    const built = textAsPlainDoc(lines.join('\n\n'))
    expect(tiptapContentFitsLimits(built)).toBe(true)
    expect(tiptapJsonToText(sanitizeTiptapContent(built)).split('\n').filter(Boolean)).toEqual(
      lines
    )
  })
})
