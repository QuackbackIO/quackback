/**
 * Inbound email HTML -> TipTap contentJson (+ a plaintext mirror).
 *
 * The richest layer of the inbound email pipeline: it turns an HTML mail body
 * into the same `contentJson` shape a widget/agent rich message stores, so an
 * emailed reply keeps its bold/lists/links/images instead of being flattened to
 * plain text. Pipeline, in order:
 *
 *   1. QUOTE-TRIM (HTML level) — drop trailing quoted history *before* anything
 *      else, mirroring the text-level `extractReplyText` heuristics but on the
 *      markup. Conservative: cut at the first confidently-recognized history
 *      marker (Gmail/Apple attribution line, `gmail_quote`/`gmail_attr`
 *      container, Outlook reply-header / border-top divider, `Original Message`
 *      separator) and keep everything before it; when no marker is found, keep
 *      the whole body. A blockquote the sender wrote mid-reply is NEVER cut on
 *      its own — only in attribution/trailing position.
 *      Nothing the sender wrote may be lost to the cut: a reply written
 *      below the quote or between the quoted lines is kept whole, with the
 *      quotes as quotes, and under a reply written on top only the attribution
 *      and the quote go when more text follows them (see
 *      `./email-quoted-history.ts`).
 *   2. LINE-BOUNDARY pre-pass — the layer-1 sanitizer unwraps `div`/table cells
 *      with NO separator (see `./sanitize-email-html.ts`), so Gmail's
 *      one-div-per-line reply style would collapse to "foobar". Inject explicit
 *      `<br>`/space boundaries here, before sanitizing, so line structure
 *      survives.
 *   3. `sanitizeEmailHtml` -> `emailHtmlToDoc` -> `sanitizeTiptapContent`. The
 *      sanitized HTML is read once, each tag becoming a document node or a
 *      mark (`./email-html-to-doc.ts`). Nothing is parsed as markdown, so the
 *      characters markdown gives a meaning are read as the characters they
 *      are, and the time and memory a message takes follow its length alone. The final tiptap
 *      sanitize is defense-in-depth: the HTML is untrusted, so the resulting
 *      tree is re-checked. This runs the DEFAULT (permissive) sanitize; the
 *      strict, image-origin-restricting pass happens later at insert time
 *      (`sendVisitorMessage`). Running the permissive pass here keeps this
 *      module's output safe on its own regardless of caller.
 *   4. `text` = the plaintext mirror of the resulting doc, with the lines of a
 *      quote block after "> ".
 *   5. The document is measured before it is returned, and so before anything
 *      serialises it. One that would take more than `MAX_INBOUND_DOC_BYTES` to
 *      store, or that holds a character the database refuses, is replaced by
 *      the message's text as plain paragraphs. When those are over the bound
 *      as well, the message has its text and no document.
 *
 * HTML longer than `MAX_INBOUND_HTML_CHARS` is converted from its start, and
 * the result says so with `cut`. No words are added to the message for it.
 *
 * NOTE for the MIME-attachment task (rehosting `cid:` inline images): the final
 * `sanitizeTiptapContent` clears any non-http(s)/data image src to '' (a `cid:`
 * src is not a fetchable scheme), so by the time an image node reaches this
 * module's OUTPUT its `cid:` reference is already gone. The node itself is still
 * present (shape preserved), but to map it back to a MIME part the cid rewrite
 * must happen on the HTML *before* it reaches `sanitizeTiptapContent` — i.e.
 * rewrite `cid:` -> rehosted https URL on the raw HTML string prior to calling
 * `emailHtmlToContent`, so the https src survives the sanitize and lands on the
 * node.
 */

import { capEmailHtml } from './cap-email-html'
import { removeQuotedHistory } from './email-quoted-history'
import {
  EmailHtmlTooDeepError,
  MAX_INBOUND_HTML_DEPTH,
  sanitizeEmailHtml,
} from './sanitize-email-html'
import { emailHtmlAsBlocks, plainBlocksText, storableText } from './email-html-scan'
import { measureJson } from './json-bytes'
import { emailHtmlToDoc, plainBlocksAsDoc } from './email-html-to-doc'
import { tiptapJsonToText } from '@/lib/server/markdown-tiptap'
import {
  markEmailDocument,
  sanitizeTiptapContent,
  tiptapContentFitsLimits,
} from '@/lib/server/sanitize-tiptap'
import type { TiptapContent } from '@/lib/server/db'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'email-html-to-content' })

