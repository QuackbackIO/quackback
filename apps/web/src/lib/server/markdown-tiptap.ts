/**
 * Server-side Markdown <-> TipTap JSON conversion
 *
 * Uses @tiptap/markdown's MarkdownManager with server-safe extensions
 * (no browser-only deps like ResizableImage, YouTube, Placeholder, BubbleMenu).
 *
 * Following Linear's pattern: markdown in via API, ProseMirror JSON stored internally.
 */

import { MarkdownManager } from '@tiptap/markdown'
import StarterKit from '@tiptap/starter-kit'
import Link from '@tiptap/extension-link'
import Underline from '@tiptap/extension-underline'
import Image from '@tiptap/extension-image'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import { Table } from '@tiptap/extension-table'
import TableRow from '@tiptap/extension-table-row'
import TableCell from '@tiptap/extension-table-cell'
import TableHeader from '@tiptap/extension-table-header'
import type { TiptapContent } from '@/lib/server/db'
import type { JSONContent } from '@tiptap/core'
import { sanitizeTiptapContent } from '@/lib/server/sanitize-tiptap'
import { parseEmbedUrl } from '@/lib/shared/embeds/parse-embed-url'

/**
 * Server-safe extensions for markdown conversion.
 *
 * Excludes browser-only extensions: ResizableImage (uses DOM resize handles),
 * Youtube (lossy in markdown - becomes a link), Placeholder, BubbleMenu,
 * CodeBlockLowlight (lowlight needs no special markdown handling; StarterKit's
 * codeBlock handles ``` fences).
 */
const SERVER_EXTENSIONS = [
  StarterKit.configure({
    heading: { levels: [1, 2, 3] },
  }),
  Link.configure({ openOnClick: false }),
  Underline,
  Image,
  TaskList,
  TaskItem.configure({ nested: true }),
  Table.configure({ resizable: false }),
  TableRow,
  TableCell,
  TableHeader,
]

/** Singleton MarkdownManager - created once at module load */
const manager = new MarkdownManager({
  extensions: SERVER_EXTENSIONS,
  markedOptions: { gfm: true },
})

/**
 * The mention directive the note composer writes into a note's markdown:
 * `[@ id="principal_..." label="Name"]`, optionally followed by more
 * attributes (`char="#"`). The composer writes the label unescaped, so it may
 * hold `"` or `]`; it ends at the last `"` before the closing `]`, the same
 * reading the notification previews use (events/targets.ts). Any other `[@...]`
 * stays text, as does a directive with an empty id.
 *
 * The lazy label backtracks quadratically on one long line. That is fine for
 * notes, which are capped at a few thousand characters; do not reuse this for
 * long content without bounding it.
 */
const MENTION_DIRECTIVE_SOURCE = String.raw`\[@ id="([^"\n]+)"(?: label="([^\n]*?)")?(?: \w+="[^"\n]*")*\]`
/** A label that quotes another directive ends where that directive starts. */
const NESTED_DIRECTIVE_START = '[@ id="'

interface MentionDirective {
  raw: string
  id: string
  label?: string
  /** Its place among every directive in the markdown, escaped or not. */
  occurrence: number
}

/**
 * Characters the note itself does not use, standing in for directives while
 * the markdown is parsed: `open`/`close` around a directive that may become a
 * mention, `keptOpen`/`keptClose` around one that cannot where it sits.
 */
interface Markers {
  open: string
  close: string
  keptOpen: string
  keptClose: string
}

/** How a mention reads as plain text: `@Name`, or `@someone` without a label. */
export function mentionAsText(label: string | undefined): string {
  return `@${label || 'someone'}`
}

/**
 * Parse an internal note's markdown into TipTap JSON, reading each mention
 * directive as a mention node, so a note written through the API or MCP can
 * @mention teammates as the inbox composer does. Posts, comments and replies
 * keep {@link markdownToTiptapJson}, where the directive stays text.
 *
 * Each directive is swapped for a private-use placeholder before the markdown
 * is parsed and turned into a mention node afterwards, so markdown never reads
 * it as a link (or, opening a line before a colon, as a link definition). In
 * code it goes back to its own text. A directive that cannot be a mention
 * where it sits (a link target, an image's alt, a link definition) is read
 * again as plain `@Name`, and the other mentions are kept. The ids are not
 * checked here: callers resolve them against the team before storing (see
 * note-markdown.ts).
 */
