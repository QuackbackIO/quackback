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
import Image from '@tiptap/extension-image'
import TaskItem from '@tiptap/extension-task-item'
import TableRow from '@tiptap/extension-table-row'
import TableCell from '@tiptap/extension-table-cell'
import TableHeader from '@tiptap/extension-table-header'
import type { TiptapContent } from '@/lib/server/db'
import type { JSONContent } from '@tiptap/core'
import { sanitizeTiptapContent } from '@/lib/server/sanitize-tiptap'
import { wrapBlockImages } from '@/lib/shared/block-images'
import { parseEmbedUrl } from '@/lib/shared/embeds/parse-embed-url'
import { EMAIL_PRE_LANGUAGE, EMAIL_TEXT_LANGUAGE } from '@/lib/shared/content-html'
import { preTextLinks } from '@/lib/shared/email-pre-links'
import { MAX_MARKDOWN_LENGTH, MAX_PARSED_MARKDOWN_LENGTH } from '@/lib/shared/markdown-length'
import { logger } from '@/lib/server/logger'
import {
  DEADLINE_MS,
  DeadlineError,
  LocalTable,
  LocalTaskList,
  LocalUnderline,
  RUNTIME_CLOCK,
  RereadingLimitError,
  countManagerReading,
  rereadingLimit,
  withDeadline,
  withRereadingLimit,
  type Deadline,
  type DeadlineClock,
} from './markdown-tokenizers'
import {
  exceedsStoredSize,
  markdownAsPlainDoc,
  markdownFitsParser,
  storedSizeLimit,
  writesTooLarge,
  wroteTooLarge,
} from '@/lib/server/markdown-budget'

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
    // Registered once, below, with its own tokenizer.
    underline: false,
  }),
  Link.configure({ openOnClick: false }),
  LocalUnderline,
  Image,
  LocalTaskList,
  TaskItem.configure({ nested: true }),
  LocalTable.configure({ resizable: false }),
  TableRow,
  TableCell,
  TableHeader,
]

const log = logger.child({ component: 'markdown' })

/** Singleton MarkdownManager - created once at module load */
const manager = new MarkdownManager({
  extensions: SERVER_EXTENSIONS,
  markedOptions: { gfm: true },
})
countManagerReading(manager)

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
  start: number
  end: number
}