export interface EmailHtmlToContentResult {
  /** Plaintext mirror of `contentJson` (FTS/preview/transcript source). */
  text: string
  /** Rich doc, or null when the HTML carried no usable content. */
  contentJson: TiptapContent | null
  /**
   * Set, and true, only when the HTML was longer than is converted, so the
   * result is the start of the body. Nothing in `text` or `contentJson` says
   * so: the caller marks the message, and the inbox words it for its reader.
   */
  cut?: true
}

/**
 * The most a stored document takes as JSON, in bytes. A document repeats what
 * its marks hold on every run of text that carries them, so its size is not
 * bounded by the size of the HTML it came from; this is the bound.
 *
 * It is four times the longest body converted (`MAX_INBOUND_HTML_CHARS`). A
 * character takes at most three bytes for each UTF-16 unit of it, so the
 * longest body in any script fits with its formatting. What does not fit is
 * text made mostly of control characters, which take six bytes each: such a
 * message is stored as its text, with no document.
 */
export const MAX_INBOUND_DOC_BYTES = 4 * 1024 * 1024

const TOO_LARGE = 'too large'

/** Thrown when a converted document cannot be stored as it is. */
class EmailDocNotStorableError extends Error {
  override name = 'EmailDocNotStorableError'
}

/**
 * Inject the line/cell boundaries the layer-1 sanitizer would otherwise drop:
 *  - a `<br>` before every `</div>` so adjacent one-div-per-line siblings don't
 *    fuse (`<div>foo</div><div>bar</div>` -> "foo bar", not "foobar");
 *  - a space before every `</td>`/`</th>` so table cells keep a word boundary;
 *  - a `<br>` before every `</tr>` so table rows read as separate lines.
 * A break at the end of a block adds nothing to the document, so
 * over-injecting a trailing/empty-cell boundary is harmless.
 */
function injectLineBoundaries(html: string): string {
  return html
    .replace(/<\/div>/gi, '<br></div>')
    .replace(/<\/(td|th)>/gi, ' </$1>')
    .replace(/<\/tr>/gi, '<br></tr>')
}

/**
 * Convert an inbound email HTML body to `contentJson` plus its plaintext mirror.
 * Empty/blank HTML, or HTML that reduces to nothing after quote-trim and
 * sanitize, yields `{ text: '', contentJson: null }`.
 *
 * Never throws. A message the rich conversion fails on is stored as plain
 * paragraphs holding its text, and one whose text is itself over
 * `MAX_INBOUND_DOC_BYTES` as its text alone (`contentJson: null`). Either
 * way the text is what `emailHtmlAsBlocks` reads: preformatted text as it
 * was written, `[image]` for an image, and each link's address after its
 * text.
 */
export function emailHtmlToContent(html: string): EmailHtmlToContentResult {
  if (!html || html.trim().length === 0) return EMPTY

  // Callers cap the HTML as it arrives, and then rewrite its inline image
  // references to longer addresses. The cap here bounds what is read whatever
  // was done to the HTML since.
  const capped = capEmailHtml(html)
  if (capped.truncated) {
    log.info(
      { htmlChars: html.length, convertedChars: capped.html.length },
      'inbound email html is over the conversion limit; converting the start of it'
    )
  }
  const converted = convertCapped(capped.html)
  return capped.truncated ? { ...converted, cut: true } : converted
}

