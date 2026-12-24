/**
 * TipTap JSON Content Sanitizer
 *
 * Sanitizes TipTap JSON content at the server function layer (mutation time)
 * to prevent stored XSS. Validates node types against an allowlist and
 * coerces/sanitizes attributes per node type.
 *
 * This is Layer 1 of a two-layer defense:
 * - Layer 1 (here): JSON sanitization on write
 * - Layer 2: DOMPurify on HTML output at render time
 */

import { isValidTypeId } from '@quackback/ids'
import {
  sanitizeUrl,
  sanitizeImageUrl,
  sanitizeMediaUrl,
  safePositiveInt,
  sanitizeOrderedListStart,
} from '@/lib/shared/utils/sanitize'
import {
  isTrustedAttachmentUrl,
  isTrustedInlineMediaUrl,
  namesPipelineFile,
} from '@/lib/server/storage/trusted-url'
import { normalizeVideoMimeType } from '@/lib/shared/storage-config'

function isExtraTrustedImageHost(rawSrc: string, extraHosts: string[] | undefined): boolean {
  if (!extraHosts?.length) return false
  try {
    const u = new URL(rawSrc)
    if (u.protocol !== 'https:') return false
    const host = u.hostname.toLowerCase()
    return extraHosts.some((allowed) => {
      const a = allowed.toLowerCase()
      return host === a || host.endsWith(`.${a}`)
    })
  } catch {
    return false
  }
}
import { ARTICLE_SLUG_RE } from '@/lib/shared/embeds/parse-embed-url'
import { MAX_STORED_DEPTH, MAX_STORED_NODES } from '@/lib/shared/block-images'
import type { TiptapContent } from '@/lib/shared/schemas/posts'
import { EMAIL_PRE_LANGUAGE, EMAIL_TEXT_LANGUAGE } from '@/lib/shared/content-html'

// A flat width cap (paired with the depth cap) so a tampered client can't
// doc-bomb thousands of sibling nodes — generous enough for any real document.
export const MAX_TIPTAP_NODES = MAX_STORED_NODES
const MAX_NODES = MAX_TIPTAP_NODES

// Nodes nested deeper than this, counting the document as depth 0, are dropped.
const MAX_DEPTH = MAX_STORED_DEPTH

/**
 * True when `content` is within the node and depth limits, so sanitizing it
 * drops none of its nodes for size. A caller that can build the same content
 * smaller, as plain paragraphs say, checks this first: past the limits the
 * sanitizer drops the rest of the document, text included.
 */
export function tiptapContentFitsLimits(content: { content?: unknown[] }): boolean {
  let nodes = 0
  const pending: Array<{ node: { content?: unknown[] }; depth: number }> = [
    { node: content, depth: 0 },
  ]
  for (let next = pending.pop(); next; next = pending.pop()) {
    if (next.depth > MAX_DEPTH || ++nodes > MAX_NODES) return false
    const children = next.node?.content
    if (!Array.isArray(children)) continue
    for (const child of children) {
      pending.push({ node: child as { content?: unknown[] }, depth: next.depth + 1 })
    }
  }
  return true
}

// Node types that match the TipTap editor extensions
const ALLOWED_NODE_TYPES = new Set([
  'doc',
  'paragraph',
  'heading',
  'text',
  'bulletList',
  'orderedList',
  'listItem',
  'taskList',
  'taskItem',
  'blockquote',
  'codeBlock',
  'image',
  'resizableImage',
  'youtube',
  'video',
  'horizontalRule',
  'hardBreak',
  'table',
  'tableRow',
  'tableHeader',
  'tableCell',
  'emoji',
  'mention',
  'quackbackEmbed',
  'chatImage',
])

// Mark types that match the TipTap editor extensions
const ALLOWED_MARK_TYPES = new Set(['bold', 'italic', 'underline', 'strike', 'code', 'link'])

const VALID_HEADING_LEVELS = new Set([1, 2, 3, 4, 5, 6])

// Max 50 chars, only alphanumeric, hyphens, underscores, dots, plus
const LANGUAGE_PATTERN = /^[\w.+-]{0,50}$/

/**
 * The code-block languages the email conversion writes. A block in one of
 * them is shown as text, not code, and one has its addresses linked, so only
 * the conversion may write them: in any other document they become plain code.
 */
const EMAIL_LANGUAGES = new Set<string>([EMAIL_PRE_LANGUAGE, EMAIL_TEXT_LANGUAGE])