/** Private-use characters the note does not hold, wrapped around each placeholder. */
interface Markers {
  open: string
  close: string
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
 * Each directive is swapped for a placeholder before the markdown is parsed
 * and turned into a mention node afterwards. The placeholder keeps the
 * directive's spaces, quotes, parentheses, angle brackets and backslashes where they are,
 * and starts and ends with punctuation as the directive does, so the line
 * around it reads as it would with the directive in place. It has no brackets,
 * so markdown never reads it as a link. In code it goes back to its own text.
 * A directive that does not come out as a mention (an image's alt, an
 * angle-bracket link target, a link's title, text markdown drops) is written
 * into the markdown as plain `@Name` instead, and the markdown is parsed once
 * more; every other mention is kept.
 * The ids are not checked here: callers resolve them against the team before
 * storing (see note-markdown.ts).
 */
export function noteMarkdownToTiptapJson(markdown: string): TiptapContent {
  const directives = findDirectives(markdown)
  if (directives.length === 0) return markdownToTiptapJson(markdown)
  const markers = pickMarkers(markdown)
  const first = parseWithMentions(markdown, directives, new Set(), markers)
  if (first.stranded.size === 0) return first.doc
  const second = parseWithMentions(markdown, directives, first.stranded, markers)
  // Writing a neighbour as text should not move a placed mention; if it ever
  // does, that one mention reads as `@Name` where it landed.
  return second.stranded.size === 0
    ? second.doc
    : writePlaceholdersAsText(second.doc, directives, markers)
}

/** Every directive outside a backslash escape, in order. */
function findDirectives(markdown: string): MentionDirective[] {
  const out: MentionDirective[] = []
  const pattern = new RegExp(MENTION_DIRECTIVE_SOURCE, 'g')
  for (let match = pattern.exec(markdown); match; match = pattern.exec(markdown)) {
    // An escaped `[` is text; look again just after it, so a directive its label runs into still counts.
    if (isEscaped(markdown, match.index)) {
      pattern.lastIndex = match.index + 1
      continue
    }
    const [raw, id, label] = match as unknown as [string, string, string | undefined]
    const nested = label?.indexOf(NESTED_DIRECTIVE_START) ?? -1
    const clean = nested >= 0 ? label?.slice(0, nested) : label
    out.push({
      raw,
      id,
      start: match.index,
      end: match.index + raw.length,
      ...(clean ? { label: clean } : {}),
    })
  }
  return out
}

/**
 * Parse the markdown with each directive as a placeholder, or, for those in
 * `asText`, as plain `@Name`. Returns the doc and the directives that did not
 * come out as exactly one mention.
 */
function parseWithMentions(
  markdown: string,
  directives: readonly MentionDirective[],
  asText: ReadonlySet<number>,
  markers: Markers
): { doc: TiptapContent; stranded: Set<number> } {
  let source = ''
  let last = 0
  directives.forEach((directive, index) => {
    source += markdown.slice(last, directive.start)
    source += asText.has(index)
      ? escapeMarkdown(mentionAsText(directive.label))
      : placeholder(markers, index, directive)
    last = directive.end
  })
  source += markdown.slice(last)
  const placed = new Set<number>()
  // Restore literal directives before a linked code span loses its code mark.
  const parsed = parseMarkdown(source, RUNTIME_CLOCK)
  const { doc } = prepareForEditor(restoreMentions(parsed, directives, markers, placed, false))
  const stranded = new Set<number>()
  directives.forEach((_directive, index) => {
    if (!asText.has(index) && !placed.has(index)) stranded.add(index)
  })
  return { doc, stranded }
}

/**
 * The directive characters a placeholder keeps where they are: the ones that
 * start, end or escape a link title or target. Every other character becomes `0`.
 */
const KEPT = String.raw`'"()<> \\`

/**
 * `%`, the open marker and the index, then the directive between `[@` and `]`
 * with every character but {@link KEPT} as `0`, then the close marker and `%`.
 * So `[@ id="p_1" label="O'Neil"]` becomes `%<open>0 00"000" 00000"0'000"<close>%`.
 * `%` is punctuation with no meaning in markdown, so emphasis next to the
 * placeholder opens and closes as it does next to the directive's brackets.
 */
function placeholder(markers: Markers, index: number, directive: MentionDirective): string {
  const body = directive.raw
    .slice('[@'.length, -']'.length)
    .replace(new RegExp(`[^${KEPT}]`, 'g'), '0')
  return `%${markers.open}${index}${body}${markers.close}%`
}

/** Backslash-escape the characters markdown could read as syntax inside `@Name`. */
function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_[\]()<>!|~&]/g, '\\$&')
}

/** The first two characters from the private-use area that the markdown does not hold. */
function pickMarkers(markdown: string): Markers {
  // A character reference (&#xE000;) decodes to its character, so it takes a marker too.
  const taken =
    markdown +
    markdown.replace(
      /&#(?:[xX]([0-9a-fA-F]{1,6})|(\d{1,7}));/g,
      (_m, hex?: string, dec?: string) => {
        const code = hex ? parseInt(hex, 16) : Number(dec)
        return code <= 0x10ffff ? String.fromCodePoint(code) : ''
      }
    )
  const free: string[] = []
  for (let code = 0xe000; free.length < 2; code++) {
    const char = String.fromCharCode(code)
    if (!taken.includes(char)) free.push(char)
  }
  const [open, close] = free as [string, string]
  return { open, close }
}