/** The conversion of HTML that is within the conversion limit. */
function convertCapped(html: string): EmailHtmlToContentResult {
  // What the fallback reads: the furthest the message got. Raw or sanitized,
  // it comes out as text.
  let readable = html
  try {
    // First of all, so that a stray NUL costs a message nothing but the NUL.
    readable = storableText(html)
    readable = injectLineBoundaries(removeQuotedHistory(readable))
    const safeHtml = sanitizeEmailHtml(readable, MAX_INBOUND_HTML_DEPTH)
    if (safeHtml.trim().length === 0) return EMPTY
    readable = safeHtml

    const doc = emailHtmlToDoc(safeHtml)
    if (tiptapContentFitsLimits(doc)) return toResult(doc)
    log.warn('inbound email converted to more than a stored document holds; storing it as text')
  } catch (error) {
    if (error instanceof EmailHtmlTooDeepError) {
      log.info('inbound email HTML nests too deeply; storing it as text')
    } else if (error instanceof EmailDocNotStorableError) {
      log.warn(
        { reason: error.message },
        'inbound email document cannot be stored; storing it as text'
      )
    } else {
      // The error's name only: its message can quote the message body.
      log.warn(
        { errorName: error instanceof Error ? error.name : typeof error },
        'inbound email HTML could not be converted; storing it as text'
      )
    }
  }

  let text = ''
  try {
    const blocks = emailHtmlAsBlocks(readable)
    for (const block of blocks) block.text = storableText(block.text)
    text = plainBlocksText(blocks)
    return toResult(plainBlocksAsDoc(blocks))
  } catch (error) {
    if (error instanceof EmailDocNotStorableError && error.message === TOO_LARGE) {
      // Any sender can write a message this long, so it is no error.
      log.warn(
        { textChars: text.length },
        'inbound email text is over the document size bound; storing its text alone'
      )
    } else {
      log.error(
        { errorName: error instanceof Error ? error.name : typeof error },
        'inbound email HTML could not be stored as a document; storing its text alone'
      )
    }
    // `text` is the message's words, or nothing when reading them is what failed.
    // The first line may be preformatted, so its indentation stays.
    return { text: text.trimEnd(), contentJson: null }
  }
}

const EMPTY: EmailHtmlToContentResult = { text: '', contentJson: null }

function toResult(doc: TiptapContent): EmailHtmlToContentResult {
  // The conversion wrote this document, so its code blocks keep the email
  // languages, here and each time the write path sanitizes it again.
  markEmailDocument(doc)
  const contentJson = sanitizeTiptapContent(doc)
  const text = textMirror(contentJson)

  // A doc with neither text nor a content-bearing node (e.g. everything was a
  // stripped tracking pixel) is not real content: mirror the blank-HTML case.
  if (!text && !hasContentNode(contentJson)) return EMPTY

  // Measured here, on what is stored, and before anything serialises it.
  const measured = measureJson(contentJson, MAX_INBOUND_DOC_BYTES)
  if (measured.bytes > MAX_INBOUND_DOC_BYTES) throw new EmailDocNotStorableError(TOO_LARGE)
  if (!measured.storable || !measureJson(text, Number.MAX_SAFE_INTEGER).storable) {
    throw new EmailDocNotStorableError('holds a character the database refuses')
  }

  return { text, contentJson }
}

/**
 * The plaintext mirror of a converted doc. A quote block at the top of the doc
 * is written the way a text/plain body carries one, each line after "> ", so a
 * reader of the text alone can tell the quoted words from the sender's.
 */
function textMirror(doc: TiptapContent): string {
  const blocks = doc.content ?? []
  if (!blocks.some((block) => block.type === 'blockquote')) return tiptapJsonToText(doc)
  return blocks
    .map((block) => {
      const text = tiptapJsonToText(block)
      if (block.type !== 'blockquote' || text === '') return text
      return text
        .split('\n')
        .map((line) => `> ${line.trimEnd()}`)
        .join('\n')
    })
    .join('\n')
    .trim()
}

/** Node types that carry meaning even when a doc has no text leaf (an inline image). */
const CONTENT_NODE_TYPES = new Set(['image', 'resizableImage', 'chatImage'])

/** Depth-first: does the tree hold any non-text content node (e.g. an image)? */
function hasContentNode(node: TiptapContent): boolean {
  if (typeof node.type === 'string' && CONTENT_NODE_TYPES.has(node.type)) return true
  return Array.isArray(node.content) ? node.content.some(hasContentNode) : false
}