export function noteMarkdownToTiptapJson(markdown: string): TiptapContent {
  const markers = pickMarkers(markdown)
  // Directives, by order in the markdown, that cannot be mentions where they sit.
  const asWritten = new Set<number>()
  for (;;) {
    const live: MentionDirective[] = []
    const kept: MentionDirective[] = []
    let occurrence = 0
    const prepared = markdown.replace(
      new RegExp(MENTION_DIRECTIVE_SOURCE, 'g'),
      (raw: string, id: string, label: string | undefined, offset: number) => {
        const at = occurrence++
        if (isEscaped(markdown, offset)) return raw
        const directive = toDirective(raw, id, label, at)
        if (asWritten.has(at)) {
          kept.push(directive)
          // Shaped like the directive (brackets, a space, quotes), so markdown
          // reads the line around it as it reads the directive itself.
          return `[@ id="${markers.keptOpen}${kept.length - 1} ${markers.keptClose}"]`
        }
        live.push(directive)
        return `${markers.open}${live.length - 1}${markers.close}`
      }
    )
    if (live.length === 0 && kept.length === 0) return markdownToTiptapJson(markdown)
    const placed = new Set<number>()
    const doc = restoreMentions(markdownToTiptapJson(prepared), live, markers, placed, false)
    // A directive that did not become a mention (in a link target or an
    // image's alt, or dropped as a link definition's target) or that is also
    // somewhere else (a bare URL took it into the link): read it again as text.
    const before = asWritten.size
    live.forEach((directive, index) => {
      if (!placed.has(index)) asWritten.add(directive.occurrence)
    })
    const json = JSON.stringify(doc)
    for (const match of json.matchAll(new RegExp(`${markers.open}(\\d+)${markers.close}`, 'g'))) {
      const directive = live[Number(match[1])]
      if (directive) asWritten.add(directive.occurrence)
    }
    if (asWritten.size > before) continue
    return writeKept(doc, kept, markers) ?? writeDirectivesAsText(markdownToTiptapJson(markdown))
  }
}

function toDirective(
  raw: string,
  id: string,
  label: string | undefined,
  occurrence: number
): MentionDirective {
  const nested = label?.indexOf(NESTED_DIRECTIVE_START) ?? -1
  const clean = nested >= 0 ? label?.slice(0, nested) : label
  return { raw, id, occurrence, ...(clean ? { label: clean } : {}) }
}

/** The first characters from the private-use area that the markdown does not hold. */
function pickMarkers(markdown: string): Markers {
  const free: string[] = []
  for (let code = 0xe000; free.length < 4; code++) {
    const char = String.fromCharCode(code)
    if (!markdown.includes(char)) free.push(char)
  }
  const [open, close, keptOpen, keptClose] = free as [string, string, string, string]
  return { open, close, keptOpen, keptClose }
}

/**
 * Write each kept directive's stand-in, wherever the parser left it (text, an
 * alt, a link's target), as `@Name`. Returns null when a stand-in or a
 * placeholder did not come through whole, so the caller can fall back.
 */
function writeKept(
  doc: TiptapContent,
  kept: readonly MentionDirective[],
  markers: Markers
): TiptapContent | null {
  // A bare URL right before a stand-in takes its `[@` into the link; the
  // rest is still written as `@Name`.
  const pattern = new RegExp(
    `(\\[?@)? id="${markers.keptOpen}(\\d+) ${markers.keptClose}"\\]?`,
    'g'
  )
  const written = new Set<number>()
  const out = mapStrings(doc, (text) =>
    text.replace(pattern, (_match: string, start: string | undefined, index: string) => {
      written.add(Number(index))
      return `${start ? '' : ' '}${mentionAsText(kept[Number(index)]?.label)}`
    })
  )
  const json = JSON.stringify(out)
  const leftover = Object.values(markers).some((marker) => json.includes(marker))
  return leftover || written.size !== kept.length ? null : out
}

/**
 * The last resort: the note as plain markdown reads it, with every directive
 * outside code written as `@Name` (an escaped one too), so no line is lost and
 * no id is shown. A directive markdown split apart is written from its pieces.
 */
