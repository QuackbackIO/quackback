/**
 * Where the trailing quoted history of an inbound email HTML body starts.
 *
 * Each marker below is the START of a run of quoted history as a mail client
 * writes it. A bare `<blockquote>` is not a marker: a quote the sender wrote
 * mid-reply must survive, so only quotes in attribution position or carrying a
 * client's own class or id count.
 *
 * What is removed depends on what the sender wrote around the quote. Losing
 * their words costs more than showing a quote, so:
 *
 * - Nothing of theirs after the quote: the history runs from the marker to the
 *   end of the body and all of it goes.
 * - Their text between two quote blocks (answers written between the quoted
 *   lines), or below the quote with nothing above it (a reply written at the
 *   bottom): the body is kept whole, quotes included.
 * - Their text above the quote and more text below it (a reply on top, then a
 *   footer or a last line): only the attribution and the quote go.
 *
 * Only a quote that a client wraps in a blockquote has an end to write after.
 * History a client writes as plain blocks (Outlook, Yahoo Mail) runs to the
 * end of the body wherever it starts, also below a kept reply.
 *
 * The tag markers are found by walking the markup one `>`-free stretch at a
 * time and reading each stretch a fixed number of times, so the time taken
 * stays proportional to the length of the body whatever it is made of. They
 * read the markup as text, not as parsed HTML: a tag opens at `<div` or
 * `<blockquote` in any letter case, the attribute may sit anywhere before the
 * next `>`, and a double-quoted value runs to the next `"`.
 */

// Gmail / Apple Mail attribution line: "On <date> <name> wrote:" that forms the
// whole text of its element (ends at a tag boundary). Tolerates an inline <a>
// mailto for the sender address (Apple/Gmail render the address linked).
// Mirrors extractReplyText's `^On .+ wrote:$` line rule, HTML-adapted.
const ATTRIBUTION_LINE = /(?<=>)\s*On\b(?:[^<]|<[^>]*>){2,400}?\bwrote:\s*(?=<|$)/i

// Gmail and Yahoo Mail quoted container or attribution wrapper: a class on a
// div or blockquote.
const QUOTE_TAG_OPEN = /<(?:div|blockquote)/i
const CLASS_ATTR = /\bclass="/gi
const QUOTE_CLASS = /\b(?:gmail_(?:quote|attr)|yahoo_quoted)\b/i
const GMAIL_CLASS = /^gmail_/i

// Outlook on the web reply/forward header block: `<div id="divRplyFwdMsg">`,
// quoted or not.
const DIV_OPEN = /<div/i
const REPLY_HEADER_ID = /\bid="?divRplyFwdMsg/gi

// Outlook message header on any tag (older Outlook on the web and some
// connectors): an id or class whose value contains the name.
const ID_OR_CLASS_ATTR = /\b(?:id|class)=/i
const ID_OR_CLASS_ATTR_AT_END = /\b(?:id|class)=$/i
const MESSAGE_HEADER_NAME = /OutlookMessageHeader/gi

// Outlook desktop divider div, but ONLY when the quoted From:/Sent: header
// block follows it within a bounded window. A bare `border-top: solid` div is
// far too common (signatures, content dividers, pasted formatting) to treat as
// a history boundary on its own. Requiring the adjacent Outlook header avoids
// silently deleting real reply content that merely contains a styled divider.
const STYLE_ATTR = /\bstyle="/gi
const BORDER_TOP = /border-top:/i
const SOLID = /solid/gi
// The header block counts when `From:` starts within this many steps of the
// divider tag and `Sent:` within the second number of steps of the end of
// `From:`. A step is one character of text or one whole tag.
const FROM_WITHIN_STEPS = 400
const SENT_WITHIN_STEPS = 200
const FROM_LABEL = /\bFrom:/iy
const SENT_LABEL = /\bSent:/iy
const LOWER_F = 0x66
const LOWER_S = 0x73

// Classic Outlook plaintext-in-HTML separator: dashes, "Original Message",
// dashes, alone on its line or in its element. The same words inside a
// sentence are the sender's own.
const ORIGINAL_MESSAGE = /Original Message/gi
const DASHES_AFTER = /\s*-{3,}/y
const WHITESPACE = /\s/
// What may sit between the separator and the edge of its line or element:
// spaces, tabs, a carriage return, and a space written as an entity.
const LINE_SPACE = /[ \t\r]/
const SPACE_ENTITIES = ['&nbsp;', '&#160;']

