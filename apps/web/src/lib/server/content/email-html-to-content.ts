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
 *      A reply written below the quote or between the quoted lines is kept
 *      whole too, with the quotes as quotes: nothing the sender wrote may
 *      follow the cut.
 *   2. LINE-BOUNDARY pre-pass — the layer-1 sanitizer unwraps `div`/table cells
 *      with NO separator (see `./sanitize-email-html.ts`), so Gmail's
 *      one-div-per-line reply style would collapse to "foobar". Inject explicit
 *      `<br>`/space boundaries here, before sanitizing, so line structure
 *      survives.
 *   3. `sanitizeEmailHtml` -> `turndown` -> `markdownToTiptapJson` ->
 *      `sanitizeTiptapContent`. The final tiptap sanitize is defense-in-depth:
 *      the HTML is untrusted, so even though the markdown bridge is a trusted
 *      parser we re-check the resulting tree. This runs the DEFAULT (permissive)
 *      sanitize — the strict, image-origin-restricting pass happens later at
 *      insert time (`sendVisitorMessage`). Running the permissive pass here
 *      keeps this module's output safe on its own regardless of caller.
 *   4. `text` = the plaintext mirror of the resulting doc (`tiptapJsonToText`).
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

import TurndownService from 'turndown'
import { findQuotedHistoryStart } from './email-quoted-history'
import { sanitizeEmailHtml } from './sanitize-email-html'
import { capEmailMarkdown, MAX_INBOUND_MARKDOWN_LINES } from './cap-email-markdown'
import { markdownToTiptapJson, tiptapJsonToText } from '@/lib/server/markdown-tiptap'
import { sanitizeTiptapContent } from '@/lib/server/sanitize-tiptap'
import type { TiptapContent } from '@/lib/server/db'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'email-html-to-content' })

export interface EmailHtmlToContentResult {
  /** Plaintext mirror of `contentJson` (FTS/preview/transcript source). */
  text: string
  /** Rich doc, or null when the HTML carried no usable content. */
  contentJson: TiptapContent | null
}

/**
 * Drop trailing quoted history at the earliest recognized marker. Conservative:
 * no marker, or a reply that continues after the quote -> the HTML is returned
 * unchanged. Cutting can leave an enclosing tag unclosed; `sanitizeEmailHtml`
 * (htmlparser2) re-balances it, so the kept content is unaffected.
 */
function trimQuotedHistory(html: string): string {
  const cut = findQuotedHistoryStart(html)
  return cut < 0 ? html : html.slice(0, cut)
}

/**
 * Inject the line/cell boundaries the layer-1 sanitizer would otherwise drop:
 *  - a `<br>` before every `</div>` so adjacent one-div-per-line siblings don't
 *    fuse (`<div>foo</div><div>bar</div>` -> "foo bar", not "foobar");
 *  - a space before every `</td>`/`</th>` so table cells keep a word boundary;
 *  - a `<br>` before every `</tr>` so table rows read as separate lines.
 * turndown collapses the resulting redundant breaks, so over-injecting a
 * trailing/empty-cell boundary is harmless.
 */
function injectLineBoundaries(html: string): string {
  return html
    .replace(/<\/div>/gi, '<br></div>')
    .replace(/<\/(td|th)>/gi, ' </$1>')
    .replace(/<\/tr>/gi, '<br></tr>')
}

// Single reusable turndown instance: ATX headings (`##`) and fenced code blocks
// so `markdownToTiptapJson` maps them onto heading/codeBlock nodes; the default
// img rule already emits `![alt](src)`, which we keep.
const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
})

/**
 * Convert an inbound email HTML body to `contentJson` plus its plaintext mirror.
 * Empty/blank HTML — or HTML that reduces to nothing after quote-trim and
 * sanitize — yields `{ text: '', contentJson: null }`.
 */
export function emailHtmlToContent(html: string): EmailHtmlToContentResult {
  if (!html || html.trim().length === 0) return { text: '', contentJson: null }

  const trimmed = trimQuotedHistory(html)
  const bounded = injectLineBoundaries(trimmed)
  const safeHtml = sanitizeEmailHtml(bounded)
  if (!safeHtml || safeHtml.trim().length === 0) return { text: '', contentJson: null }

  const markdown = turndown.turndown(safeHtml)
  if (!markdown || markdown.trim().length === 0) return { text: '', contentJson: null }

  // The parser reads a bounded number of lines. The log line records sizes,
  // never content.
  const capped = capEmailMarkdown(markdown)
  if (capped.truncated) {
    log.info(
      { markdownLines: capped.lines, convertedLines: MAX_INBOUND_MARKDOWN_LINES },
      'inbound email body is over the line limit; converting the start of it'
    )
  }

  const contentJson = sanitizeTiptapContent(markdownToTiptapJson(capped.markdown))
  const text = tiptapJsonToText(contentJson)

  // A doc with neither text nor a content-bearing node (e.g. everything was a
  // stripped tracking pixel) is not real content — mirror the blank-HTML case.
  if (!text && !hasContentNode(contentJson)) return { text: '', contentJson: null }

  return { text, contentJson }
}

/** Node types that carry meaning even when a doc has no text leaf (an inline image). */
const CONTENT_NODE_TYPES = new Set(['image', 'resizableImage', 'chatImage'])

/** Depth-first: does the tree hold any non-text content node (e.g. an image)? */
function hasContentNode(node: TiptapContent): boolean {
  if (typeof node.type === 'string' && CONTENT_NODE_TYPES.has(node.type)) return true
  return Array.isArray(node.content) ? node.content.some(hasContentNode) : false
}