function writeDirectivesAsText(doc: TiptapContent): TiptapContent {
  const whole = new RegExp(MENTION_DIRECTIVE_SOURCE, 'g')
  // What a bare URL right before a directive left of it: the rest of it.
  const tail = new RegExp(
    String.raw`^ id="[^"\n]+"(?: label="([^\n]*?)")?(?: \w+="[^"\n]*")*\]`,
    'g'
  )
  // A directive whose label markdown split (emphasis in the label): its start.
  const start = /\[@ id="[^"\n]+"(?: label=")?/g
  const asText = (text: string) =>
    text
      .replace(whole, (raw: string, id: string, label: string | undefined) =>
        mentionAsText(toDirective(raw, id, label, 0).label)
      )
      .replace(
        tail,
        (raw: string, label: string | undefined) =>
          ` ${mentionAsText(toDirective(raw, '', label, 0).label)}`
      )
      .replace(start, '@')
  return mapStrings(doc, asText, { skipCode: true })
}

/** Map every string in the doc (text, attributes, marks), optionally leaving code alone. */
function mapStrings(
  node: TiptapContent,
  map: (text: string) => string,
  { skipCode = false } = {}
): TiptapContent {
  const isCode = (value: Record<string, unknown>) =>
    value.type === 'codeBlock' ||
    (Array.isArray(value.marks) &&
      value.marks.some((mark: { type?: unknown }) => mark?.type === 'code'))
  const visit = (value: unknown): unknown => {
    if (typeof value === 'string') return map(value)
    if (Array.isArray(value)) return value.map(visit)
    if (value && typeof value === 'object') {
      if (skipCode && isCode(value as Record<string, unknown>)) return value
      return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, visit(v)]))
    }
    return value
  }
  return visit(node) as TiptapContent
}

/** A `[` preceded by an odd run of backslashes is escaped: markdown reads it as text. */
function isEscaped(markdown: string, offset: number): boolean {
  let slashes = 0
  while (offset - slashes - 1 >= 0 && markdown[offset - slashes - 1] === '\\') slashes++
  return slashes % 2 === 1
}

/** Turn each placeholder in a text node into its mention, noting which were placed. */
function restoreMentions(
  node: TiptapContent,
  directives: readonly MentionDirective[],
  markers: Markers,
  placed: Set<number>,
  inCode: boolean
): TiptapContent {
  if (!Array.isArray(node.content)) return node
  const childInCode = inCode || node.type === 'codeBlock'
  const content = node.content.flatMap((child) =>
    child.type === 'text' && child.text?.includes(markers.open)
      ? splitPlaceholders(child, directives, markers, placed, childInCode)
      : [restoreMentions(child, directives, markers, placed, childInCode)]
  )
  return { ...node, content }
}

function splitPlaceholders(
  node: TiptapContent,
  directives: readonly MentionDirective[],
  markers: Markers,
  placed: Set<number>,
  inCode: boolean
): TiptapContent[] {
  const asText = inCode || (node.marks ?? []).some((mark) => mark.type === 'code')
  const marks = node.marks ? { marks: node.marks } : {}
  const out: TiptapContent[] = []
  let text = ''
  let last = 0
  const pattern = new RegExp(`${markers.open}(\\d+)${markers.close}`, 'g')
  for (const match of (node.text ?? '').matchAll(pattern)) {
    const index = Number(match[1])
    const directive = directives[index]
    text += (node.text ?? '').slice(last, match.index)
    last = match.index + match[0].length
    if (!directive) continue
    placed.add(index)
    if (asText) {
      text += directive.raw
      continue
    }
    if (text) out.push({ type: 'text', text, ...marks })
    text = ''
    const attrs: Record<string, string> = { id: directive.id }
    if (directive.label !== undefined) attrs.label = directive.label
    out.push({ type: 'mention', attrs, ...marks })
  }
  text += (node.text ?? '').slice(last)
  if (text) out.push({ type: 'text', text, ...marks })
  return out
}

/**
 * GitHub issue bodies are LF markdown. Some clients (and `gh issue create`
 * without $'...' quoting) store the two-character sequence `\n` instead of a
 * real line break; turn those into LFs when the body has no actual newlines.
 */
export function normalizeGitHubMarkdown(raw: string): string {
  let text = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  if (!text.includes('\n') && text.includes('\\n')) {
    text = text.replace(/\\n/g, '\n')
  }
  return text
}

/** Parse a GitHub issue or comment body into TipTap JSON. */
export function githubMarkdownToTiptapJson(markdown: string): TiptapContent {
  return commentMarkdownToTiptapJson(normalizeGitHubMarkdown(markdown))
}

/**
 * Parse a markdown string into TipTap JSON.
 *
 * Used by the service layer when content arrives via MCP/API without contentJson.
 * The output is from a trusted parser and does NOT need sanitizeTiptapContent().
 */