/**
 * Marks a document as written by the email conversion. The mark is a symbol
 * on the document object in this process: it is not part of the JSON, so no
 * request can carry it and nothing stored holds it, and a copy of the
 * document does not have it.
 */
const EMAIL_DOCUMENT = Symbol('emailDocument')

/**
 * Say that `doc` was written by the email conversion, so sanitizing it keeps
 * the email languages of its code blocks. Only for a document the server
 * built from an email: never for one that came from a request.
 */
export function markEmailDocument(doc: object): void {
  Object.defineProperty(doc, EMAIL_DOCUMENT, { value: true, enumerable: false })
}

function isEmailDocument(doc: object): boolean {
  return (doc as { [EMAIL_DOCUMENT]?: unknown })[EMAIL_DOCUMENT] === true
}

interface TiptapNode {
  type: string
  content?: TiptapNode[]
  text?: string
  marks?: TiptapMark[]
  attrs?: Record<string, unknown>
}

interface TiptapMark {
  type: string
  attrs?: Record<string, unknown>
}

/**
 * Sanitize a TipTap mark (bold, italic, link, etc.)
 */
function sanitizeMark(mark: TiptapMark): TiptapMark | null {
  if (!mark || typeof mark.type !== 'string') return null
  if (!ALLOWED_MARK_TYPES.has(mark.type)) return null

  if (mark.type === 'link') {
    const href = sanitizeUrl(String(mark.attrs?.href ?? ''))
    if (!href) return null
    return {
      type: 'link',
      attrs: {
        href,
        target: '_blank',
        rel: 'noopener noreferrer',
      },
    }
  }

  // Simple marks (bold, italic, etc.) need no attrs
  return { type: mark.type }
}

export interface SanitizeTiptapOptions {
  /**
   * Restrict inline image srcs (`image`/`resizableImage`) to this workspace's
   * own upload origins, the same guard `chatImage` always gets. Set on
   * visitor/requester-authored content: an arbitrary external src would let
   * the author aim a tracking pixel at whichever agent opens the thread.
   * Agent-authored content stays permissive (external images are legitimate
   * paste targets there, as in posts).
   */
  restrictImagesToTrustedOrigins?: boolean
  /** Extra hostnames (or parent domains) allowed when image restriction is on.
   *  GitHub ingest uses this for `*.githubusercontent.com` user-content images. */
  extraTrustedImageHosts?: string[]
  /**
   * Keep an image or video src that names one of this workspace's uploaded
   * files instead of clearing it. Only for content whose write goes on to
   * `promoteInlineFiles`, which copies the file into public content storage
   * or refuses the write: a silent strip would lose the image with no word.
   */
  keepPipelineMedia?: boolean
}

/** The options of one run. `emailDocument` is never a caller's to set: see `markEmailDocument`. */
interface SanitizeRun extends SanitizeTiptapOptions {
  emailDocument?: boolean
}

/** An own-host uploaded-file src the caller's write will promote or refuse. */
function keptPipelineSrc(rawSrc: string, opts: SanitizeTiptapOptions | undefined): boolean {
  return !!opts?.keepPipelineMedia && namesPipelineFile(rawSrc) && isTrustedAttachmentUrl(rawSrc)
}

/**
 * Sanitize attributes for a specific node type.
 * Returns a clean attrs object with only safe, validated values.
 */
