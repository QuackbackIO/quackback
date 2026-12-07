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

    it('ignores a top border that is not solid, or a solid border that is not on top', () => {
      const dotted = '<div style="border-top:dotted 1pt">From: Sam Sent: Monday</div>'
      const bottom = '<div style="border:solid;border-top:none">From: Sam Sent: Monday</div>'
      const reversed = '<div style="color:solid;border-top:">From: Sam Sent: Monday</div>'
      expect(findQuotedHistoryStart(REPLY + dotted)).toBe(-1)
      expect(findQuotedHistoryStart(REPLY + reversed)).toBe(-1)
      // "solid" anywhere after "border-top:" in the value counts.
      expect(findQuotedHistoryStart(REPLY + bottom)).toBe(-1)
      expect(
        findQuotedHistoryStart(
          `${REPLY}<div style="border-top:none;border-bottom:solid">From: Sam Sent: Mon</div>`
        )
      ).toBe(REPLY.length)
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