// The sender's own text around a quote: shown text outside every blockquote.
const BLOCKQUOTE_TAG = /<(\/?)blockquote(?![a-z0-9-])/iy
const BLOCKQUOTE_IN_WINDOW = /<(\/?)blockquote(?![a-z0-9-])/gi
// How far back from an attribution line the quote that holds it may open.
const QUOTE_OPEN_WINDOW = 2000
// Elements whose content is never shown.
const UNSHOWN_ELEMENT_OPEN = /<(style|script|title)(?![a-z0-9-])/iy
const UNSHOWN_ELEMENT_CLOSE: Record<string, RegExp> = {
  style: /<\/style/gi,
  script: /<\/script/gi,
  title: /<\/title/gi,
}
// A client's own signature block. What follows it is not the reply.
const SIGNATURE_BLOCK =
  /gmail_signature|moz-signature|protonmail_signature|ms-outlook-mobile-signature|AppleMailSignature/i
// The "-- " line that opens a signature.
const SIGNATURE_DELIMITER = /^--(?:[ \t\r]*\n|$)/
// A character written as a reference: by number, or one of the named spaces
// and marks that show nothing.
const CHARACTER_REFERENCE =
  /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(nbsp|ensp|emsp|thinsp|zwnj|zwj|shy|lrm|rlm));?/gi
// Spaces of every width, and characters with no width.
const UNSEEN_CHARACTERS = /[\s\u00ad\u200b-\u200f\u2060]/g

/** A stretch of the body to remove, from `start` up to `end`. */
export interface QuotedHistoryRange {
  start: number
  end: number
}

/**
 * The stretches of quoted history in `html`, in order. Empty when the body has
 * no marker, or when it is kept whole because the sender's reply is written
 * below or between the quotes.
 */
export function findQuotedHistory(html: string): QuotedHistoryRange[] {
  const attribution = ATTRIBUTION_LINE.exec(html)
  const attributionStart = attribution?.index ?? -1
  const tag = findQuoteTag(html, false)
  const start = earliest(earliest(attributionStart, tag.index), findOriginalMessageSeparator(html))
  if (start < 0) return []
  const toTheEnd = [{ start, end: html.length }]

  let quote: QuoteScan
  if (attribution && start === attributionStart) {
    // An attribution line: the quote is the blockquote that follows the line,
    // or the one the line is inside of.
    quote = scanQuote(html, start + attribution[0].length, true)
  } else if (start === tag.index && !tag.runsToEnd) {
    // A Gmail container: its attribution is text of its own, and the quote is
    // the blockquote after it.
    quote = scanQuote(html, start, false)
  } else {
    return toTheEnd
  }
  if (quote.replyStart < 0 || quote.plainHistory) return toTheEnd

  const quoteOpen = quote.holdsMarker ? enclosingQuoteOpen(html, start) : start
  const ranges: QuotedHistoryRange[] = []
  if (!quote.replyBetweenQuotes && hasShownText(html, 0, quoteOpen < 0 ? start : quoteOpen)) {
    // A reply on top with more text under the quote. Without the tag that
    // opens the quote there is no telling where to cut it out.
    if (quoteOpen < 0) return toTheEnd
    ranges.push({ start: quoteOpen, end: quote.end })
  }
  const plainHistory = findPlainHistoryAfter(html, quote)
  if (plainHistory >= 0) ranges.push({ start: plainHistory, end: html.length })
  return ranges
}

/** Where the first stretch of quoted history starts in `html`, or -1 when nothing is removed. */
export function findQuotedHistoryStart(html: string): number {
  return findQuotedHistory(html)[0]?.start ?? -1
}

/**
 * `html` without its quoted history. Cutting can leave a tag unclosed or
 * closed twice; the sanitizer that reads the result re-balances it.
 */
export function removeQuotedHistory(html: string): string {
  let kept = ''
  let pos = 0
  for (const range of findQuotedHistory(html)) {
    kept += html.slice(pos, range.start)
    pos = range.end
  }
  return pos === 0 ? html : kept + html.slice(pos)
}

/** The smaller of two indexes, where -1 means none. */
function earliest(a: number, b: number): number {
  if (a < 0) return b
  if (b < 0) return a
  return Math.min(a, b)
}

