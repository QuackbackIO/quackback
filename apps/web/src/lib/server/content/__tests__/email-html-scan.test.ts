// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  decodeCharacterReferences,
  emailHtmlAsBlocks,
  emailHtmlAsText,
  htmlAttribute,
  scanHtml,
  storableText,
  withoutUnreadHtml,
} from '../email-html-scan'
import { sanitizeEmailHtml } from '../sanitize-email-html'

function events(html: string, skip?: ReadonlySet<string>): string[] {
  const seen: string[] = []
  scanHtml(
    html,
    {
      open: (name, attributes) => seen.push(`<${name}${attributes}>`),
      close: (name) => seen.push(`</${name}>`),
      text: (raw) => seen.push(raw),
    },
    skip
  )
  return seen
}

describe('scanHtml', () => {
  it('reports tags and the text between them, in order', () => {
    expect(events('a<p>b <B>c</B></p >d')).toEqual([
      'a',
      '<p>',
      'b ',
      '<b>',
      'c',
      '</b>',
      '</p>',
      'd',
    ])
  })

  it('gives an opening tag its attributes as written', () => {
    expect(events('<a href="x>y" title=\'q"r\'>t</a><br />')).toEqual([
      '<a href="x>y" title=\'q"r\'>',
      't',
      '</a>',
      '<br />',
    ])
  })

  it('passes over comments, declarations and processing instructions', () => {
    expect(events('<!DOCTYPE html>a<!-- <b>x</b> -->b<?xml x?>c<![CDATA[d]]>e')).toEqual([
      'a',
      'b',
      'c',
      'e',
    ])
  })

  it('ends a comment as an HTML parser does', () => {
    expect(events('a<!-- x --!>b<!-->c<!--->d<!-- -- > -->e')).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('passes over a closing tag with no name', () => {
    expect(events('a</ p>b</>c<//>d</')).toEqual(['a', 'b', 'c', 'd</'])
  })

  it('reads a quote as a quote only where an attribute value starts', () => {
    expect(events('<img alt="5" tall">a<p title=it\'s>b<p title="x>y</p><i class="z">c')).toEqual([
      '<img alt="5" tall">',
      'a',
      "<p title=it's>",
      'b',
      '<p title="x>y</p><i class="z">',
      'c',
    ])
    expect(events("<a href=x=\"y>a<a href = '>'>b")).toEqual([
      '<a href=x="y>',
      'a',
      "<a href = '>'>",
      'b',
    ])
  })

  it('ends a closing tag at the next >, and a tag name at white space', () => {
    expect(events('a</b class=\'>b<p ="x>c<o:p>d</o:p\n>e')).toEqual([
      'a',
      '</b>',
      'b',
      '<p ="x>',
      'c',
      '<o:p>',
      'd',
      '</o:p>',
      'e',
    ])
  })

  it('leaves a < that starts no tag in the text', () => {
    expect(events('1 < 2 <3 <> <b>x')).toEqual(['1 < 2 <3 <> ', '<b>', 'x'])
  })

  it('passes over an unfinished tag or comment, to the end', () => {
    expect(events('a<b title="x')).toEqual(['a'])
    expect(events('a</b')).toEqual(['a'])
    expect(events('a<!-- b')).toEqual(['a'])
  })

  it('passes over the content of the named elements, closed in any case or not at all', () => {
    const skip = new Set(['style', 'script'])
    expect(events('a<style>p{}</b></STYLE>b<script>if (a<b) x()', skip)).toEqual([
      'a',
      '</style>',
      'b',
    ])
    expect(events('<styles>kept</styles>', skip)).toEqual(['<styles>', 'kept', '</styles>'])
  })
})

describe('htmlAttribute', () => {
  it('reads a quoted, single-quoted or bare value, decoded', () => {
    expect(htmlAttribute(' href="https://e.com/?a=1&amp;b=2"', 'href')).toBe(
      'https://e.com/?a=1&b=2'
    )
    expect(htmlAttribute(" SRC='x y' alt=z", 'src')).toBe('x y')
    expect(htmlAttribute(' src="x" alt=z /', 'alt')).toBe('z')
  })

  it('does not take a name inside another name or inside a value', () => {
    expect(htmlAttribute(' data-href="no" title="href=no"', 'href')).toBeNull()
    expect(htmlAttribute(' xhref="no" href="yes"', 'href')).toBe('yes')
  })

  it('is null without the attribute or without a value', () => {
    expect(htmlAttribute(' title="t"', 'href')).toBeNull()
    expect(htmlAttribute(' href', 'href')).toBeNull()
    expect(htmlAttribute(' href title="t"', 'href')).toBeNull()
  })

  it('does not read an attribute out of the value of another, however that value is written', () => {
    expect(htmlAttribute(' alt=" src=https://evil.example/t.gif "', 'src')).toBeNull()
    expect(htmlAttribute(' alt=\' src="https://evil.example/t.gif"\'', 'src')).toBeNull()
    expect(htmlAttribute(' alt="a" title=" href=https://evil.example "', 'href')).toBeNull()
    expect(htmlAttribute(' alt="\n src=https://evil.example/t.gif"', 'src')).toBeNull()
    expect(htmlAttribute(' alt=" src=evil " src="https://e.com/real.png"', 'src')).toBe(
      'https://e.com/real.png'
    )
  })

  it('reads the first of two attributes with one name, as an HTML parser does', () => {
    expect(htmlAttribute(' src="first" src="second"', 'src')).toBe('first')
    expect(htmlAttribute(' src src="second"', 'src')).toBeNull()
  })

  it('reads names and values the way the tag itself is read', () => {
    expect(htmlAttribute(' a=b=c href = "x"', 'href')).toBe('x')
    expect(htmlAttribute(' a="1"href="x"', 'href')).toBe('x')
    expect(htmlAttribute(' href=x/y', 'href')).toBe('x/y')
    expect(htmlAttribute('\thref\n=\n"x"', 'href')).toBe('x')
    expect(htmlAttribute(' href="never closed', 'href')).toBeNull()
    expect(htmlAttribute(' href=', 'href')).toBe('')
  })

  it('takes time in line with the length of the tag', () => {
    const tag = `${' alt=" src=x "'.repeat(20_000)} src="found"`
    const started = performance.now()
    for (let i = 0; i < 20; i++) expect(htmlAttribute(tag, 'src')).toBe('found')
    expect(performance.now() - started).toBeLessThan(2_000)
  })
})

describe('storableText', () => {
  it('returns text a database stores as it is', () => {
    const text = 'plain \u00e9 \u8a9e \u{1F600} \ufffd \u0001 end'
    expect(storableText(text)).toBe(text)
  })

  it('takes out every NUL', () => {
    expect(storableText('\u0000a\u0000\u0000b\u0000')).toBe('ab')
  })

  it('replaces a surrogate that has no partner and keeps the pairs', () => {
    expect(storableText('a\ud83db')).toBe('a\ufffdb')
    expect(storableText('\ude00a\ud83d')).toBe('\ufffda\ufffd')
    expect(storableText('\ud83d\ud83d\ude00\ude00')).toBe('\ufffd\u{1F600}\ufffd')
  })
})

describe('decodeCharacterReferences', () => {
  it('decodes numeric references and the names a sanitizer writes', () => {
    expect(
      decodeCharacterReferences('&lt;a&gt; &amp;amp; &quot;q&quot; &#65;&#x42;&nbsp;&#128512;')
    ).toBe('<a> &amp; "q" AB \u{1F600}')
  })

  it('decodes the names mail is most often written with', () => {
    expect(
      decodeCharacterReferences('&ldquo;it&rsquo;s&rdquo; &mdash; &copy; &euro;5&hellip;')
    ).toBe('\u201cit\u2019s\u201d \u2014 \u00a9 \u20ac5\u2026')
  })

  it('leaves other names and broken references as they are', () => {
    expect(decodeCharacterReferences('&eacute; &amp &; &#; &constructor;')).toBe(
      '&eacute; &amp &; &#; &constructor;'
    )
  })

  it('never yields a lone surrogate or a null', () => {
    expect(decodeCharacterReferences('&#xD800;&#0;&#x110000;')).toBe('���')
  })
})

describe('emailHtmlAsText', () => {
  it('keeps the text, with a line for each line and a blank line after each block', () => {
    expect(
      emailHtmlAsText('<p>one<br>two</p><div>a &lt; <b>b</b></div><ul><li>x</li><li>y</li></ul>')
    ).toBe('one\ntwo\n\na < b\n\nx\ny')
  })

  it('collapses white space outside preformatted text and keeps it inside', () => {
    expect(emailHtmlAsText('a \n  b<pre>c\n  d</pre>')).toBe('a b\n\nc\n  d')
  })

  it('keeps nothing from inside elements whose content is not text', () => {
    const html =
      '<html><head><title>t</title><style>.a{}</style><meta name="x"></head><body><script>x()</script>' +
      '<p>shown</p><textarea>hidden</textarea><iframe>hidden</iframe><xmp><p>hidden</p></xmp><STYLE>p{}</style >'
    expect(emailHtmlAsText(html).trim()).toBe('shown')
  })

  it('reads on after a head that is never closed', () => {
    expect(emailHtmlAsText('<head><style>p{}</style><body><p>shown</p>').trim()).toBe('shown')
  })

  it('keeps the text of forms, buttons and option lists', () => {
    const html = '<form><p>Name</p><select><option>one<option>two</select><button>Send</button>'
    expect(emailHtmlAsText(html).replace(/\s+/g, ' ').trim()).toBe('Name one two Send')
  })

  it('reads deeply nested and unclosed HTML', () => {
    expect(emailHtmlAsText(`${'<div><b>'.repeat(50_000)}deep`).trim()).toBe('deep')
  })

  it('starts a line where a block starts as well as where one ends', () => {
    expect(emailHtmlAsText('a<div>b</div>c')).toBe('a\nb\nc')
    expect(emailHtmlAsText('a<p>b</p>c<ul><li>d<li>e</ul>f')).toBe('a\n\nb\n\nc\n\nd\ne\n\nf')
    expect(emailHtmlAsText('<h2>Title</h2><section>one</section><article>two</article>')).toBe(
      'Title\n\none\ntwo'
    )
  })

  it('makes one line end of the breaks and block ends that meet, and a blank line of two breaks', () => {
    expect(emailHtmlAsText('<div>a<br></div><div>b</div>')).toBe('a\nb')
    expect(emailHtmlAsText('<div>a</div><div><br></div><div>b</div>')).toBe('a\n\nb')
    expect(emailHtmlAsText('a<br><br><br><br>b')).toBe('a\n\nb')
    expect(emailHtmlAsText('<p> </p><div>  </div>a  <br> b ')).toBe('a\nb')
  })

  it('keeps the cells of a table apart and its rows on lines', () => {
    const table = '<table><tr><td>A</td><td>B</td></tr><tr><th>C</th><td> D </td></tr></table>'
    expect(emailHtmlAsText(table)).toBe('A B\nC D')
  })

  it('writes an image as a word of its own, with its description', () => {
    expect(emailHtmlAsText('before<img src="https://e.com/a.png">after')).toBe(
      'before [image] after'
    )
    expect(emailHtmlAsText('before <img src="cid:a" alt=" a  diagram "> after')).toBe(
      'before [image: a diagram] after'
    )
    expect(emailHtmlAsText('<p><img src="a.png"></p><p><img src="b.png" alt="b">.</p>')).toBe(
      '[image]\n\n[image: b] .'
    )
    expect(emailHtmlAsText(`<img src="a.png" alt="${'d'.repeat(900)}">`)).toBe(
      `[image: ${'d'.repeat(500)}]`
    )
  })

  it('writes nothing for an image with no address or one drawn too small to see', () => {
    expect(emailHtmlAsText('a<img alt="x">b')).toBe('ab')
    expect(emailHtmlAsText('a<img src="">b')).toBe('ab')
    expect(emailHtmlAsText('a<img src="https://e.com/p.gif" width="1" height="1">b')).toBe('ab')
    expect(emailHtmlAsText('a<img src="https://e.com/p.gif" width="1">b')).toBe('a [image] b')
    expect(emailHtmlAsText('a<img src="https://e.com/p.gif" width="" height="">b')).toBe(
      'a [image] b'
    )
  })

  it('writes the address of a link after its text', () => {
    expect(emailHtmlAsText('See <a href="https://example.com/x">the link</a> end.')).toBe(
      'See the link (https://example.com/x) end.'
    )
    expect(emailHtmlAsText('<a href="mailto:a@e.com">Write <b>to</b> us </a>today')).toBe(
      'Write to us (mailto:a@e.com) today'
    )
    expect(emailHtmlAsText('<a href="https://e.com/?a=1&amp;b=2">x</a>')).toBe(
      'x (https://e.com/?a=1&b=2)'
    )
    expect(emailHtmlAsText('<a href="https://e.com/"><img src="https://e.com/a.png"></a>')).toBe(
      '[image] (https://e.com/)'
    )
    expect(emailHtmlAsText('<a href="https://e.com/a"><div>one</div><div>two</div></a>z')).toBe(
      'one\ntwo (https://e.com/a)\nz'
    )
  })

  it('does not write an address twice, or one that is not a web or mail address', () => {
    expect(emailHtmlAsText('<a href="https://e.com/a">https://e.com/a</a>')).toBe('https://e.com/a')
    expect(emailHtmlAsText('<a href="mailto:a@e.com">a@e.com</a>')).toBe('a@e.com')
    expect(emailHtmlAsText('<a href="http://www.e.com">www.e.com</a>')).toBe('www.e.com')
    expect(emailHtmlAsText('<a href="javascript:alert(1)">x</a>')).toBe('x')
    expect(emailHtmlAsText('<a href="#top">x</a><a href="/a">y</a><a>z</a>')).toBe('xyz')
    expect(emailHtmlAsText('<a href="https://e.com/<!--x-->">x</a>')).toBe('x')
    expect(emailHtmlAsText(`<a href="https://e.com/${'a'.repeat(8_192)}">x</a>`)).toBe('x')
    expect(emailHtmlAsText('a<a href="https://e.com/"></a>b')).toBe('ab')
  })

  it('ends a link where the next one starts, and the last one where the HTML ends', () => {
    expect(emailHtmlAsText('<a href="https://e.com/1">one <a href="https://e.com/2">two')).toBe(
      'one (https://e.com/1) two (https://e.com/2)'
    )
  })

  it('keeps preformatted text as a block of its own, character for character', () => {
    const html = '<p>Run:</p><pre>\ndef f():\n    return 1\n\tx  y  \n</pre><p>Done</p>'
    expect(emailHtmlAsBlocks(html)).toEqual([
      { text: 'Run:', pre: false },
      { text: 'def f():\n    return 1\n\tx  y  ', pre: true },
      { text: 'Done', pre: false },
    ])
    expect(emailHtmlAsText(html)).toBe('Run:\n\ndef f():\n    return 1\n\tx  y  \n\nDone')
  })

  it('keeps the lines, links and images of preformatted text', () => {
    expect(
      emailHtmlAsBlocks(
        '<pre>  a<br>  b<p>c</p>d <a href="https://e.com/x">link</a>\n' +
          'e<img src="https://e.com/a.png" alt="shot">f<pre>  g</pre>h'
      )
    ).toEqual([
      {
        text: '  a\n  b\nc\nd link (https://e.com/x)\ne [image: shot] f\n  g\nh',
        pre: true,
      },
    ])
    expect(emailHtmlAsBlocks('<pre> \n </pre><pre></pre>')).toEqual([])
  })

  it('carries a link over the start of preformatted text', () => {
    expect(emailHtmlAsBlocks('<a href="https://e.com/x">see<pre>this</pre></a>')).toEqual([
      { text: 'see', pre: false },
      { text: 'this', pre: true },
      { text: '(https://e.com/x)', pre: false },
    ])
    expect(emailHtmlAsBlocks('<a href="https://e.com/x">see<pre></pre></a> more')).toEqual([
      { text: 'see', pre: false },
      { text: '(https://e.com/x) more', pre: false },
    ])
  })
})

describe('withoutUnreadHtml', () => {
  const data = `data:image/png;base64,${'A'.repeat(600)}`

  it('returns HTML with nothing to leave out as the same string', () => {
    const html = '<div class="a">Hello <b>there</b> &amp; <a href="https://e.com/">all</a></div>'
    expect(withoutUnreadHtml(html)).toBe(html)
  })

  it('leaves out comments, ending each as an HTML parser does', () => {
    expect(withoutUnreadHtml('a<!-- x -->b<!--[if mso]><p>y</p><![endif]-->c')).toBe('abc')
    expect(withoutUnreadHtml('a<!-->b<!--->c<!-- x --!>d')).toBe('abcd')
    expect(withoutUnreadHtml('a<!-- never closed <p>b</p>')).toBe('a')
  })

  it('leaves out the content of style and script elements and keeps their tags', () => {
    expect(withoutUnreadHtml('a<style type="x">p { } </p> <!-- </style>b')).toBe(
      'a<style type="x"></style>b'
    )
    expect(withoutUnreadHtml('a<SCRIPT>if (a < b) x()</Script >b')).toBe('a<SCRIPT></Script >b')
    expect(withoutUnreadHtml('a<style>never closed <p>b</p>')).toBe('a<style>')
  })

  it('leaves out what follows data: in a long embedded address, and nothing of a short one', () => {
    expect(withoutUnreadHtml(`<img alt="shot" src="${data}" width=10>after`)).toBe(
      '<img alt="shot" src="data:" width=10>after'
    )
    expect(withoutUnreadHtml(`<img src=' DATA:image/gif;base64,${'B'.repeat(600)}'>`)).toBe(
      "<img src=' DATA:'>"
    )
    expect(withoutUnreadHtml(`<td background=${data}>cell</td>`)).toBe(
      '<td background=data:>cell</td>'
    )
    const short = '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">'
    expect(withoutUnreadHtml(short)).toBe(short)
  })

  it('keeps a long address that is not embedded data, and text that only looks like one', () => {
    const link = `<a href="https://e.com/?next=data:${'x'.repeat(600)}">go</a>`
    expect(withoutUnreadHtml(link)).toBe(link)
    const text = `<p>src="${data}"</p>`
    expect(withoutUnreadHtml(text)).toBe(text)
  })

  it('reads on past a tag that is never finished', () => {
    const html = `<!-- gone --><p>kept</p><img src="${data}`
    expect(withoutUnreadHtml(html)).toBe(`<p>kept</p><img src="${data}`)
  })

  it('leaves the conversion of what it returns unchanged', () => {
    const html =
      `<html><head><style>p{color:red}</style><!-- c --></head><body><p>one <b>two</b></p>` +
      `<p><img src="${data}" alt="shot"> three <img src="https://e.com/i.png" alt="pic"></p>` +
      `<script>x()</script><div>four</div></body></html>`
    expect(emailHtmlAsText(withoutUnreadHtml(html))).toBe(emailHtmlAsText(html))
  })

  it('stops once it has kept more than the caller will use, at the start of the full result', () => {
    const html = `<!-- c --><p>kept words</p><style>p{}</style>`.repeat(1_000)
    const whole = withoutUnreadHtml(html)
    for (const enough of [0, 1, 17, 500, whole.length - 1]) {
      const start = withoutUnreadHtml(html, enough)
      expect(start.length).toBeGreaterThan(enough)
      expect(whole.startsWith(start)).toBe(true)
    }
    expect(withoutUnreadHtml(html, whole.length)).toBe(whole)
  })

  it.each([
    ['title', '<title>Re: the <style> tag <!-- x</title><p>words</p>'],
    ['textarea', '<textarea><!-- </textarea><p>words</p>'],
    ['xmp', '<xmp><style></xmp><p>words</p>'],
    ['iframe', '<iframe><script></iframe><p>words</p>'],
    ['noembed', '<noembed><!-- </noembed><p>words</p>'],
    ['noframes', '<noframes><style></noframes><p>words</p>'],
    ['plaintext', '<plaintext><!-- <p>words</p>'],
  ])('reads the content of %s as raw text', (_name, html) => {
    expect(withoutUnreadHtml(html)).toBe(html)
  })

  it('reads a style element inside svg or math as markup', () => {
    const svg = '<svg><title>a</title><defs><style/></defs><path/></svg><p>words</p>'
    expect(withoutUnreadHtml(svg)).toBe(svg)
    expect(withoutUnreadHtml(`${svg}<!-- c -->`)).toBe(svg)
    const math = '<math><style/></math><p>words</p>'
    expect(withoutUnreadHtml(math)).toBe(math)
    // An element around the svg closes it.
    const closed = '<div><svg></div><style></style><p>words</p>'
    expect(withoutUnreadHtml(closed)).toBe(closed)
  })

  it('ends a style element where the sanitizer does, and reads past a NUL', () => {
    expect(withoutUnreadHtml('<style>a</style"b></style>c')).toBe('<style></style>c')
    // A NUL is taken out of a message after this pass, so it parts nothing here.
    expect(withoutUnreadHtml('a<!-- b -\u0000-> words')).toBe('a words')
  })

  it('keeps a description that starts with data:', () => {
    const html = `<img src="cid:x" ALT="data: ${'word '.repeat(80)}">`
    expect(withoutUnreadHtml(html)).toBe(html)
  })

  it('never joins what stands before a comment to what follows it', () => {
    expect(withoutUnreadHtml('<<!-- c -->b and words')).toBe('<<!---->b and words')
    expect(withoutUnreadHtml('&<!-- c -->lt;')).toBe('&<!---->lt;')
    expect(withoutUnreadHtml('&#6<!-- c --><!-- d -->0;')).toBe('&#6<!---->0;')
  })

  it('leaves the sanitizer reading the same words, whatever the markup', () => {
    let seed = 11
    const below = (n: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return Math.floor((seed / 4294967296) * n)
    }
    const names = 'style script title textarea xmp iframe noembed noframes plaintext svg math'
    const others = 'p b div g path desc foreignObject mtext a form image'
    const bits = `<!-- --> --!> -- - > < </ w1 w2 " ' = / <! <? & &l t; <![CDATA[ ]]> <br/>`.split(
      ' '
    )
    bits.push(' ', '\u0000', '\u001c', '\u000f', '</style"', '<a href="', "<p title='")
    bits.push(`<img src="${data}">`, `<img alt="${data}">`, `<img src=${data}/>`)
    for (const name of names.split(' ').concat(others.split(' '))) {
      bits.push(`<${name}>`, `</${name}>`, `<${name}/>`)
    }
    const read = (html: string): string => sanitizeEmailHtml(storableText(html))
    for (let i = 0; i < 5_000; i++) {
      let html = ''
      for (let n = 1 + below(14); n > 0; n--) html += bits[below(bits.length)]
      html += '<!-- c --><p>END</p>'
      expect(read(withoutUnreadHtml(html)), html).toBe(read(html))
    }
  })

  it('takes time in line with the length of the HTML', () => {
    const html = `<img src="${data}"><!-- c --><style>p{}</style><p>w</p>`.repeat(20_000)
    const started = performance.now()
    expect(withoutUnreadHtml(html).length).toBeLessThan(html.length / 5)
    expect(performance.now() - started).toBeLessThan(2_000)
  })

  it.each([
    ['<title>'],
    ['<title></titl'],
    ['<svg>'],
    ['<svg><g></g>'],
    ['<svg><title/>'],
    ['&<!-- c -->'],
    ['a<!---->'],
  ])('takes time in line with the length of %s over and over', (unit) => {
    const started = performance.now()
    withoutUnreadHtml(unit.repeat(400_000))
    expect(performance.now() - started).toBeLessThan(2_000)
  })
})