export function markdownToTiptapJson(markdown: string): TiptapContent {
  return manager.parse(markdown) as TiptapContent
}

/**
 * Serialize TipTap JSON to a markdown string.
 *
 * Used by the backfill script and potentially future export flows.
 * YouTube embeds and ResizableImage attrs are lossy - they become plain
 * links/images in markdown. The contentJson preserves the full fidelity.
 */
export function tiptapJsonToMarkdown(json: TiptapContent | JSONContent): string {
  return manager.serialize(json as JSONContent)
}

/**
 * Image node types found in stored `contentJson`. The editor stores uploads as
 * `resizableImage`; markdown parsed via {@link markdownToTiptapJson} yields the
 * plain `image`. Mirrors `IMAGE_NODE_TYPES` in content/rehost-images.ts.
 */
const IMAGE_NODE_TYPES = new Set(['image', 'resizableImage'])
const RESTORABLE_MEDIA_NODE_TYPES = new Set([...IMAGE_NODE_TYPES, 'video'])

/**
 * Node types this module can faithfully turn into markdown: the server
 * manager's own nodes (see SERVER_EXTENSIONS) plus the two we normalize below
 * (`resizableImage` -> `image`, `mention` -> text). Anything else — `youtube`,
 * `quackbackEmbed`, `emoji`, future custom nodes — would be silently dropped by
 * the narrower server manager, so a document containing one keeps its stored
 * markdown (which the client serialized with full coverage) instead.
 */
const RESERIALIZABLE_NODE_TYPES = new Set([
  'doc',
  'paragraph',
  'text',
  'heading',
  'blockquote',
  'bulletList',
  'orderedList',
  'listItem',
  'codeBlock',
  'horizontalRule',
  'hardBreak',
  'taskList',
  'taskItem',
  'table',
  'tableRow',
  'tableCell',
  'tableHeader',
  'image',
  'resizableImage',
  'chatImage',
  'mention',
  'emoji',
  'youtube',
  'video',
  'quackbackEmbed',
])

/**
 * Render an entity's markdown for output (API / MCP responses), preferring the
 * stored `content` column but restoring images from the canonical `contentJson`.
 *
 * The stored markdown is faithful for everything except images: the editor's
 * resizable-image node has no markdown serializer, so client-computed markdown
 * silently dropped them. `contentJson` keeps the images (with rehosted src), so
 * only when it carries an image do we re-serialize it to put them back as
 * `![alt](src)`. Image-free content returns the stored markdown verbatim — no
 * reason to pay for, or risk reformatting from, a re-serialize.
 *
 * Re-serialization runs through the narrower server manager, so we only do it
 * when every node is representable (see {@link RESERIALIZABLE_NODE_TYPES}); a
 * document mixing an image with, say, a YouTube embed keeps its stored markdown
 * rather than dropping the embed. Also falls back when `contentJson` is absent
 * (legacy rows / list queries that omit it) or can't be serialized — a read
 * path must never fail over content shape.
 */
export function contentJsonToMarkdown(
  contentJson: TiptapContent | JSONContent | null | undefined,
  fallback: string
): string {
  if (!contentJson || !hasRestorableMediaNode(contentJson) || !isReserializable(contentJson)) {
    return fallback
  }
  try {
    const markdown = tiptapJsonToMarkdown(normalizeForMarkdown(contentJson))
    return markdown.trim() ? markdown : fallback
  } catch {
    return fallback
  }
}

/**
 * Produce the stored markdown projection for a freshly written contentJson
 * document. Unlike {@link contentJsonToMarkdown}, this always serializes the
 * current tree, including image-free structured-only edits, so the denormalized
 * `content` column cannot retain text from the previous version.
 */
export function projectContentJsonToMarkdown(
  contentJson: TiptapContent | JSONContent | null | undefined,
  fallback: string
): string {
  if (!contentJson || !isReserializable(contentJson)) return fallback
  try {
    return tiptapJsonToMarkdown(normalizeForMarkdown(contentJson)).trim()
  } catch {
    return fallback
  }
}

/**
 * Depth-first scan for an image node (`image` or `resizableImage`) anywhere in a
 * tree. Runs before the serialize try/catch, so it must stay total: a malformed
 * row whose `content` is present but not an array must not throw.
 */
export function hasImageNode(node: JSONContent | null | undefined): boolean {
  if (!node || typeof node !== 'object') return false
  if (typeof node.type === 'string' && IMAGE_NODE_TYPES.has(node.type)) return true
  return Array.isArray(node.content) ? node.content.some(hasImageNode) : false
}

