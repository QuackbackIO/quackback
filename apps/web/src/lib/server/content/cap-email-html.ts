/**
 * Upper bound on how much of an incoming message's HTML is converted to rich
 * content.
 *
 * Conversion cost grows with the size of the markup, and the size of a
 * message is chosen by whoever sends it. So the converter reads a bounded
 * prefix: a message whose HTML is longer keeps the start of its body as rich
 * content and loses the rest. The plain-text part, when the message has one,
 * is not affected.
 *
 * What the limit counts is the HTML the conversion reads. A body over the
 * limit first has left out what is read from nowhere (comments, style and
 * script content, embedded `data:` images), so that a pasted screenshot or a
 * long style sheet ahead of the words does not push the words past the cut.
 * Only what is still too long is cut.
 *
 * The cut lands on a boundary the HTML parser reads cleanly: before a tag that
 * the limit would split, before a character reference that it would split, and
 * never between the two halves of a surrogate pair.
 */

import { withoutUnreadHtml } from './email-html-scan'

/** Longest HTML body converted, in UTF-16 code units (1 MB of ASCII markup). */
export const MAX_INBOUND_HTML_CHARS = 1024 * 1024

/**
 * How far back from the limit an opening `<` is looked for. A tag that starts
 * further back than this is cut where the limit falls: the parser drops an
 * unfinished tag, and stepping back without bound would let one long
 * unfinished tag empty the whole body.
 */
const TAG_LOOKBACK_CHARS = 4096

/** Longest character reference stepped back over, `&` included. */
const ENTITY_LOOKBACK_CHARS = 40

export interface CappedEmailHtml {
  html: string
  /** True when part of the readable HTML was cut off, so `html` is the start of the body only. */
  truncated: boolean
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

/** Is this the body of a character reference so far: `#`, letters, digits? */
function isEntityBodyChar(code: number): boolean {
  return (
    code === 0x23 ||
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a)
  )
}

/**
 * The index to cut at: at most `limit`, moved back to the start of a tag or
 * character reference that the limit would split.
 */
function safeCutIndex(html: string, limit: number): number {
  let cut = limit

  // Inside a tag: the nearest `<` behind the limit has no `>` after it.
  const floor = Math.max(0, cut - TAG_LOOKBACK_CHARS)
  for (let i = cut - 1; i >= floor; i--) {
    const code = html.charCodeAt(i)
    if (code === 0x3e) break
    if (code === 0x3c) {
      cut = i
      break
    }
  }

  // Inside a character reference: `&` followed only by reference characters.
  const entityFloor = Math.max(0, cut - ENTITY_LOOKBACK_CHARS)
  for (let i = cut - 1; i >= entityFloor; i--) {
    const code = html.charCodeAt(i)
    if (code === 0x26) {
      cut = i
      break
    }
    if (!isEntityBodyChar(code)) break
  }

  if (cut > 0 && isHighSurrogate(html.charCodeAt(cut - 1))) cut--
  return cut
}

/**
 * Bound an HTML body to `limit` code units. Shorter input is returned as is.
 * Longer input is returned without the parts no conversion reads, and cut
 * only when that is still longer than the limit.
 */
export function capEmailHtml(
  html: string,
  limit: number = MAX_INBOUND_HTML_CHARS
): CappedEmailHtml {
  if (html.length <= limit) return { html, truncated: false }
  // No further than the cut needs: a body can be many times the limit.
  const readable = withoutUnreadHtml(html, limit)
  if (readable.length <= limit) return { html: readable, truncated: false }
  return { html: readable.slice(0, safeCutIndex(readable, limit)), truncated: true }
}