interface MarkupVisitor {
  /** A stretch of text between tags. Return true to stop the walk. */
  text(start: number, end: number): boolean | void
  /** A tag, from its `<` at `open` to its `>` at `close`. Return true to stop the walk. */
  tag(open: number, close: number): boolean | void
}

/**
 * Walks `html` from `from` up to `to` one text stretch and one tag at a time,
 * reading the markup as text. Comments and the content of style, script and
 * title are passed over. The walk ends at a comment, tag or such an element
 * that never ends: nothing after it is shown. Every character is read a fixed
 * number of times.
 */
function walkMarkup(html: string, from: number, to: number, visitor: MarkupVisitor): void {
  let pos = from
  while (pos < to) {
    const next = html.indexOf('<', pos)
    const open = next < 0 || next >= to ? -1 : next
    const textEnd = open < 0 ? to : open
    if (textEnd > pos && visitor.text(pos, textEnd)) return
    if (open < 0) return

    if (html.startsWith('<!--', open)) {
      const commentEnd = html.indexOf('-->', open + 4)
      if (commentEnd < 0) return
      pos = commentEnd + 3
      continue
    }
    const close = html.indexOf('>', open + 1)
    if (close < 0 || close >= to) return
    pos = close + 1
    if (visitor.tag(open, close)) return

    UNSHOWN_ELEMENT_OPEN.lastIndex = open
    const unshown = UNSHOWN_ELEMENT_OPEN.exec(html)
    if (unshown) {
      const closing = UNSHOWN_ELEMENT_CLOSE[unshown[1].toLowerCase()]
      closing.lastIndex = pos
      const end = closing.exec(html)
      if (!end) return
      pos = end.index
    }
  }
}

/** The text of `html` from `start` up to `end` as a reader sees it: no spaces around it, nothing unseen. */
function shownText(html: string, start: number, end: number): string {
  return html
    .slice(start, end)
    .replace(CHARACTER_REFERENCE, (reference, decimal, hex, name) => {
      if (name) return ' '
      const code = decimal ? Number(decimal) : parseInt(hex, 16)
      return code <= 0x10ffff ? String.fromCodePoint(code) : reference
    })
    .replace(UNSEEN_CHARACTERS, ' ')
    .trim()
}

/** Is any text shown in `html` from `from` up to `to`? */
function hasShownText(html: string, from: number, to: number): boolean {
  let shown = false
  walkMarkup(html, from, to, {
    text: (start, end) => (shown = shownText(html, start, end) !== ''),
    tag: () => false,
  })
  return shown
}

/** What follows a quote marker: the quote blocks and the sender's own text around them. */
interface QuoteScan {
  /** Every blockquote outside all others, as a start and an end index, in order. */
  blocks: Array<[number, number]>
  /** End of the last quote block before the sender's own text, or -1 when no block closes. */
  end: number
  /** Where the sender's own text after the quote starts, or -1. */
  replyStart: number
  /** Does a quote block follow the sender's own text? */
  replyBetweenQuotes: boolean
  /** Is the history not wrapped in a blockquote at all? */
  plainHistory: boolean
  /** Is the marker inside the quote, as in Apple Mail? */
  holdsMarker: boolean
}

/**
 * Reads the body from `from` on, once. The sender's own text is shown text
 * outside every blockquote after a blockquote has closed. Nothing from a
 * signature on is their reply.
 *
 * A closing tag with no opening tag after `from` closes a quote that `from` is
 * inside of, so whatever came before it was quoted and is forgotten. With
 * `quoteComesFirst`, text ahead of the first blockquote tag means the history
 * is not wrapped in a blockquote, unless such a closing tag shows that the
 * text was inside one.
 */