function sanitizeAttrs(
  type: string,
  attrs: Record<string, unknown> | undefined,
  opts?: SanitizeRun
): Record<string, unknown> | undefined {
  if (!attrs) return undefined

  switch (type) {
    case 'heading': {
      const rawLevel = Number(attrs.level)
      const level = VALID_HEADING_LEVELS.has(rawLevel) ? rawLevel : 2
      return { level }
    }

    case 'codeBlock': {
      const rawLang = String(attrs.language ?? '')
      const kept = LANGUAGE_PATTERN.test(rawLang) ? rawLang : ''
      const language = EMAIL_LANGUAGES.has(kept) && !opts?.emailDocument ? '' : kept
      return { language }
    }

    case 'youtube': {
      const src = sanitizeUrl(String(attrs.src ?? ''))
      return {
        src,
        width: safePositiveInt(attrs.width, 640),
        height: safePositiveInt(attrs.height, 360),
      }
    }

    case 'image':
    case 'resizableImage': {
      const rawSrc = String(attrs.src ?? '')
      const kept = keptPipelineSrc(rawSrc, opts)
      // Pipeline files are attachments, attached by id, never inline.
      if (namesPipelineFile(rawSrc) && !kept) return { src: '', alt: '' }
      // Untrusted senders may only reference our own upload pipeline — mirror
      // the chatImage guard below. Clearing (not dropping) keeps the node
      // shape intact so the serializer renders nothing.
      if (
        !kept &&
        opts?.restrictImagesToTrustedOrigins &&
        !isTrustedInlineMediaUrl(rawSrc) &&
        !isExtraTrustedImageHost(rawSrc, opts.extraTrustedImageHosts)
      ) {
        return { src: '', alt: '' }
      }
      const src = sanitizeImageUrl(rawSrc)
      if (!src) return { src: '', alt: '' }
      const result: Record<string, unknown> = { src, alt: String(attrs.alt ?? '').slice(0, 500) }
      if (attrs.width !== undefined) result.width = safePositiveInt(attrs.width, 0)
      if (attrs.height !== undefined) result.height = safePositiveInt(attrs.height, 0)
      // Remove zero-value dimensions
      if (result.width === 0) delete result.width
      if (result.height === 0) delete result.height
      // `data-keep-ratio` (tiptap-extension-resizable-image) locks the aspect
      // ratio while a resize handle is dragged — a plain boolean, safe to coerce.
      if (attrs['data-keep-ratio'] !== undefined) {
        result['data-keep-ratio'] = Boolean(attrs['data-keep-ratio'])
      }
      return result
    }

    case 'chatImage': {
      // Inline conversation image. Unlike the post/comment `image` node, a conversation image
      // may ONLY point at our own upload pipeline (mirrors the attachment URL
      // guard) — a visitor must not be able to embed a third-party tracking
      // pixel that fires against an agent's browser. An untrusted/empty/unsafe
      // src clears both attrs so the serializer renders nothing.
      const rawSrc = String(attrs.src ?? '')
      if (!isTrustedInlineMediaUrl(rawSrc) && !keptPipelineSrc(rawSrc, opts)) {
        return { src: '', alt: '' }
      }
      const src = sanitizeImageUrl(rawSrc)
      if (!src) return { src: '', alt: '' }
      return { src, alt: String(attrs.alt ?? '').slice(0, 500) }
    }

    case 'video': {
      const rawSrc = String(attrs.src ?? '')
      // Native video is always an upload, never a remote embed. Keeping it on
      // the workspace's storage origin prevents a post from becoming a hidden
      // third-party tracking request.
      if (!isTrustedInlineMediaUrl(rawSrc) && !keptPipelineSrc(rawSrc, opts)) {
        return { src: '', mimeType: '', title: '' }
      }
      const src = sanitizeMediaUrl(rawSrc)
      if (!src) return { src: '', mimeType: '', title: '' }
      const mimeType = normalizeVideoMimeType(attrs.mimeType)
      return { src, mimeType, title: String(attrs.title ?? '').slice(0, 500) }
    }

    case 'taskItem':
      return { checked: Boolean(attrs.checked) }

    case 'emoji': {
      // Emoji nodes ship the shortcode (`name`) and the Unicode character.
      // Keep both as plain strings - everything else (HTML attrs, custom
      // payloads from gitHubCustomEmojis-style overrides) is dropped.
      const name = typeof attrs.name === 'string' ? attrs.name.slice(0, 64) : ''
      const emoji = typeof attrs.emoji === 'string' ? attrs.emoji.slice(0, 16) : ''
      const out: Record<string, unknown> = {}
      if (name) out.name = name
      if (emoji) out.emoji = emoji
      return Object.keys(out).length > 0 ? out : undefined
    }

    case 'orderedList':
      return attrs.start !== undefined
        ? { start: sanitizeOrderedListStart(attrs.start) }
        : undefined

    case 'mention': {
      // Mention nodes carry the target principal's TypeID (`id`) plus the
      // displayName the user saw when picking them (`label`). Anything else
      // (e.g. avatar URLs the client might send) is dropped — labels are
      // re-resolved against the live principal at render time.
      const id = typeof attrs.id === 'string' ? attrs.id.slice(0, 64) : ''
      const label = typeof attrs.label === 'string' ? attrs.label.slice(0, 200) : ''
      if (!id) return undefined
      return { id, label }
    }

    case 'quackbackEmbed': {
      // A Quackback link embed carries only `{ kind, id }`. `kind` must be one
      // of the embeddable entity types, and `id` must be valid for that kind:
      //   - post / changelog / ticket: a real TypeID (charset + round-trip verified)
      //   - article:                   a help-center article slug (lowercase alphanumeric + hyphens)
      // Anything else strips attrs → the atom node survives but the serializer
      // renders nothing, so a malformed embed can never display.
      const kind = attrs.kind
      const id = typeof attrs.id === 'string' ? attrs.id : ''
      if (kind === 'article') {
        // Article public URLs are slug-based; validate the slug charset rather
        // than a TypeID, since no TypeID appears in the public help-center URL.
        if (!ARTICLE_SLUG_RE.test(id)) return undefined
        return { kind, id }
      }
      if (
        (kind !== 'post' && kind !== 'changelog' && kind !== 'ticket') ||
        !isValidTypeId(id, kind)
      ) {
        return undefined
      }
      return { kind, id }
    }

    // Nodes with no meaningful attrs to sanitize
    case 'doc':
    case 'paragraph':
    case 'text':
    case 'bulletList':
    case 'listItem':
    case 'taskList':
    case 'blockquote':
    case 'horizontalRule':
    case 'hardBreak':
    case 'table':
    case 'tableRow':
    case 'tableHeader':
    case 'tableCell':
      return undefined

    default:
      return undefined
  }
}