function hasRestorableMediaNode(node: JSONContent | null | undefined): boolean {
  if (!node || typeof node !== 'object') return false
  if (typeof node.type === 'string' && RESTORABLE_MEDIA_NODE_TYPES.has(node.type)) return true
  return Array.isArray(node.content) ? node.content.some(hasRestorableMediaNode) : false
}

/**
 * True only when every node in the tree can be re-serialized without loss. A
 * single unknown node type makes this false so the caller keeps stored markdown.
 * Total by the same contract as {@link hasImageNode}.
 */
function isReserializable(node: JSONContent): boolean {
  if (typeof node.type === 'string' && !RESERIALIZABLE_NODE_TYPES.has(node.type)) return false
  return Array.isArray(node.content) ? node.content.every(isReserializable) : true
}

/**
 * Rewrite the editor's custom nodes into ones @tiptap/markdown can serialize:
 * `resizableImage` -> `image` (shares src/alt but has no markdown spec) and
 * `mention` -> the `@label` text the directive would otherwise hide. Only
 * called once {@link isReserializable} has cleared the tree.
 */
function normalizeForMarkdown(node: JSONContent): JSONContent {
  if (node.type === 'mention') {
    const attrs = node.attrs ?? {}
    const label = (attrs.label as string) || 'someone'
    return { type: 'text', text: `@${label}` }
  }
  if (node.type === 'emoji') {
    const attrs = node.attrs ?? {}
    const emoji = String(attrs.emoji ?? '')
    return { type: 'text', text: emoji }
  }
  if (node.type === 'youtube') {
    const src = String(node.attrs?.src ?? '')
    return {
      type: 'paragraph',
      content: src
        ? [{ type: 'text', text: src, marks: [{ type: 'link', attrs: { href: src } }] }]
        : [{ type: 'text', text: '[YouTube embed]' }],
    }
  }
  if (node.type === 'video') {
    const src = String(node.attrs?.src ?? '')
    return {
      type: 'paragraph',
      content: src
        ? [{ type: 'text', text: src, marks: [{ type: 'link', attrs: { href: src } }] }]
        : [{ type: 'text', text: '[video]' }],
    }
  }
  if (node.type === 'quackbackEmbed') {
    const kind = String(node.attrs?.kind ?? 'content')
    const id = String(node.attrs?.id ?? '')
    return {
      type: 'paragraph',
      content: [{ type: 'text', text: id ? `[Embedded ${kind}: ${id}]` : `[Embedded ${kind}]` }],
    }
  }
  const next =
    node.type === 'resizableImage' || node.type === 'chatImage' ? { ...node, type: 'image' } : node
  if (!Array.isArray(next.content)) return next
  return { ...next, content: next.content.map(normalizeForMarkdown) }
}

/**
 * Parse comment markdown with the same extension set as posts, then sanitize.
 * API/MCP callers post markdown; UI clients send contentJson directly.
 */
export function commentMarkdownToTiptapJson(markdown: string): TiptapContent {
  return sanitizeTiptapContent(markdownToTiptapJson(markdown)) as TiptapContent
}

/**
 * Inline node types whose text concatenates directly into their parent run
 * (a paragraph's words, a hard break, a mention). Anything else is a
 * block-level node whose siblings read as separate lines.
 */
const INLINE_LEAF_TYPES = new Set(['text', 'hardBreak', 'mention', 'emoji'])

/**
 * Image node types rendered as a `[image]` placeholder by {@link tiptapJsonToText}:
 * the chat composer's inline `chatImage` plus the two image nodes documents
 * elsewhere store (see {@link IMAGE_NODE_TYPES} above).
 */
const TEXT_PLACEHOLDER_IMAGE_TYPES = new Set(['chatImage', 'image', 'resizableImage'])

/**
 * A node's own text, for the leaf types {@link tiptapJsonToText} renders
 * directly. Returns `null` for a container node, whose text instead comes
 * from walking its `content` children.
 */
function leafText(node: TiptapContent): string | null {
  if (node.type === 'text') return node.text ?? ''
  if (node.type === 'hardBreak') return '\n'
  if (node.type === 'mention') {
    const attrs = node.attrs ?? {}
    const label = (attrs.label as string) || 'someone'
    return `@${label}`
  }
  if (node.type === 'emoji') return String(node.attrs?.emoji ?? '')
  if (TEXT_PLACEHOLDER_IMAGE_TYPES.has(node.type)) return '[image]'
  if (node.type === 'video') return '[video]'
  return null
}