function scanQuote(html: string, from: number, quoteComesFirst: boolean): QuoteScan {
  const scan: QuoteScan = {
    blocks: [],
    end: -1,
    replyStart: -1,
    replyBetweenQuotes: false,
    plainHistory: false,
    holdsMarker: false,
  }
  let depth = 0
  let blockStart = -1
  let quoteSeen = false
  let signature = false
  walkMarkup(html, from, html.length, {
    text(start, end) {
      if (depth > 0 || signature) return
      if (scan.end < 0) {
        if (quoteComesFirst && !quoteSeen && !scan.plainHistory) {
          scan.plainHistory = shownText(html, start, end) !== ''
        }
        return
      }
      const text = shownText(html, start, end)
      if (SIGNATURE_DELIMITER.test(text)) signature = true
      else if (text !== '' && scan.replyStart < 0) scan.replyStart = start
    },
    tag(open, close) {
      BLOCKQUOTE_TAG.lastIndex = open
      const blockquote = BLOCKQUOTE_TAG.exec(html)
      if (!blockquote) {
        const outsideQuotes = depth === 0 && scan.end >= 0 && !signature
        if (outsideQuotes && SIGNATURE_BLOCK.test(html.slice(open, close))) signature = true
        return
      }
      quoteSeen = true
      if (blockquote[1] === '') {
        if (depth === 0) {
          blockStart = open
          if (scan.replyStart >= 0 && !signature) scan.replyBetweenQuotes = true
        }
        depth++
      } else if (depth > 0) {
        depth--
        if (depth > 0) return
        scan.blocks.push([blockStart, close + 1])
        if (scan.replyStart < 0) scan.end = close + 1
      } else {
        scan.blocks = [[from, close + 1]]
        scan.end = close + 1
        scan.replyStart = -1
        scan.replyBetweenQuotes = false
        scan.plainHistory = false
        scan.holdsMarker = true
        signature = false
      }
    },
  })
  // A quote that never closes holds the rest of the body.
  if (depth > 0) scan.blocks.push([blockStart, html.length])
  return scan
}

/**
 * Index of the blockquote tag that is still open at `before`, or -1 when it
 * opened further back than the window. Quotes that open and close inside the
 * window are not it.
 */
function enclosingQuoteOpen(html: string, before: number): number {
  const windowStart = Math.max(0, before - QUOTE_OPEN_WINDOW)
  const window = html.slice(windowStart, before)
  const open: number[] = []
  BLOCKQUOTE_IN_WINDOW.lastIndex = 0
  for (let tag = BLOCKQUOTE_IN_WINDOW.exec(window); tag; tag = BLOCKQUOTE_IN_WINDOW.exec(window)) {
    if (tag[1] === '') open.push(windowStart + tag.index)
    else open.pop()
  }
  return open.at(-1) ?? -1
}

/**
 * Where history that runs to the end of the body starts after the quote, or
 * -1: an Outlook header, a Yahoo Mail container, an Original Message
 * separator, or an attribution line over history that is not in a blockquote.
 * Only outside the quote blocks, whose content is blanked out before the
 * search, so a marker inside a quote between two answers cuts nothing.
 */
function findPlainHistoryAfter(html: string, quote: QuoteScan): number {
  const from = quote.end
  const parts: string[] = []
  let pos = from
  for (const [start, end] of quote.blocks) {
    if (start < pos) continue
    parts.push(html.slice(pos, start), ' '.repeat(end - start))
    pos = end
  }
  parts.push(html.slice(pos))
  const outside = parts.join('')

  const found = earliest(
    earliest(findQuoteTag(outside, true).index, findOriginalMessageSeparator(outside)),
    findPlainAttribution(outside, quote.blocks, from)
  )
  return found < 0 ? -1 : from + found
}

/**
 * Index in `outside` of its first attribution line when shown text follows the
 * line with no quote block in between, or -1. `outside` is the body from
 * `offset` on with the quote `blocks` blanked out.
 */
function findPlainAttribution(
  outside: string,
  blocks: Array<[number, number]>,
  offset: number
): number {
  const attribution = ATTRIBUTION_LINE.exec(outside)
  if (!attribution) return -1
  const lineEnd = attribution.index + attribution[0].length
  let textStart = -1
  walkMarkup(outside, lineEnd, outside.length, {
    text(start, end) {
      if (shownText(outside, start, end) === '') return false
      textStart = start
      return true
    },
    tag: () => false,
  })
  if (textStart < 0) return -1
  const quoteBetween = blocks.some(
    ([start]) => start - offset >= lineEnd && start - offset < textStart
  )
  return quoteBetween ? -1 : attribution.index
}

/**
 * A tag marker: where it opens, and whether the history under it runs to the
 * end of the body. That is so for an Outlook header and a Yahoo Mail container,
 * which write the history as plain blocks, and not for a Gmail container.
 */
interface TagMarker {
  index: number
  runsToEnd: boolean
}

const NO_TAG_MARKER: TagMarker = { index: -1, runsToEnd: true }