/** Write each placeholder still in the doc, whole or in part, as `@Name`. */
function writePlaceholdersAsText(
  doc: TiptapContent,
  directives: readonly MentionDirective[],
  markers: Markers
): TiptapContent {
  const start = new RegExp(`%?${markers.open}(\\d+)(?: [${KEPT}0]*(?:${markers.close}%?)?)?`, 'g')
  const rest = new RegExp(`[${KEPT}0]*${markers.close}%?`, 'g')
  const visit = (value: unknown): unknown => {
    if (typeof value === 'string') {
      return value
        .replace(start, (_m: string, index: string) =>
          mentionAsText(directives[Number(index)]?.label)
        )
        .replace(rest, '')
    }
    if (Array.isArray(value)) return value.map(visit)
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, visit(v)]))
    }
    return value
  }
  return visit(doc) as TiptapContent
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
  const pattern = new RegExp(`%${markers.open}(\\d+) [${KEPT}0]*${markers.close}%`, 'g')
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
 * Parse MCP and API markdown into trusted TipTap JSON. Check the source before
 * parsing and the document before storage. Keep the source as plain paragraphs
 * if parsing fails or exceeds a limit. Omit input and error messages from logs
 * because both may contain private text.
 */
export function markdownToTiptapJson(markdown: string): TiptapContent {
  return markdownToTiptapJsonBy(markdown, RUNTIME_CLOCK)
}

/** Scale the deadline for documents longer than the writer limit. */
export function deadlineMs(length: number): number {
  return DEADLINE_MS * Math.max(1, length / MAX_MARKDOWN_LENGTH)
}

/** Use the supplied clock to check the parse deadline in tests and measurements. */
export function markdownToTiptapJsonBy(markdown: string, clock: DeadlineClock): TiptapContent {
  return prepareForEditor(parseMarkdown(markdown, clock)).doc
}

/** Include the number of inline code spans whose formatting needed review. */
export function markdownToTiptapJsonWithReview(markdown: string) {
  return prepareForEditor(parseMarkdown(markdown, RUNTIME_CLOCK))
}

function parseMarkdown(markdown: string, clock: DeadlineClock): TiptapContent {
  if (markdown.length > MAX_PARSED_MARKDOWN_LENGTH || !fitsParser(markdown)) {
    return markdownAsPlainDoc(markdown)
  }
  const deadline: Deadline = { ms: deadlineMs(markdown.length), clock }
  let doc: TiptapContent
  try {
    doc = withRereadingLimit(
      rereadingLimit(markdown.length),
      () => manager.parse(markdown),
      deadline
    ) as TiptapContent
  } catch (error) {
    if (error instanceof DeadlineError) {
      log.warn(
        { markdown_length: markdown.length, deadline_ms: deadline.ms },
        'markdown took longer to parse than its deadline and is kept as plain text'
      )
    }
    // Skip the parser warning for expected recursion and read limits.
    if (!isOutOfStack(error) && !(error instanceof RereadingLimitError)) {
      log.warn(
        {
          markdown_length: markdown.length,
          error_name: error instanceof Error ? error.name : typeof error,
        },
        'the markdown parser threw an error it should not, and the markdown is kept as plain text'
      )
    }
    return markdownAsPlainDoc(markdown)
  }
  return exceedsStoredSize(doc, storedSizeLimit(markdown.length))
    ? markdownAsPlainDoc(markdown)
    : doc
}

/**
 * The Markdown manager can emit repeated marks, marks on inline code and
 * images outside a paragraph. The editor's schema allows none of them in the
 * saved document. Keep links clickable, otherwise preserve code over
 * emphasis. Walk the fresh parse in place without assuming a maximum nesting
 * depth.
 */
function prepareForEditor(doc: TiptapContent) {
  const pending = [doc]
  let simplifiedInlineCode = 0
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.type === 'codeBlock') {
      // Fence info strings may be unescaped by the parser. Only the email
      // converter can assign these special languages.
      const language = node.attrs?.language
      if (language === EMAIL_PRE_LANGUAGE || language === EMAIL_TEXT_LANGUAGE) {
        node.attrs = { ...node.attrs, language: null }
      }
    } else if (node.type === 'text' && node.marks && node.marks.length > 1) {
      const marks = new Map(node.marks.map((mark) => [mark.type, mark]))
      const code = marks.get('code')
      if (code && marks.size > 1) {
        simplifiedInlineCode++
        if (marks.has('link')) marks.delete('code')
        else {
          node.marks = [code]
          continue
        }
      }
      if (marks.size !== node.marks.length) node.marks = [...marks.values()]
    } else if (Array.isArray(node.content)) {
      for (const child of node.content) pending.push(child)
    }
  }
  return { doc: wrapBlockImages(doc), simplifiedInlineCode }
}

