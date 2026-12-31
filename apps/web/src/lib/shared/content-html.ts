/**
 * Pure TipTap-JSON → HTML serializer.
 *
 * Shared by the rich-text editor's read-only render surface (client) and by
 * server-side consumers that need HTML from stored content WITHOUT a browser or
 * a live editor — e.g. the outbound conversation-email body.
 *
 * This module is deliberately free of React, tiptap-react, and browser globals
 * (`window`/`document`/DOMPurify): it is a recursive string walker over
 * write-time-sanitized JSON. Text nodes are HTML-escaped here (defense in
 * depth); client callers additionally run the output through DOMPurify (see
 * `RichTextContent`), which requires a DOM and lives in its own reader module.
 */
import type { JSONContent } from '@tiptap/core'
import { normalizeVideoMimeType } from '@/lib/shared/storage-config'
import {
  escapeHtmlAttr,
  sanitizeUrl,
  sanitizeImageUrl,
  sanitizeMediaUrl,
  safePositiveInt,
  sanitizeOrderedListStart,
  extractYoutubeId,
} from '@/lib/shared/utils/sanitize'
import { collectHeadings, createHeadingIds } from './heading-ids'

/**
 * The language of a code block that holds text, not code: the part of a long
 * email that is kept without its formatting. It is shown as text that wraps.
 */
export const EMAIL_TEXT_LANGUAGE = 'email-text'

/**
 * The language of a code block that holds the preformatted text of an email
 * that is not code: a signature, a table drawn with spaces, a log. Every
 * character is kept, and it is shown as body text in a fixed-width font, so
 * what was lined up stays lined up, with long lines wrapped. The wrapping is
 * also written as a style, for the mail clients that read no class. The web
 * and email addresses in it are linked where a message is shown or sent (see
 * `generateEmailContentHTML`), the only places such a block is stored.
 */
export const EMAIL_PRE_LANGUAGE = 'email-pre'

// Emoji nodes carry their Unicode character; reading never needs the dataset.

function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * `emailPreText` writes the text of an `EMAIL_PRE_LANGUAGE` block as HTML. It
 * is called once for each such block of the document, in order. Without it the
 * text is written escaped, with nothing linked.
 */