/** Earliest tag marker, or one with index -1. With `runsToEndOnly`, a Gmail container is not a marker. */
function findQuoteTag(html: string, runsToEndOnly: boolean): TagMarker {
  const lastClose = html.lastIndexOf('>')
  let start = 0
  while (start < lastClose) {
    const close = html.indexOf('>', start)
    const stretch = html.slice(start, close)
    const marker = quoteTagInStretch(html, stretch, start, close, lastClose, runsToEndOnly)
    if (marker.index >= 0) return { index: start + marker.index, runsToEnd: marker.runsToEnd }
    start = close + 1
  }
  return NO_TAG_MARKER
}

/**
 * The earliest tag marker that opens inside `stretch`, the `>`-free text of
 * `html` from `start` up to the `>` at `close`, by its offset in the stretch.
 */
function quoteTagInStretch(
  html: string,
  stretch: string,
  start: number,
  close: number,
  lastClose: number,
  runsToEndOnly: boolean
): TagMarker {
  const firstTag = stretch.indexOf('<')
  if (firstTag < 0) return NO_TAG_MARKER
  // No marker opens before the first `<`, so a hit there is the earliest.
  if (hasMessageHeaderAttr(stretch.slice(firstTag + 1))) return { index: firstTag, runsToEnd: true }

  const quoteTag = QUOTE_TAG_OPEN.exec(stretch)
  if (!quoteTag) return NO_TAG_MARKER
  const afterTag = quoteTag.index + quoteTag[0].length
  const quoteClass = quoteClassIn(html, stretch, start, afterTag, lastClose)
  const runsToEnd = quoteClass !== null && !GMAIL_CLASS.test(quoteClass)
  if (quoteClass && (runsToEnd || !runsToEndOnly)) return { index: quoteTag.index, runsToEnd }

  const div = quoteTag[0].length === 4 ? quoteTag : DIV_OPEN.exec(stretch)
  if (!div) return NO_TAG_MARKER
  const afterDiv = div.index + 4
  REPLY_HEADER_ID.lastIndex = afterDiv
  if (REPLY_HEADER_ID.test(stretch)) return { index: div.index, runsToEnd: true }
  if (hasDividerStyle(html, stretch, start, afterDiv, close, lastClose)) {
    return { index: div.index, runsToEnd: true }
  }
  return NO_TAG_MARKER
}

/**
 * Does the text after a `<` hold an id or class attribute whose value contains
 * the Outlook message header name? The value starts after `=` and one optional
 * `"`, and ends at the next `"`.
 */
function hasMessageHeaderAttr(tag: string): boolean {
  // Read one `"`-free run at a time. A run that follows `id="` or `class="` is
  // all value; otherwise the value starts after the first attribute in the run.
  let followsAttr = false
  for (const run of tag.split('"')) {
    let valueStart = 0
    if (!followsAttr) {
      const attr = ID_OR_CLASS_ATTR.exec(run)
      valueStart = attr ? attr.index + attr[0].length : -1
    }
    if (valueStart >= 0) {
      MESSAGE_HEADER_NAME.lastIndex = valueStart
      if (MESSAGE_HEADER_NAME.test(run)) return true
    }
    followsAttr = ID_OR_CLASS_ATTR_AT_END.test(run)
  }
  return false
}

/**
 * The double-quoted value that opens at `valueStart` in `html`, when its
 * closing `"` exists and a `>` follows it. A value may run past a `>`. No two
 * values overlap, so reading each one keeps the scan proportional to the body.
 */
function quotedValue(
  html: string,
  valueStart: number,
  lastClose: number
): { value: string; end: number } | null {
  const end = html.indexOf('"', valueStart)
  if (end < 0 || end > lastClose) return null
  return { value: html.slice(valueStart, end), end }
}

/** The quote container class that a class attribute from `from` on in the stretch names, or null. */
function quoteClassIn(
  html: string,
  stretch: string,
  start: number,
  from: number,
  lastClose: number
): string | null {
  CLASS_ATTR.lastIndex = from
  while (CLASS_ATTR.test(stretch)) {
    const quoted = quotedValue(html, start + CLASS_ATTR.lastIndex, lastClose)
    if (!quoted) return null
    const quoteClass = QUOTE_CLASS.exec(quoted.value)
    if (quoteClass) return quoteClass[0]
  }
  return null
}