/** Too much recursion: a RangeError in most engines, an InternalError in Firefox. */
function isOutOfStack(error: unknown): boolean {
  return error instanceof RangeError || (error instanceof Error && error.name === 'InternalError')
}

/** The check before the parser. Markdown it cannot read is kept from the parser too. */
function fitsParser(markdown: string): boolean {
  try {
    return markdownFitsParser(markdown)
  } catch {
    return false
  }
}

/**
 * Serialize TipTap JSON to a markdown string.
 *
 * Used by the backfill script and potentially future export flows.
 * YouTube embeds and ResizableImage attrs are lossy - they become plain
 * links/images in markdown. The contentJson preserves the full fidelity.
 */
export function tiptapJsonToMarkdown(json: TiptapContent | JSONContent): string {
  return manager.serialize(tightenListImages(json as JSONContent))
}

/**
 * A list item's image paragraphs as bare images. Written as a paragraph, an
 * image is set off by a blank line, which the parser can read as the end of
 * the item and lose the image.
 */
function tightenListImages(node: JSONContent): JSONContent {
  if (!Array.isArray(node.content)) return node
  const inItem = node.type === 'listItem' || node.type === 'taskItem'
  return {
    ...node,
    content: node.content.map((child) => {
      const only = child?.type === 'paragraph' && child.content?.length === 1 && child.content[0]
      return inItem && only && only.type === 'image' ? only : child && tightenListImages(child)
    }),
  }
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
  const markdown = writeBounded(contentJson)?.markdown
  return markdown?.trim() ? markdown : fallback
}

/**
 * Produce the stored markdown projection for a freshly written contentJson
 * document. Unlike {@link contentJsonToMarkdown}, this always serializes the
 * current tree, including image-free structured-only edits, so the denormalized
 * `content` column cannot retain text from the previous version.
 *
 * `fallback` is the markdown the caller was sent with this document, or blank
 * when it was sent none. It is never the previous version's: an edit passes
 * that as `previous`, which is used only for a document that cannot be
 * written, has no text, and does hold an image or an embed, so that the copy
 * of such a document is not blank.
 */
export function projectContentJsonToMarkdown(
  contentJson: TiptapContent | JSONContent | null | undefined,
  fallback: string,
  previous = '',
  clock: DeadlineClock = RUNTIME_CLOCK
): string {
  if (!contentJson) return fallback
  const written = isReserializable(contentJson) ? writeBounded(contentJson, clock) : null
  return written ? written.markdown.trim() : fallbackFor(contentJson, fallback, previous)
}

/** Allow a separate deadline for writing a document as markdown. */
export const WRITE_DEADLINE_MS = 2 * deadlineMs(MAX_PARSED_MARKDOWN_LENGTH)

/**
 * Return null if serialization fails or exceeds a limit. Check the actual output
 * size as well as the estimate used before writing.
 */
function writeBounded(
  contentJson: TiptapContent | JSONContent,
  clock: DeadlineClock = RUNTIME_CLOCK
): { markdown: string } | null {
  try {
    if (writesTooLarge(contentJson as JSONContent)) return null
    const markdown = withDeadline(() => tiptapJsonToMarkdown(normalizeForMarkdown(contentJson)), {
      ms: WRITE_DEADLINE_MS,
      clock,
    })
    return wroteTooLarge(contentJson as JSONContent, markdown) ? null : { markdown }
  } catch (error) {
    if (error instanceof DeadlineError) {
      log.warn(
        { deadline_ms: WRITE_DEADLINE_MS },
        'a document took longer to write as markdown than its deadline and is not written as markdown'
      )
    }
    return null
  }
}

/**
 * What stands in for a document that was not written as markdown: the
 * caller's markdown for it, or with none the document's own text, so the
 * markdown copy of a document that has text is never blank. A document with
 * no text that holds an image or an embed keeps `previous`, the copy it had.
 */