/**
 * Recursively sanitize a TipTap JSON node tree.
 * - Strips unknown node types
 * - Validates and coerces attributes per node type
 * - Sanitizes marks (bold, italic, link, etc.)
 * - Sanitizes URLs in links and images
 */
function sanitizeNode(
  node: TiptapNode,
  depth = 0,
  // Shared mutable counter (created once at the top call, threaded through the
  // recursion) bounding total node count across the whole tree.
  budget: { count: number } = { count: 0 },
  opts?: SanitizeTiptapOptions
): TiptapNode | null {
  // Prevent deeply nested content (potential DoS or stack overflow)
  if (depth > MAX_DEPTH) return null
  // Prevent a flat doc-bomb of thousands of sibling nodes.
  if (++budget.count > MAX_NODES) return null

  if (!node || typeof node.type !== 'string') return null

  // Strip unknown node types
  if (!ALLOWED_NODE_TYPES.has(node.type)) return null

  const sanitized: TiptapNode = { type: node.type }

  // Sanitize text content
  if (node.type === 'text') {
    if (typeof node.text !== 'string') return null
    sanitized.text = node.text
  }

  // Sanitize attributes
  const attrs = sanitizeAttrs(node.type, node.attrs, opts)
  if (attrs !== undefined) {
    sanitized.attrs = attrs
  }

  // Sanitize marks (only on text nodes)
  if (node.marks && Array.isArray(node.marks)) {
    const sanitizedMarks = node.marks.map(sanitizeMark).filter((m): m is TiptapMark => m !== null)
    if (sanitizedMarks.length > 0) {
      sanitized.marks = sanitizedMarks
    }
  }

  // Recursively sanitize child content
  if (node.content && Array.isArray(node.content)) {
    const sanitizedContent = node.content
      .map((child) => sanitizeNode(child, depth + 1, budget, opts))
      .filter((child): child is TiptapNode => child !== null)
    if (sanitizedContent.length > 0) {
      sanitized.content = sanitizedContent
    }
  }

  return sanitized
}

/**
 * Sanitize TipTap JSON content for safe storage.
 *
 * Call this in server functions before passing contentJson to services.
 * Strips unknown node types and validates/coerces all attributes.
 *
 * @param content - Raw TipTap JSON from client
 * @returns Sanitized TipTap JSON safe for storage and rendering
 */
export function sanitizeTiptapContent(
  content: {
    type: string
    content?: unknown[]
  },
  opts?: SanitizeTiptapOptions
): TiptapContent {
  const emailDocument = content !== null && typeof content === 'object' && isEmailDocument(content)
  const run: SanitizeRun | undefined = emailDocument ? { ...opts, emailDocument } : opts
  const sanitized = sanitizeNode(content as TiptapNode, 0, { count: 0 }, run)
  if (!sanitized || sanitized.type !== 'doc') {
    return { type: 'doc' } as TiptapContent
  }
  // The result is the same document, so it is sanitized the same way next time.
  if (emailDocument) markEmailDocument(sanitized)
  return sanitized as TiptapContent
}
