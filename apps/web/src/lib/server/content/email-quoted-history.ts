/**
 * Where the trailing quoted history of an inbound email HTML body starts.
 *
 * Each marker below is the START of a run of quoted history as a mail client
 * writes it. A bare `<blockquote>` is not a marker: a quote the sender wrote
 * mid-reply must survive, so only quotes in attribution position or carrying a
 * client's own class or id count.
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
// dashes.
const ORIGINAL_MESSAGE = /Original Message/gi
const DASHES_AFTER = /\s*-{3}/y
const WHITESPACE = /\s/

/**
 * Index of the earliest quoted-history marker in `html`, or -1 when it has
 * none.
 */
export function findQuotedHistoryStart(html: string): number {
  const found = [
    ATTRIBUTION_LINE.exec(html)?.index ?? -1,
    findQuoteTag(html),
    findOriginalMessageSeparator(html),
  ].filter((index) => index >= 0)
  return found.length > 0 ? Math.min(...found) : -1
}

/** Earliest tag marker, or -1. */
function findQuoteTag(html: string): number {
  const lastClose = html.lastIndexOf('>')
  let start = 0
  while (start < lastClose) {
    const close = html.indexOf('>', start)
    const stretch = html.slice(start, close)
    const offset = quoteTagInStretch(html, stretch, start, close, lastClose)
    if (offset >= 0) return start + offset
    start = close + 1
  }
  return -1
}

/**
 * Offset of the earliest tag marker that opens inside `stretch`, the `>`-free
 * text of `html` from `start` up to the `>` at `close`. Or -1.
 */
function quoteTagInStretch(
  html: string,
  stretch: string,
  start: number,
  close: number,
  lastClose: number
): number {
  const firstTag = stretch.indexOf('<')
  if (firstTag < 0) return -1
  // No marker opens before the first `<`, so a hit there is the earliest.
  if (hasMessageHeaderAttr(stretch.slice(firstTag + 1))) return firstTag

  const quoteTag = QUOTE_TAG_OPEN.exec(stretch)
  if (!quoteTag) return -1
  if (hasQuoteClass(html, stretch, start, quoteTag.index + quoteTag[0].length, lastClose)) {
    return quoteTag.index
  }

  const div = quoteTag[0].length === 4 ? quoteTag : DIV_OPEN.exec(stretch)
  if (!div) return -1
  const afterDiv = div.index + 4
  REPLY_HEADER_ID.lastIndex = afterDiv
  if (REPLY_HEADER_ID.test(stretch)) return div.index
  if (hasDividerStyle(html, stretch, start, afterDiv, close, lastClose)) return div.index
  return -1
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

/** Is there a class attribute from `from` on in the stretch that names a quote container? */
function hasQuoteClass(
  html: string,
  stretch: string,
  start: number,
  from: number,
  lastClose: number
): boolean {
  CLASS_ATTR.lastIndex = from
  while (CLASS_ATTR.test(stretch)) {
    const quoted = quotedValue(html, start + CLASS_ATTR.lastIndex, lastClose)
    if (!quoted) return false
    if (QUOTE_CLASS.test(quoted.value)) return true
  }
  return false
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

/** Start of the dash run that opens the earliest "--- Original Message ---" separator, or -1. */
function findOriginalMessageSeparator(html: string): number {
  ORIGINAL_MESSAGE.lastIndex = 0
  for (let phrase = ORIGINAL_MESSAGE.exec(html); phrase; phrase = ORIGINAL_MESSAGE.exec(html)) {
    DASHES_AFTER.lastIndex = ORIGINAL_MESSAGE.lastIndex
    if (!DASHES_AFTER.test(html)) continue
    let dashesEnd = phrase.index
    while (dashesEnd > 0 && WHITESPACE.test(html[dashesEnd - 1])) dashesEnd--
    let dashesStart = dashesEnd
    while (dashesStart > 0 && html[dashesStart - 1] === '-') dashesStart--
    if (dashesEnd - dashesStart >= 3) return dashesStart
  }
  return -1
}
