/**
 * Where the trailing quoted history of an inbound email HTML body starts.
 *
 * Each marker below is the START of a run of quoted history as a mail client
 * writes it. A bare `<blockquote>` is not a marker: a quote the sender wrote
 * mid-reply must survive, so only quotes in attribution position or carrying a
 * client's own class or id count.
 *
 * History is trailing only when nothing the sender wrote comes after it. A
 * reply written below the quote, or between the quoted lines, has the sender's
 * own text after a quote block closes; such a body has no trailing history and
 * is kept whole, quotes included. Showing a quote costs less than losing the
 * reply. Only a quote that a client wraps in a blockquote has an end to write
 * after: history a client writes as plain blocks (Outlook, Yahoo Mail) runs to
 * the end of the body.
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

// A reply below or between the quotes: text outside every blockquote, after a
// blockquote has closed.
const BLOCKQUOTE_TAG = /<(\/?)blockquote(?![a-z0-9-])/iy
const UNSHOWN_ELEMENT_OPEN = /<(style|script)(?![a-z0-9-])/iy
const STYLE_CLOSE = /<\/style/gi
const SCRIPT_CLOSE = /<\/script/gi
// A client's own signature block. What follows it is not the reply.
const SIGNATURE_CLASS = /gmail_signature|moz-signature/i
// The "-- " line that opens a signature.
const SIGNATURE_DELIMITER = /^--(?:[ \t\r]*\n|$)/
// Spaces written as entities, and characters with no width.
const UNSEEN_TEXT = /&(?:nbsp|#160|#xa0|zwnj|zwj|#8203|#x200b);|[\u200b-\u200d]/gi

/**
 * Index of the earliest quoted-history marker in `html`, or -1 when it has
 * none, or when the sender's reply continues after the quote that the earliest
 * marker opens.
 */
export function findQuotedHistoryStart(html: string): number {
  const attribution = ATTRIBUTION_LINE.exec(html)
  const attributionStart = attribution?.index ?? -1
  const tag = findQuoteTag(html)
  const start = earliest(earliest(attributionStart, tag.index), findOriginalMessageSeparator(html))
  if (start < 0) return -1

  // An attribution line: the quote is the blockquote that follows the line, or
  // the one the line is inside of.
  if (attribution && start === attributionStart) {
    return replyFollowsQuote(html, start + attribution[0].length, true) ? -1 : start
  }
  // A Gmail container: its attribution is text of its own, and the quote is
  // the blockquote after it.
  if (start === tag.index && !tag.runsToEnd)
    return replyFollowsQuote(html, start, false) ? -1 : start
  return start
}

/** The smaller of two indexes, where -1 means none. */
function earliest(a: number, b: number): number {
  if (a < 0) return b
  if (b < 0) return a
  return Math.min(a, b)
}

/**
 * Does text of the sender's own follow the quote that starts at `from`? That
 * is text outside every blockquote once a blockquote has closed. One pass over
 * the rest of the body.
 *
 * A closing tag with no opening tag after `from` closes a quote that `from` is
 * inside of, so whatever came before it was quoted and is forgotten. With
 * `quoteComesFirst`, text ahead of the first blockquote tag means the history
 * is not wrapped in a blockquote at all, unless such a closing tag shows that
 * the text was inside one: nothing after plain history counts as a reply.
 *
 * Spaces, comments, style and script are not text, and nothing after a
 * signature is a reply.
 */
function replyFollowsQuote(html: string, from: number, quoteComesFirst: boolean): boolean {
  let depth = 0
  let quoteSeen = false
  let quoteClosed = false
  let plainHistory = false
  let signature = false
  let reply = false
  let pos = from
  while (pos < html.length) {
    const open = html.indexOf('<', pos)
    const textEnd = open < 0 ? html.length : open
    const outsideQuotes = depth === 0 && !signature && !reply
    if (outsideQuotes && textEnd > pos && (quoteClosed || (quoteComesFirst && !quoteSeen))) {
      const text = html.slice(pos, textEnd).replace(UNSEEN_TEXT, ' ').trim()
      if (!quoteClosed) plainHistory ||= text !== ''
      else if (SIGNATURE_DELIMITER.test(text)) signature = true
      else if (text !== '') reply = true
    }
    if (open < 0) break

    if (html.startsWith('<!--', open)) {
      const commentEnd = html.indexOf('-->', open + 4)
      if (commentEnd < 0) break
      pos = commentEnd + 3
      continue
    }
    const close = html.indexOf('>', open + 1)
    if (close < 0) break
    pos = close + 1

    BLOCKQUOTE_TAG.lastIndex = open
    const blockquote = BLOCKQUOTE_TAG.exec(html)
    if (blockquote) {
      quoteSeen = true
      if (blockquote[1] === '') {
        depth++
      } else if (depth > 0) {
        depth--
        quoteClosed = true
      } else {
        quoteClosed = true
        plainHistory = false
        signature = false
        reply = false
      }
      continue
    }
    if (outsideQuotes && quoteClosed && SIGNATURE_CLASS.test(html.slice(open, close))) {
      signature = true
    }

    UNSHOWN_ELEMENT_OPEN.lastIndex = open
    const unshown = UNSHOWN_ELEMENT_OPEN.exec(html)
    if (unshown) {
      const closing = unshown[1].toLowerCase() === 'style' ? STYLE_CLOSE : SCRIPT_CLOSE
      closing.lastIndex = pos
      const end = closing.exec(html)
      // An element that never ends hides the rest of the body.
      if (!end) break
      pos = end.index
    }
  }
  return reply && !plainHistory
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

/** Earliest tag marker, or one with index -1. */
function findQuoteTag(html: string): TagMarker {
  const lastClose = html.lastIndexOf('>')
  let start = 0
  while (start < lastClose) {
    const close = html.indexOf('>', start)
    const stretch = html.slice(start, close)
    const marker = quoteTagInStretch(html, stretch, start, close, lastClose)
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
  lastClose: number
): TagMarker {
  const firstTag = stretch.indexOf('<')
  if (firstTag < 0) return NO_TAG_MARKER
  // No marker opens before the first `<`, so a hit there is the earliest.
  if (hasMessageHeaderAttr(stretch.slice(firstTag + 1))) return { index: firstTag, runsToEnd: true }

  const quoteTag = QUOTE_TAG_OPEN.exec(stretch)
  if (!quoteTag) return NO_TAG_MARKER
  const quoteClass = quoteClassIn(
    html,
    stretch,
    start,
    quoteTag.index + quoteTag[0].length,
    lastClose
  )
  if (quoteClass) return { index: quoteTag.index, runsToEnd: !GMAIL_CLASS.test(quoteClass) }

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