/**
 * Is there a style attribute from `from` on in the stretch with a solid top
 * border, on a tag that the Outlook From:/Sent: header block follows?
 */
function hasDividerStyle(
  html: string,
  stretch: string,
  start: number,
  from: number,
  close: number,
  lastClose: number
): boolean {
  let checkedTagEnd = -1
  STYLE_ATTR.lastIndex = from
  while (STYLE_ATTR.test(stretch)) {
    const quoted = quotedValue(html, start + STYLE_ATTR.lastIndex, lastClose)
    if (!quoted) return false
    const border = BORDER_TOP.exec(quoted.value)
    if (!border) continue
    SOLID.lastIndex = border.index + border[0].length
    if (!SOLID.test(quoted.value)) continue
    // The tag ends at the first `>` after the value. Every value that closes
    // inside the stretch shares the stretch's own `>`, so check each end once.
    const tagEnd = quoted.end < close ? close : html.indexOf('>', quoted.end)
    if (tagEnd === checkedTagEnd) continue
    checkedTagEnd = tagEnd
    if (messageHeaderFollows(html, tagEnd + 1, lastClose)) return true
  }
  return false
}

/**
 * Does the Outlook From:/Sent: header block follow `from`, within the step
 * windows above? Walks at most a fixed number of steps.
 */
function messageHeaderFollows(html: string, from: number, lastClose: number): boolean {
  // Step count at which the latest `From:` started, or -1 before the first.
  let fromStep = -1
  let pos = from
  for (let step = 0; pos < html.length; step++) {
    const sentAllowed = fromStep >= 0 && step <= fromStep + 5 + SENT_WITHIN_STEPS
    if (step > FROM_WITHIN_STEPS && !sentAllowed) return false
    const letter = html.charCodeAt(pos) | 0x20
    if (letter === LOWER_S && sentAllowed) {
      SENT_LABEL.lastIndex = pos
      if (SENT_LABEL.test(html)) return true
    } else if (letter === LOWER_F && step <= FROM_WITHIN_STEPS) {
      FROM_LABEL.lastIndex = pos
      if (FROM_LABEL.test(html)) fromStep = step
    }
    if (html[pos] !== '<') {
      pos++
    } else if (pos < lastClose) {
      pos = html.indexOf('>', pos) + 1
    } else {
      // An unfinished tag: nothing after it can be reached.
      return false
    }
  }
  return false
}

/**
 * Start of the dash run that opens the earliest "--- Original Message ---"
 * separator standing alone on its line or in its element, or -1.
 */
function findOriginalMessageSeparator(html: string): number {
  ORIGINAL_MESSAGE.lastIndex = 0
  for (let phrase = ORIGINAL_MESSAGE.exec(html); phrase; phrase = ORIGINAL_MESSAGE.exec(html)) {
    DASHES_AFTER.lastIndex = ORIGINAL_MESSAGE.lastIndex
    if (!DASHES_AFTER.test(html)) continue
    const lineEnd = skipLineSpace(html, DASHES_AFTER.lastIndex, 1)
    if (lineEnd < html.length && html[lineEnd] !== '<' && html[lineEnd] !== '\n') continue
    let dashesEnd = phrase.index
    while (dashesEnd > 0 && WHITESPACE.test(html[dashesEnd - 1])) dashesEnd--
    let dashesStart = dashesEnd
    while (dashesStart > 0 && html[dashesStart - 1] === '-') dashesStart--
    if (dashesEnd - dashesStart < 3) continue
    const lineStart = skipLineSpace(html, dashesStart, -1)
    if (lineStart === 0 || html[lineStart - 1] === '>' || html[lineStart - 1] === '\n') {
      return dashesStart
    }
  }
  return -1
}

/**
 * The index reached from `from` by stepping over line space: forwards when
 * `direction` is 1, backwards when it is -1.
 */
function skipLineSpace(html: string, from: number, direction: 1 | -1): number {
  let pos = from
  for (;;) {
    const next = direction === 1 ? pos : pos - 1
    if (next >= 0 && next < html.length && LINE_SPACE.test(html[next])) {
      pos += direction
      continue
    }
    const entity = SPACE_ENTITIES.find((name) =>
      direction === 1 ? html.startsWith(name, pos) : html.endsWith(name, pos)
    )
    if (!entity) return pos
    pos += direction * entity.length
  }
}