function fallbackFor(
  contentJson: TiptapContent | JSONContent,
  fallback: string,
  previous: string
): string {
  if (fallback.trim()) return fallback
  try {
    const doc = contentJson as TiptapContent
    if (hasTextLeaf(doc)) return tiptapJsonToText(doc)
    return hasRestorableMediaNode(contentJson) || !isReserializable(contentJson)
      ? previous
      : fallback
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
  if (!node || typeof node !== 'object') return false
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
 * A markdown mention directive. The label may hold quotes (the client writes it
 * unescaped) but never runs into another directive's opening, and both it and
 * the attribute list are bounded, so the pattern costs time linear in the input
 * even on crafted text.
 */
const MENTION_DIRECTIVE =
  /\[@ id="[^"[]*"(?: label="((?:(?!\[@ id=")[\s\S]){0,512}?)")?(?: \w+="[^"[]*"){0,8}\]/g

/**
 * The opening of a directive the passes could not read (a name that holds an
 * opening, or a label too long to match). It reads as `@`, so the rest of the
 * label shows and the principal id never does.
 */
const MENTION_DIRECTIVE_OPENING = /\[@ id="[^"[]*"(?: label=")?/g

/** Passes over the text, so a directive written inside a label is read too. */
const MENTION_DIRECTIVE_PASSES = 3

/**
 * A markdown mention directive (`[@ id="..." label="Name"]`) read as `@Name`.
 * The directive may carry more attributes or no label at all; a directive
 * without a label reads as `@someone`. The principal id never survives.
 */
export function mentionDirectivesToText(markdown: string): string {
  let text = markdown
  for (let pass = 0; pass < MENTION_DIRECTIVE_PASSES; pass++) {
    const next = text.replace(
      MENTION_DIRECTIVE,
      (_directive, label?: string) => `@${label || 'someone'}`
    )
    if (next === text) break
    text = next
  }
  return text.replace(MENTION_DIRECTIVE_OPENING, '@')
}

/**
 * The same doc with each `mention` node replaced by its `@Label` text, for
 * output that leaves the product (a customer email), where the mention chip
 * and the principal id it carries mean nothing.
 */
export function mentionNodesToText<T extends JSONContent>(node: T): T {
  if (node.type === 'mention') {
    const label = (node.attrs?.label as string) || 'someone'
    return { type: 'text', text: `@${label}` } as T
  }
  if (!Array.isArray(node.content)) return node
  return { ...node, content: node.content.map(mentionNodesToText) }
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

/** An address or a link's words, in the form two of them are compared in. */
function comparableAddress(value: string): string {
  let text = value.trim()
  try {
    text = decodeURI(text)
  } catch {
    // Not a well-formed escape: compare it as written.
  }
  return text
    .replace(/^mailto:/i, '')
    .replace(/^https?:\/\//i, '')
    .replace(/\/$/, '')
    .toLowerCase()
}

const linkHrefOf = (node: TiptapContent): string | null => {
  if (node.type !== 'text') return null
  const href = node.marks?.find((mark) => mark.type === 'link')?.attrs?.href
  return typeof href === 'string' && href ? href : null
}

/**
 * An image as words: its description, when it has one, and its address. Only
 * a web address is written out: an inline `data:` image or a relative path is
 * of no use to the reader, and the first can be very long.
 */
function imageAsText(node: TiptapContent): TiptapContent {
  const rawSrc = typeof node.attrs?.src === 'string' ? node.attrs.src : ''
  const src = /^https?:\/\//i.test(rawSrc) ? rawSrc : ''
  const alt = typeof node.attrs?.alt === 'string' ? node.attrs.alt.trim() : ''
  const words = [alt, src].filter(Boolean).join(' ')
  return { type: 'text', text: words ? `[image: ${words}]` : '[image]' }
}

/**
 * The same tree with what plain words would lose written out: a link's
 * address in brackets after the link, and an image's address in place of the
 * image. A link is every neighbouring run that shares the address (bold words
 * or a line break inside a link split it into runs), and gets its address once,
 * after the last of them. An address that the link's own words already say (a bare URL, an
 * email address) is not repeated.
 */
function withAddressesWritten(node: TiptapContent): TiptapContent {
  if (TEXT_PLACEHOLDER_IMAGE_TYPES.has(node.type)) return imageAsText(node)
  if (!node.content) return node
  const out: TiptapContent[] = []
  const children = node.content
  let linkWords = ''
  children.forEach((child, index) => {
    out.push(withAddressesWritten(child))
    const href = linkHrefOf(child)
    if (!href) return
    linkWords += child.text ?? ''
    // A line break inside the link does not end it.
    let after = index + 1
    while (children[after]?.type === 'hardBreak') after++
    const next = children[after]
    if (next && linkHrefOf(next) === href) return
    if (comparableAddress(linkWords) !== comparableAddress(href)) {
      out.push({ type: 'text', text: ` (${href})` })
    }
    linkWords = ''
  })
  return { ...node, content: out }
}

const LIST_TYPES = new Set(['bulletList', 'orderedList', 'taskList'])

/** A list's items, each on a line of its own behind its marker. */
function listItemLines(list: TiptapContent): string[] {
  const first = Number(list.attrs?.start ?? 1)
  return (list.content ?? []).map((item, index) => {
    const marker = list.type === 'orderedList' ? `${first + index}.` : '-'
    return `${marker} ${tiptapJsonToText(item)}`
  })
}

/**
 * A rich doc read as the plain words a text-only email body shows. Every block
 * (a paragraph, a heading, a list item) is separated by a blank line, which is
 * how the email templates split paragraphs; a link and an image keep their
 * address (see {@link withAddressesWritten}).
 */
export function tiptapJsonToEmailText(json: TiptapContent | JSONContent): string {
  const doc = withAddressesWritten(json as TiptapContent)
  const blocks = (doc.content ?? []).flatMap((block) =>
    LIST_TYPES.has(block.type) ? listItemLines(block) : [tiptapJsonToText(block)]
  )
  return blocks.filter((block) => block.length > 0).join('\n\n')
}

/**
 * The `<` that opens something shaped like an HTML tag (`<your-api-key>`,
 * `<div>`), but not an autolink (`<https://...>`). The parser drops such a tag
 * and, for some, the words inside it; text that is going to be shown as plain
 * words keeps it instead, by way of a stand-in the parser leaves alone.
 */
const TAG_OPENING = /<(?=[A-Za-z/!?])(?![A-Za-z][A-Za-z0-9+.-]*:)/g
const TAG_OPENING_STAND_IN = ''

/** The opening of a link reference definition line (`[label]: address`). */
const REFERENCE_DEFINITION = /^( {0,3})\[(?=[^\]\n]+\]:)/
const CODE_FENCE = /^ {0,3}(```|~~~)/

/**
 * Markdown with its link reference definitions escaped, so the parser reads
 * each as a line of text. A definition is otherwise consumed without a trace,
 * and the reader of plain words loses the line. Lines of a fenced code block
 * are left alone.
 */
function withReferenceDefinitionsKept(markdown: string): string {
  let inFence = false
  return markdown
    .split('\n')
    .map((line) => {
      if (CODE_FENCE.test(line)) inFence = !inFence
      return inFence ? line : line.replace(REFERENCE_DEFINITION, '$1\\[')
    })
    .join('\n')
}

/**
 * Markdown read as the plain words a text-only email body shows: no emphasis
 * marks, heading hashes or link syntax (see {@link tiptapJsonToEmailText}).
 * The parse is not sanitized: only words are taken from it, and the sanitizer
 * would cut a deeply nested list short and rewrite addresses. Markdown that
 * cannot be parsed is returned as it came.
 */
export function markdownToEmailText(markdown: string): string {
  if (!markdown.trim()) return ''
  try {
    const prepared = withReferenceDefinitionsKept(markdown).replace(
      TAG_OPENING,
      TAG_OPENING_STAND_IN
    )
    const text = tiptapJsonToEmailText(markdownToTiptapJson(prepared))
    return text.replaceAll(TAG_OPENING_STAND_IN, '<') || markdown
  } catch {
    return markdown
  }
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
  // The addresses in the preformatted text of an email are links when it is
  // shown, so they count as links here. Only the email conversion stores such
  // a block (the sanitizer makes any other plain code); this is a second check.
  if (node.type === 'codeBlock' && node.attrs?.language === EMAIL_PRE_LANGUAGE) {
    const written = (node.content ?? []).map((child) => child.text ?? '').join('')
    return preTextLinks(written).some((href) => hrefIsExternalLink(href, origin))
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
