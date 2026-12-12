/**
 * Where quoted history starts in an inbound email HTML body: the index each
 * marker reports, the markup it reads as text rather than as parsed HTML, and
 * the windows the Outlook divider rule allows.
 */
import { describe, it, expect } from 'vitest'
import { findQuotedHistoryStart, removeQuotedHistory } from '../email-quoted-history'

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

  describe("the sender's own text around a quote", () => {
    const ATTRIBUTION = '<div>On Tue, 3 Mar 2026, Sam wrote:</div>'
    const QUOTE = '<blockquote type="cite">old</blockquote>'
    const GMAIL_OPEN =
      '<div class="gmail_quote"><div class="gmail_attr">On Tue, Sam wrote:<br></div>'
    const GMAIL_QUOTE = '<blockquote class="gmail_quote">old</blockquote>'
    const APPLE_QUOTE =
      '<blockquote type="cite"><div>On Tue, Sam wrote:</div><div>old</div></blockquote>'
    const ANSWER = '<p>My answer.</p>'
    const FOOTER = '<p>This message is confidential.</p>'

    it.each([
      ['a reply below the quote', `${ATTRIBUTION}${QUOTE}${ANSWER}`],
      [
        'a reply below the quote in a whole document',
        `<html><head><title>Re: plan</title><style>p { margin: 0 }</style></head><body>${ATTRIBUTION}${QUOTE}${ANSWER}</body></html>`,
      ],
      ['a reply below a quote that holds the attribution line', `${APPLE_QUOTE}${ANSWER}`],
      [
        'a reply and then a signature below the quote',
        `${ATTRIBUTION}${QUOTE}${ANSWER}<pre class="moz-signature">-- \nSam</pre>`,
      ],
      ['a reply after a comment below the quote', `${ATTRIBUTION}${QUOTE}<!-- x -->${ANSWER}`],
      [
        'answers between gmail quotes',
        `${REPLY}${GMAIL_OPEN}${GMAIL_QUOTE}<div>One.</div>${GMAIL_QUOTE}<div>Two.</div></div>`,
      ],
      [
        'an answer between two quotes and none below the second',
        `${REPLY}${ATTRIBUTION}${QUOTE}<p>One.</p>${QUOTE}`,
      ],
      [
        'answers between quotes when the first quote holds the attribution line',
        `${REPLY}${APPLE_QUOTE}<p>One.</p>${QUOTE}<p>Two.</p>`,
      ],
    ])('keeps the body whole for %s', (_name, html) => {
      expect(removeQuotedHistory(html)).toBe(html)
      expect(findQuotedHistoryStart(html)).toBe(-1)
    })

    it.each([
      // The attribution starts after its own opening tag, which stays.
      ['an attribution line and its quote', `${ATTRIBUTION}${QUOTE}`, '<div>'],
      ['a gmail container and its quote', `${GMAIL_OPEN}${GMAIL_QUOTE}</div>`, '</div>'],
      ['a quote that holds the attribution line', APPLE_QUOTE, ''],
      [
        'an attribution in one quote and the history in the next',
        '<blockquote type="cite">On Tue, Sam wrote:<br></blockquote><blockquote type="cite">old</blockquote>',
        '',
      ],
      [
        'a quote with a quote inside it',
        `${ATTRIBUTION}<blockquote>old<blockquote>older</blockquote>between</blockquote>`,
        '<div>',
      ],
    ])('takes only %s out from between a reply and the text below', (_name, quote, left) => {
      expect(removeQuotedHistory(`${REPLY}${quote}${FOOTER}`)).toBe(`${REPLY}${left}${FOOTER}`)
    })

    it('takes out the whole quote that holds the marker, not a quote nested before the marker', () => {
      const quote =
        '<blockquote type="cite"><div>old</div><blockquote>older</blockquote>' +
        '<div>On Tue, Sam wrote:</div><div>old</div></blockquote>'
      expect(removeQuotedHistory(`${REPLY}${quote}${FOOTER}`)).toBe(`${REPLY}${FOOTER}`)
    })

    it('takes the history out to the end when the quote that holds the marker opens too far back', () => {
      const html = `${REPLY}<blockquote>${'<i></i>'.repeat(400)}<div>On Tue, Sam wrote:</div>old</blockquote>${FOOTER}`
      expect(removeQuotedHistory(html)).toBe(html.slice(0, html.indexOf('On Tue')))
    })

    it.each([
      ['only line breaks and spaces', '<br><div>&nbsp;\n</div><p>&#160;&zwnj; </p>'],
      [
        'characters that show nothing',
        '&#x00A0;&#0160;&#8204;&#xFEFF;&#65279;&shy;&ensp;&emsp;&thinsp;&#32;&nbsp&#8203;&#x200e;',
      ],
      [
        'a gmail signature',
        '<br><span class="gmail_signature_prefix">-- </span><br><div class="gmail_signature">Sam</div>',
      ],
      ['a thunderbird signature', '<pre class="moz-signature" cols="72">-- \nSam</pre>'],
      ['a proton signature', '<div class="protonmail_signature_block">Sent with Proton</div>'],
      ['an outlook mobile signature', '<div id="ms-outlook-mobile-signature">Get Outlook</div>'],
      ['an apple signature', '<div id="AppleMailSignature">Sent from my phone</div>'],
      ['a signature delimiter', '<div>-- <br>Sam</div>'],
      ['text inside a comment', '<!-- <p>not shown</p> -->'],
      ['a comment that never ends', '<!-- <p>not shown</p>'],
      ['a style element', '<style>p { color: red }</style>'],
      ['a style element that never ends', '<STYLE>p { color: red }'],
      ['a script element', '<script>var a = "<p>x</p>"</script>'],
      ['a tag that never ends', '<p title="My answer.'],
    ])('takes the history out to the end when %s follows the quote', (_name, after) => {
      const html = `${REPLY}${ATTRIBUTION}${QUOTE}${after}`
      expect(findQuotedHistoryStart(html)).toBe(REPLY.length + 5)
      expect(removeQuotedHistory(html)).toBe(html.slice(0, REPLY.length + 5))
      const gmail = `${REPLY}${GMAIL_OPEN}${GMAIL_QUOTE}${after}</div>`
      expect(removeQuotedHistory(gmail)).toBe(REPLY)
      // With nothing above the quote either, there is no reply to keep it for.
      expect(removeQuotedHistory(`${ATTRIBUTION}${QUOTE}${after}`)).toBe('<div>')
    })

    it('takes the history out to the end when the only later text is inside a quote', () => {
      const nested = `<blockquote>old<blockquote>older</blockquote>between</blockquote>`
      expect(removeQuotedHistory(`${REPLY}${ATTRIBUTION}${nested}`)).toBe(`${REPLY}<div>`)
      const held =
        '<blockquote type="cite"><div>On Tue, Sam wrote:</div><div>old' +
        '<blockquote>older</blockquote>footer</div></blockquote>'
      expect(findQuotedHistoryStart(`${REPLY}${held}`)).toBe(REPLY.length + 29)
      expect(findQuotedHistoryStart(`${REPLY}${held}<br><div>&nbsp;</div>`)).toBe(REPLY.length + 29)
      const strayClose = `${GMAIL_OPEN}${GMAIL_QUOTE}old after a stray close</blockquote></div>`
      expect(removeQuotedHistory(`${REPLY}${strayClose}`)).toBe(REPLY)
    })

    it('takes the history out to the end when no quote closes after the marker', () => {
      expect(removeQuotedHistory(`${REPLY}${ATTRIBUTION}<div>old</div>`)).toBe(`${REPLY}<div>`)
      expect(removeQuotedHistory(`${REPLY}${ATTRIBUTION}<blockquote>old<p>more`)).toBe(
        `${REPLY}<div>`
      )
      expect(removeQuotedHistory(`${REPLY}${ATTRIBUTION}<blockquotes>old</blockquotes>x`)).toBe(
        `${REPLY}<div>`
      )
    })

    it('takes history that is not wrapped in a quote out to the end', () => {
      const plain = '<div>old</div><blockquote>older</blockquote><div>footer</div>'
      expect(removeQuotedHistory(`${REPLY}${ATTRIBUTION}${plain}`)).toBe(`${REPLY}<div>`)
      const yahoo = `<div class="yahoo_quoted">${ATTRIBUTION}${plain}</div>`
      expect(removeQuotedHistory(`${REPLY}${yahoo}${ANSWER}`)).toBe(REPLY)
      const header = '<div id="divRplyFwdMsg">From: Sam</div>'
      expect(removeQuotedHistory(`${REPLY}${header}${QUOTE}<p>older text</p>`)).toBe(REPLY)
      const separator = '<p>-----Original Message-----</p>'
      expect(removeQuotedHistory(`${REPLY}${separator}${QUOTE}<p>older text</p>`)).toBe(
        `${REPLY}<p>`
      )
    })

    describe('history that is not wrapped in a quote, below a kept reply', () => {
      const OLDER = '<div>older text</div>'

      it.each([
        ['an outlook web header', '<div id="divRplyFwdMsg">From: Sam</div>', ''],
        [
          'an outlook divider and header',
          '<div style="border-top:solid #E1E1E1 1.0pt"><b>From:</b> Sam<br><b>Sent:</b> Monday</div>',
          '',
        ],
        ['a yahoo container', '<div class="yahoo_quoted">On Sun, Bob wrote:</div>', ''],
        ['an original message separator', '<div>-----Original Message-----</div>', '<div>'],
        ['an attribution line with no quote under it', '<div>On Sun, Bob wrote:</div>', '<div>'],
      ])('is taken out from %s on', (_name, marker, left) => {
        const below = `${ATTRIBUTION}${QUOTE}${ANSWER}`
        expect(removeQuotedHistory(`${below}${marker}${OLDER}`)).toBe(`${below}${left}`)
        const between = `${REPLY}${GMAIL_OPEN}${GMAIL_QUOTE}<div>One.</div>${GMAIL_QUOTE}<div>Two.</div></div>`
        expect(removeQuotedHistory(`${between}${marker}${OLDER}`)).toBe(`${between}${left}`)
        const onTop = `${REPLY}${APPLE_QUOTE}${FOOTER}`
        expect(removeQuotedHistory(`${onTop}${marker}${OLDER}`)).toBe(`${REPLY}${FOOTER}${left}`)
      })

      it('is left alone when its marker is inside a quote between two answers', () => {
        const quoted = '<blockquote><div id="divRplyFwdMsg">From: Sam</div>old</blockquote>'
        const html = `${REPLY}${ATTRIBUTION}${QUOTE}<p>One.</p>${quoted}<p>Two.</p>`
        expect(removeQuotedHistory(html)).toBe(html)
      })

      it('is not what a later attribution line with its own quote opens', () => {
        const html = `${ATTRIBUTION}${QUOTE}<p>One.</p><div>On Sun, Bob wrote:</div>${QUOTE}<p>Two.</p>`
        expect(removeQuotedHistory(html)).toBe(html)
      })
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
      `${attribution}${'<blockquote>old</blockquote>My answer.'.repeat(30_000)}`,
      `${attribution}${'<blockquote>old</blockquote>'.repeat(30_000)}mine<div>On Sun, Bob wrote:</div>x`,
      `${attribution}<blockquote>old</blockquote>mine${'<div id="divRplyFwdMsg"'.repeat(40_000)}`,
      `${attribution}<blockquote>old</blockquote>${'&#8203;&nbsp;<b></b>'.repeat(50_000)}`,
      '--- Original Message --- x'.repeat(40_000),
      `x---${' '.repeat(500_000)}Original Message${' '.repeat(500_000)}---x`,
      '-'.repeat(500_000) + 'Original Message---x'.repeat(25_000),
    ]
    const started = performance.now()
    for (const body of bodies) removeQuotedHistory(REPLY + body)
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