/**
 * Depth-first walk producing one node's plaintext. A container's children
 * are joined with no separator when they're all inline (a paragraph's words)
 * and with `\n` otherwise (a doc's paragraphs, a list's items, …) — mirroring
 * how a document reads line by line.
 */
function walkText(node: TiptapContent): string {
  const leaf = leafText(node)
  if (leaf !== null) return leaf
  const children = node.content ?? []
  if (children.length === 0) return ''
  const separator = children.every((child) => INLINE_LEAF_TYPES.has(child.type)) ? '' : '\n'
  return children.map(walkText).join(separator)
}

/**
 * Derive plaintext from a TipTap doc via a pure JSON-tree walk (no tiptap
 * manager/extensions needed). Used server-side to keep the `content` mirror
 * column (FTS/transcripts/previews) faithful when a caller sends a rich
 * `contentJson` with a blank `content` — mirroring what the client's own
 * `editor.getText()` would have produced.
 */
export function tiptapJsonToText(json: TiptapContent): string {
  return walkText(json).trim()
}

/**
 * True when a doc contains at least one non-empty `text` leaf anywhere in
 * the tree. Callers use this to gate {@link tiptapJsonToText}: an image- or
 * embed-only doc (no text leaves) has nothing meaningful to derive, so a
 * caller should keep its existing fallback-label behavior instead.
 */
export function hasTextLeaf(json: TiptapContent | null | undefined): boolean {
  if (!json) return false
  const visit = (node: TiptapContent): boolean => {
    if (node.type === 'text') return !!node.text?.trim()
    return (node.content ?? []).some(visit)
  }
  return visit(json)
}

const HTTP_URL_RE = /https?:\/\/[^\s<>"']+/gi

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function isSameOriginUrl(href: string, origin?: string): boolean {
  if (!origin) return false
  try {
    return new URL(href).origin === new URL(origin).origin
  } catch {
    return false
  }
}

function hrefIsExternalLink(href: string, origin?: string): boolean {
  if (!isHttpUrl(href)) return false
  if (isSameOriginUrl(href, origin)) return false
  // Internal product URLs (post / changelog / article / ticket) are first-class
  // embeds, not the external-link spam vector.
  return parseEmbedUrl(href) === null
}

function nodeHasExternalLink(node: JSONContent, origin?: string): boolean {
  if (node.type === 'youtube' && typeof node.attrs?.src === 'string') {
    return hrefIsExternalLink(String(node.attrs.src), origin)
  }
  if (Array.isArray(node.marks)) {
    for (const mark of node.marks) {
      if (mark && typeof mark === 'object' && mark.type === 'link') {
        const href = (mark as { attrs?: { href?: unknown } }).attrs?.href
        if (typeof href === 'string' && hrefIsExternalLink(href, origin)) return true
      }
    }
  }
  return Array.isArray(node.content)
    ? node.content.some((child) => nodeHasExternalLink(child, origin))
    : false
}

/**
 * True when the doc (or fallback markdown/title) contains an external http(s)
 * link. Mentions, same-origin URLs, and internal product URLs are not links.
 */
export function hasExternalLink(
  node: JSONContent | null | undefined,
  fallbackText?: string,
  origin?: string
): boolean {
  if (node && typeof node === 'object' && nodeHasExternalLink(node, origin)) return true
  if (typeof fallbackText !== 'string' || fallbackText.length === 0) return false
  const matches = fallbackText.match(HTTP_URL_RE) ?? []
  return matches.some((href) => hrefIsExternalLink(href.replace(/[),.;]+$/, ''), origin))
}

/**
 * Plain-text preview of a comment. Prefers the TipTap tree (so image-only
 * comments become `[image]`); falls back to parsing stored markdown.
 */
export function commentPlainText(comment: {
  content: string
  contentJson?: TiptapContent | JSONContent | null
}): string {
  if (comment.contentJson) {
    const fromJson = tiptapJsonToText(comment.contentJson as TiptapContent)
    if (fromJson) return fromJson
  }
  const markdown = comment.content?.trim()
  if (!markdown) return ''
  try {
    const fromMd = tiptapJsonToText(commentMarkdownToTiptapJson(markdown))
    if (fromMd) return fromMd
  } catch {
    // fall through
  }
  return markdown
}
