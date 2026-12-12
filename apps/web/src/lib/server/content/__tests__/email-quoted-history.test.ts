/**
 * Where quoted history starts in an inbound email HTML body: the index each
 * marker reports, the markup it reads as text rather than as parsed HTML, and
 * the windows the Outlook divider rule allows.
 */
import { describe, it, expect } from 'vitest'
import { findQuotedHistoryStart } from '../email-quoted-history'

const REPLY = '<div>My reply.</div>'

describe('findQuotedHistoryStart', () => {
  it('reports no start for a body without a marker', () => {
    expect(findQuotedHistoryStart('')).toBe(-1)
    expect(findQuotedHistoryStart(REPLY)).toBe(-1)
    expect(findQuotedHistoryStart(`${REPLY}<blockquote>quoted by hand</blockquote>`)).toBe(-1)
  })

  it.each([
    [
      'attribution line',
      '<div>On Tue, 3 Mar 2026, Sam wrote:</div><blockquote>old</blockquote>',
      5,
    ],
    ['gmail quote container', '<div class="gmail_quote">old</div>', 0],
    [
      'gmail attribution wrapper',
      '<blockquote dir="ltr" class="x gmail_attr y">old</blockquote>',
      0,
    ],
    ['yahoo quote container', '<div id="q" class="yahoo_quoted">old</div>', 0],
    ['outlook web reply header', '<div id="divRplyFwdMsg">old</div>', 0],
    ['outlook message header class', '<p class="OutlookMessageHeader">old</p>', 0],
    ['outlook message header id', '<font id=x_OutlookMessageHeader>old</font>', 0],
    ['original message separator', '<p>----- Original Message -----</p>', 3],
  ])('finds the %s after the reply', (_name, marker, offset) => {
    expect(findQuotedHistoryStart(REPLY + marker)).toBe(REPLY.length + offset)
  })

  it('reports the earliest marker when a body has several', () => {
    const html =
      `${REPLY}<p>-----Original Message-----</p>` +
      '<div class="gmail_quote">old</div><div id="divRplyFwdMsg">older</div>'
    expect(findQuotedHistoryStart(html)).toBe(REPLY.length + 3)
  })

  describe('a reply written below or between the quotes', () => {
    const ATTRIBUTION = '<div>On Tue, 3 Mar 2026, Sam wrote:</div>'
    const QUOTE = '<blockquote type="cite">old</blockquote>'
    const GMAIL_OPEN =
      '<div class="gmail_quote"><div class="gmail_attr">On Tue, Sam wrote:<br></div>'
    const GMAIL_QUOTE = '<blockquote class="gmail_quote">old</blockquote>'

    it.each([
      ['a reply below the quote', `${ATTRIBUTION}${QUOTE}<p>My answer.</p>`],
      ['a reply below the quote with text above it', `${REPLY}${ATTRIBUTION}${QUOTE}My answer.`],
      [
        'replies between gmail quotes',
        `${REPLY}${GMAIL_OPEN}${GMAIL_QUOTE}<div>One.</div>${GMAIL_QUOTE}<div>Two.</div></div>`,
      ],
      [
        'a reply below a quote that opens with the attribution line',
        `<blockquote type="cite"><div>On Tue, Sam wrote:</div><div>old</div></blockquote><div>My answer.</div>`,
      ],
      [
        'a reply and then a signature below the quote',
        `${ATTRIBUTION}${QUOTE}<p>My answer.</p><pre class="moz-signature">-- \nSam</pre>`,
      ],
      ['a reply after a comment below the quote', `${ATTRIBUTION}${QUOTE}<!-- x --><p>Mine.</p>`],
    ])('reports no start for %s', (_name, html) => {
      expect(findQuotedHistoryStart(html)).toBe(-1)
    })

    it.each([
      ['only line breaks and spaces', '<br><div>&nbsp;\n</div><p>&#160;&zwnj; </p>'],
      [
        'a gmail signature',
        '<br><span class="gmail_signature_prefix">-- </span><br><div class="gmail_signature">Sam</div>',
      ],
      ['a thunderbird signature', '<pre class="moz-signature" cols="72">-- \nSam</pre>'],
      ['a signature delimiter', '<div>-- <br>Sam</div>'],
      ['text inside a comment', '<!-- <p>not shown</p> -->'],
      ['a comment that never ends', '<!-- <p>not shown</p>'],
      ['a style element', '<style>p { color: red }</style>'],
      ['a style element that never ends', '<STYLE>p { color: red }'],
      ['a script element', '<script>var a = "<p>x</p>"</script>'],
      ['a tag that never ends', '<p title="My answer.'],
    ])('starts at the marker when %s follows the quote', (_name, after) => {
      expect(findQuotedHistoryStart(`${REPLY}${ATTRIBUTION}${QUOTE}${after}`)).toBe(
        REPLY.length + 5
      )
      expect(findQuotedHistoryStart(`${REPLY}${GMAIL_OPEN}${GMAIL_QUOTE}${after}</div>`)).toBe(
        REPLY.length
      )
    })

    it('starts at the marker when the only later text is inside a quote', () => {
      const nested = `<blockquote>old<blockquote>older</blockquote>between</blockquote>`
      expect(findQuotedHistoryStart(`${REPLY}${ATTRIBUTION}${nested}`)).toBe(REPLY.length + 5)
      const twoQuotes = `<blockquote><div>On Tue, Sam wrote:</div></blockquote><blockquote>old</blockquote>`
      expect(findQuotedHistoryStart(`${REPLY}${twoQuotes}`)).toBe(REPLY.length + 17)
    })

    it('starts at the marker when no quote closes after it', () => {
      expect(findQuotedHistoryStart(`${REPLY}${ATTRIBUTION}<div>old</div>`)).toBe(REPLY.length + 5)
      expect(findQuotedHistoryStart(`${REPLY}${ATTRIBUTION}<blockquote>old<p>more`)).toBe(
        REPLY.length + 5
      )
      expect(findQuotedHistoryStart(`${REPLY}${ATTRIBUTION}<blockquotes>old</blockquotes>x`)).toBe(
        REPLY.length + 5
      )
    })

    it('starts at the marker when the later text is inside the quote that holds the marker', () => {
      const quoted =
        '<blockquote type="cite"><div>On Tue, Sam wrote:</div><div>old' +
        '<blockquote>older</blockquote>footer</div></blockquote>'
      expect(findQuotedHistoryStart(`${REPLY}${quoted}`)).toBe(REPLY.length + 29)
      expect(findQuotedHistoryStart(`${REPLY}${quoted}<br><div>&nbsp;</div>`)).toBe(
        REPLY.length + 29
      )
      expect(findQuotedHistoryStart(`${REPLY}${quoted}<div>My answer.</div>`)).toBe(-1)
    })

    it('starts at the marker when the history is not wrapped in a quote', () => {
      const plain = '<div>old</div><blockquote>older</blockquote><div>footer</div>'
      expect(findQuotedHistoryStart(`${REPLY}${ATTRIBUTION}${plain}`)).toBe(REPLY.length + 5)
      const yahoo = `<div class="yahoo_quoted">${ATTRIBUTION}${plain}</div>`
      expect(findQuotedHistoryStart(`${REPLY}${yahoo}`)).toBe(REPLY.length)
      expect(findQuotedHistoryStart(`${REPLY}${yahoo}<div>My answer.</div>`)).toBe(REPLY.length)
    })

    it('starts at an outlook marker whatever follows it', () => {
      const header = '<div id="divRplyFwdMsg">From: Sam</div>'
      expect(findQuotedHistoryStart(`${REPLY}${header}${QUOTE}<p>older text</p>`)).toBe(
        REPLY.length
      )
      const separator = '<p>-----Original Message-----</p>'
      expect(findQuotedHistoryStart(`${REPLY}${separator}${QUOTE}<p>older text</p>`)).toBe(
        REPLY.length + 3
      )
    })
  })

  describe('original message separator', () => {
    it.each([
      ['its own element', '<p>-----Original Message-----</p>', 3],
      ['its own line', 'text<br>\n -----Original Message----- \nFrom: Sam', 10],
      ['the start of the body', '-----Original Message-----<br>From: Sam', 0],
      ['the end of the body', '<br>-----Original Message-----', 4],
      ['spaces written as entities around it', '<p>&nbsp;-----Original Message-----&nbsp;</p>', 9],
    ])('finds the separator on %s', (_name, html, index) => {
      expect(findQuotedHistoryStart(html)).toBe(index)
    })

    it.each([
      ['words after it', '<p>-----Original Message----- is what the old client wrote.</p>'],
      ['words before it', '<p>It said -----Original Message----- </p>'],
      ['words before it on the same line', 'It said\t -----Original Message-----\n'],
      ['an entity that is not a space before it', '<p>&amp;-----Original Message-----</p>'],
    ])('ignores the separator with %s', (_name, html) => {
      expect(findQuotedHistoryStart(html)).toBe(-1)
    })
  })

  it('reads a megabyte of markers, quotes and separators in linear time', () => {
    const attribution = '<div>On Tue, 3 Mar 2026, Sam wrote:</div>'
    const bodies = [
      `${attribution}${'<blockquote>'.repeat(90_000)}`,
      `${attribution}${'<blockquote>old</blockquote> <style></style><!---->'.repeat(20_000)}`,
      `${attribution}<blockquote>old</blockquote>${'<style>'.repeat(140_000)}`,
      `${attribution}<blockquote>old</blockquote>${'<!--'.repeat(250_000)}`,
      '--- Original Message --- x'.repeat(40_000),
      `x---${' '.repeat(500_000)}Original Message${' '.repeat(500_000)}---x`,
      '-'.repeat(500_000) + 'Original Message---x'.repeat(25_000),
    ]
    const started = performance.now()
    for (const body of bodies) findQuotedHistoryStart(REPLY + body)
    expect(performance.now() - started).toBeLessThan(5000)
  })

  describe('reading markup as text', () => {
    it.each([
      ['an uppercase tag and attribute', '<DIV CLASS="GMAIL_QUOTE">old</DIV>', 0],
      ['an unquoted id', '<div id=divRplyFwdMsg>old</div>', 0],
      ['a tag opened inside an unfinished tag', '<div <div class="gmail_quote">old</div>', 0],
      ['a class value that runs past a >', '<div class="a > gmail_quote">old</div>', 0],
      ['a message header on a closing tag', '</p class=OutlookMessageHeader>', 0],
      ['a longer tag name that starts with div', '<divider class="yahoo_quoted">old</divider>', 0],
      ['the whole dash run before the separator', '-------- \n Original Message\n---', 0],
    ])('accepts %s', (_name, marker, offset) => {
      expect(findQuotedHistoryStart(REPLY + marker)).toBe(REPLY.length + offset)
    })

    it.each([
      ['a single-quoted class', "<div class='gmail_quote'>mine</div>"],
      ['a quote class on another tag', '<span class="gmail_quote">mine</span>'],
      ['a class that only contains the name', '<div class="my_gmail_quotes">mine</div>'],
      [
        'a class attribute after the tag has closed',
        '<div title="a > b" class="gmail_quote">mine</div>',
      ],
      ['a class value with no closing quote', '<div class="gmail_quote>mine</div>'],
      ['a quote tag that never closes', '<div class="gmail_quote"'],
      ['a reply header id on another tag', '<p id="divRplyFwdMsg">mine</p>'],
      ['the message header name outside id and class', '<p title="OutlookMessageHeader">mine</p>'],
      [
        'the message header name in a later attribute',
        '<p id="a" title="OutlookMessageHeader">mine</p>',
      ],
      ['two dashes around the separator words', '-- Original Message --'],
      ['dashes on one side of the separator words', '----- Original Message'],
      [
        'an attribution line that runs on',
        '<div>On Monday Sam wrote: move the date. I disagree.</div>',
      ],
    ])('ignores %s', (_name, markup) => {
      expect(findQuotedHistoryStart(REPLY + markup)).toBe(-1)
    })
  })

  describe('outlook divider', () => {
    const DIVIDER = '<div style="border:none;border-top:solid #E1E1E1 1.0pt">'
    const header = (beforeFrom: string, beforeSent: string) =>
      `${REPLY}${DIVIDER}${beforeFrom}From:${beforeSent}Sent: Monday</div>`

    it('starts at a divider that the From and Sent header follows', () => {
      expect(findQuotedHistoryStart(header('<p><b>', '</b> Sam <br><b>'))).toBe(REPLY.length)
    })

    it('ignores a divider with no header after it', () => {
      expect(findQuotedHistoryStart(`${REPLY}${DIVIDER}<p>My signature</p></div>`)).toBe(-1)
      expect(findQuotedHistoryStart(`${REPLY}${DIVIDER}<p>From: me</p></div>`)).toBe(-1)
      expect(findQuotedHistoryStart(`${REPLY}${DIVIDER}<p>Sent: Monday, From: me</p></div>`)).toBe(
        -1
      )
    })

    it('ignores a top border that is not solid, and a solid border named before the top one', () => {
      const dotted = '<div style="border-top:dotted 1pt">From: Sam Sent: Monday</div>'
      const solidFirst = '<div style="border:solid;border-top:none">From: Sam Sent: Monday</div>'
      expect(findQuotedHistoryStart(REPLY + dotted)).toBe(-1)
      expect(findQuotedHistoryStart(REPLY + solidFirst)).toBe(-1)
    })

    it('reads "solid" anywhere after "border-top:" in the style as a solid top border', () => {
      const solidLater =
        '<div style="border-top:none;border-bottom:solid">From: Sam Sent: Monday</div>'
      expect(findQuotedHistoryStart(REPLY + solidLater)).toBe(REPLY.length)
    })

    it('counts a whole tag as one step and a character as one step', () => {
      // 400 steps before From: is the last position inside the window.
      expect(findQuotedHistoryStart(header(' '.repeat(400), ' '))).toBe(REPLY.length)
      expect(findQuotedHistoryStart(header(' '.repeat(401), ' '))).toBe(-1)
      expect(findQuotedHistoryStart(header('<br>'.repeat(400), ' '))).toBe(REPLY.length)
      expect(findQuotedHistoryStart(header('<br>'.repeat(401), ' '))).toBe(-1)
      // 200 steps between the end of From: and Sent: likewise.
      expect(findQuotedHistoryStart(header('', ' '.repeat(200)))).toBe(REPLY.length)
      expect(findQuotedHistoryStart(header('', ' '.repeat(201)))).toBe(-1)
      expect(findQuotedHistoryStart(header('', '<br>'.repeat(199) + ' '))).toBe(REPLY.length)
      expect(findQuotedHistoryStart(header('', '<br>'.repeat(200) + ' '))).toBe(-1)
    })

    it('measures the Sent window from the nearest From before it', () => {
      const html = `${REPLY}${DIVIDER}From: ${'x'.repeat(250)} From: Sam Sent: Monday</div>`
      expect(findQuotedHistoryStart(html)).toBe(REPLY.length)
    })

    it('needs From and Sent to start a word, in any letter case', () => {
      expect(findQuotedHistoryStart(header('', ' x').replace('From:', 'FROM:'))).toBe(-1)
      expect(findQuotedHistoryStart(header('', ' ').replace('From:', 'FROM:'))).toBe(REPLY.length)
      expect(findQuotedHistoryStart(header('x', ' '))).toBe(-1)
    })

    it('does not look for the header inside a tag', () => {
      const html = `${REPLY}${DIVIDER}<img alt="From: Sam Sent: Monday"></div>`
      expect(findQuotedHistoryStart(html)).toBe(-1)
    })
  })
})