export function generateContentHTML(
  content: JSONContent,
  emailPreText: (text: string) => string = escapeText,
  headingIdsFor = createHeadingIds
): string {
  const headingIds = headingIdsFor(collectHeadings(content))

  function renderNode(node: JSONContent): string {
    if (!node) return ''

    switch (node.type) {
      case 'doc':
        return node.content?.map(renderNode).join('') ?? ''

      case 'paragraph': {
        const pContent = node.content?.map(renderNode).join('') ?? ''
        return pContent ? `<p>${pContent}</p>` : '<p></p>'
      }

      case 'heading': {
        const rawLevel = Number(node.attrs?.level)
        const level = [1, 2, 3, 4, 5, 6].includes(rawLevel) ? rawLevel : 2
        const headingContent = node.content?.map(renderNode).join('') ?? ''
        const id = headingIds.get(node) ?? ''
        const idAttr = id ? ` id="${escapeHtmlAttr(id)}"` : ''
        return `<h${level}${idAttr}>${headingContent}</h${level}>`
      }

      case 'text': {
        // Escape HTML entities
        let text = escapeText(node.text ?? '')
        // Apply marks
        if (node.marks) {
          for (const mark of node.marks) {
            switch (mark.type) {
              case 'bold':
                text = `<strong>${text}</strong>`
                break
              case 'italic':
                text = `<em>${text}</em>`
                break
              case 'underline':
                text = `<u>${text}</u>`
                break
              case 'strike':
                text = `<s>${text}</s>`
                break
              case 'code':
                text = `<code class="bg-muted px-1 py-0.5 rounded text-sm">${text}</code>`
                break
              case 'link': {
                const rawHref = mark.attrs?.href ?? ''
                const href = escapeHtmlAttr(sanitizeUrl(rawHref))
                // Only render link if href is valid after sanitization
                if (href) {
                  text = `<a href="${href}" class="text-primary underline" target="_blank" rel="noopener noreferrer">${text}</a>`
                }
                break
              }
            }
          }
        }
        return text
      }

      case 'bulletList':
        return `<ul>${node.content?.map(renderNode).join('') ?? ''}</ul>`

      case 'orderedList': {
        const start = sanitizeOrderedListStart(node.attrs?.start)
        return `<ol${start !== 1 ? ` start="${start}"` : ''}>${node.content?.map(renderNode).join('') ?? ''}</ol>`
      }

      case 'listItem': {
        // Unwrap single-paragraph list items to avoid <li><p>…</p></li>
        // which causes Tailwind prose to add large p margins inside li
        const children = node.content ?? []
        if (children.length === 1 && children[0].type === 'paragraph') {
          const inlineHtml = children[0].content?.map(renderNode).join('') ?? ''
          return `<li>${inlineHtml}</li>`
        }
        return `<li>${children.map(renderNode).join('')}</li>`
      }

      case 'taskList':
        return `<ul class="not-prose list-none pl-0">${node.content?.map(renderNode).join('') ?? ''}</ul>`

      case 'taskItem': {
        const checked = node.attrs?.checked ?? false
        const checkboxHtml = `<input type="checkbox" ${checked ? 'checked' : ''} disabled class="mr-2 mt-1" />`
        const itemContent = node.content?.map(renderNode).join('') ?? ''
        return `<li class="flex gap-2 items-start">${checkboxHtml}<div>${itemContent}</div></li>`
      }

      case 'blockquote':
        return `<blockquote class="border-l-4 border-border pl-4 italic">${node.content?.map(renderNode).join('') ?? ''}</blockquote>`

      case 'horizontalRule':
        return '<hr class="my-4 border-border" />'

      case 'table':
        return `<table class="w-full border-collapse">${node.content?.map(renderNode).join('') ?? ''}</table>`

      case 'tableRow':
        return `<tr>${node.content?.map(renderNode).join('') ?? ''}</tr>`

      case 'tableHeader':
        return `<th class="border border-border bg-muted/50 p-2 text-left font-semibold">${node.content?.map(renderNode).join('') ?? ''}</th>`

      case 'tableCell':
        return `<td class="border border-border p-2">${node.content?.map(renderNode).join('') ?? ''}</td>`

      case 'codeBlock': {
        if (node.attrs?.language === EMAIL_PRE_LANGUAGE) {
          const written = node.content?.map((child) => child.text ?? '').join('') ?? ''
          return `<pre class="not-prose my-[1.25em] whitespace-pre-wrap font-mono text-[0.875em] first:mt-0 last:mb-0" style="white-space:pre-wrap">${emailPreText(written)}</pre>`
        }
        const language = escapeHtmlAttr(String(node.attrs?.language ?? ''))
        const codeContent = node.content?.map(renderNode).join('') ?? ''
        const wraps = node.attrs?.language === EMAIL_TEXT_LANGUAGE
        const preClass = wraps ? ' whitespace-pre-wrap font-sans' : ''
        const codeClass = wraps ? ' font-sans' : ''
        return `<pre class="not-prose rounded-lg bg-muted p-4 overflow-x-auto${preClass}"><code class="language-${language}${codeClass}">${codeContent}</code></pre>`
      }

      case 'image':
      case 'resizableImage': {
        const rawSrc = node.attrs?.src ?? ''
        const rawAlt = node.attrs?.alt ?? ''
        const src = escapeHtmlAttr(sanitizeImageUrl(rawSrc))
        const alt = escapeHtmlAttr(rawAlt)
        // Only render image if src is valid after sanitization
        if (!src) return ''
        const imgWidth = node.attrs?.width !== undefined ? safePositiveInt(node.attrs.width, 0) : 0
        // Both width AND height present (and valid, non-zero) → emit numeric
        // width/height attributes plus an aspect-ratio hint so the browser can
        // reserve the correct box before the image loads (avoids CLS). The
        // `auto` keyword makes the stored ratio a pre-load placeholder only:
        // once the image loads its natural ratio wins, so stale/default dims
        // (the resizable-image extension's 500×500) can never stretch it. Falls
        // back to the width-only behavior below for nodes that only carry a
        // legacy width (or no dimensions at all), which is still the common
        // case for historical content authored before dimensions were tracked.
        const imgHeight =
          node.attrs?.height !== undefined ? safePositiveInt(node.attrs.height, 0) : 0
        if (imgWidth && imgHeight) {
          const style = `style="aspect-ratio: auto ${imgWidth} / ${imgHeight};"`
          return `<img src="${src}" alt="${alt}" width="${imgWidth}" height="${imgHeight}" loading="lazy" decoding="async" class="max-w-full h-auto rounded-lg" ${style} />`
        }
        // Only apply width (not height) so h-auto preserves aspect ratio
        const style = imgWidth ? `style="width:${imgWidth}px;"` : ''
        return `<img src="${src}" alt="${alt}" loading="lazy" decoding="async" class="max-w-full h-auto rounded-lg" ${style} />`
      }

      case 'youtube': {
        const src = node.attrs?.src ?? ''
        const width = safePositiveInt(node.attrs?.width, 640)
        const height = safePositiveInt(node.attrs?.height, 360)
        // Extract video ID (only allows alphanumeric, hyphens, underscores)
        const videoId = extractYoutubeId(src)
        if (videoId) {
          const safeVideoId = escapeHtmlAttr(videoId)
          return `<div class="relative aspect-video my-4 rounded-lg overflow-hidden"><iframe src="https://www.youtube-nocookie.com/embed/${safeVideoId}" width="${width}" height="${height}" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen class="absolute inset-0 w-full h-full"></iframe></div>`
        }
        return ''
      }

      case 'video': {
        const src = escapeHtmlAttr(sanitizeMediaUrl(String(node.attrs?.src ?? '')))
        if (!src) return ''
        const mimeType = normalizeVideoMimeType(node.attrs?.mimeType)
        const title = escapeHtmlAttr(String(node.attrs?.title ?? ''))
        return `<video src="${src}" type="${mimeType}" title="${title}" controls preload="metadata" playsinline class="not-prose my-4 max-h-[70vh] w-full rounded-lg bg-black"></video>`
      }

      case 'hardBreak':
        return '<br>'

      case 'mention': {
        // Inline leaf node. The picker stores {id: principalId, label: displayName}.
        // We emit a chip span with both attrs so the client overlay can resolve a
        // hover card by principalId; label is also rendered as the visible "@name".
        // escapeHtmlAttr escapes &<>"' so it's safe for both attribute and text use.
        const id = escapeHtmlAttr(String(node.attrs?.id ?? ''))
        const label = escapeHtmlAttr(String(node.attrs?.label ?? ''))
        if (!id) return ''
        return `<span class="mention" data-principal-id="${id}" data-display-name="${label}">@${label}</span>`
      }

      case 'emoji': {
        const rawName = String(node.attrs?.name ?? '')
        const rawChar = String(node.attrs?.emoji ?? '')
        if (!rawChar) return ''
        const escaped = escapeText(rawChar)
        const name = escapeHtmlAttr(rawName)
        const dataNameAttr = name ? ` data-name="${name}"` : ''
        return `<span data-type="emoji"${dataNameAttr}>${escaped}</span>`
      }

      case 'quackbackEmbed': {
        // Atom block. Saved content isn't rendered through a live editor on
        // display surfaces, so we emit a static placeholder div that survives
        // DOMPurify; EmbedHydration portals a live card into it client-side.
        // A missing/foreign kind or id renders nothing — the embed degrades to
        // empty rather than breaking the page. A ticket card (shareTicket)
        // resolves viewer-scoped like the others: a viewer who may not see the
        // ticket gets "This ticket is unavailable", never its contents.
        const kind = String(node.attrs?.kind ?? '')
        const id = String(node.attrs?.id ?? '')
        if ((kind !== 'post' && kind !== 'changelog' && kind !== 'ticket') || !id) return ''
        return `<div data-quackback-embed="1" data-kind="${escapeHtmlAttr(kind)}" data-id="${escapeHtmlAttr(id)}" class="quackback-embed-placeholder"></div>`
      }

      default:
        // For unknown nodes, try to render their content
        return node.content?.map(renderNode).join('') ?? ''
    }
  }

  return renderNode(content)
}
