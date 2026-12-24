/**
 * Bound the work of reading and writing markdown. Check the source before parsing,
 * then measure the parsed document before storage. If either check fails, keep
 * the original text in plain paragraphs. Estimate output size before serialization.
 * The browser also loads this module, so keep it free of server-only imports.
 */

import type { JSONContent } from '@tiptap/core'
import type { TiptapContent } from '@/lib/server/db'
import { MAX_TIPTAP_NODES } from '@/lib/server/sanitize-tiptap'

/** Extra table cells allowed for rows with omitted values. */
export const FREE_TABLE_CELLS = 1_000

/** Maximum nesting a single line can introduce. */
export const MAX_LINE_NESTING = 100

/** Count each line once per enclosing quote or list item. */
export const MAX_NESTED_LINES = 600_000

/** Character budget for reading quote continuations. */
export const MAX_QUOTE_REREADING = 16_000_000

/** Line budget for copying quote continuations. */
export const MAX_QUOTE_COPYING = 100_000_000

/** Stored size scales with source length plus a fixed allowance. */
export const STORED_SIZE_PER_CHARACTER = 256
export const FREE_STORED_SIZE = 256 * 1024

/** Allow for formatting and padding when estimating the serialized size. */
export const WRITTEN_SIZE_PER_HELD = 4
export const FREE_WRITTEN_SIZE = 256 * 1024

/** Weight repeated characters by the square of the run length. */
export const FREE_RUN_COST = 50_000_000
export const RUN_COST_PER_CHARACTER = 64

/** The most table cells markdown of `length` characters may ask for. */
export function tableCellLimit(length: number): number {
  return length + FREE_TABLE_CELLS
}

/** The most a document parsed from markdown of `length` characters may measure. */
export function storedSizeLimit(length: number): number {
  return length * STORED_SIZE_PER_CHARACTER + FREE_STORED_SIZE
}

const SPACE = 0x20
const TAB = 0x09
const PIPE = 0x7c
const GREATER_THAN = 0x3e

/** The parser reads a carriage return as the end of a line too. */
const LINE_END = /\r\n|\r|\n/

/** A line that ends a table: empty, or spaces only. A line of tabs is a row. */
const TABLE_END = /^ *$/

/** What a quote or list item puts before its content: `>`, a bullet, a number. A table can sit inside either. */
const CONTAINER_PREFIX = /^(?:[ \t>]|[-+*][ \t]|\d{1,9}[.)][ \t])*/

/** The line under a table header, such as `|---|:-:|`: only pipes, dashes, colons and spaces. */
const TABLE_DIVIDER = /^[ \t|:-]*$/

/** A rule such as `- - -` or `* * *`, alone or in a quote: three or more of one mark and nothing else. It opens no list. */
const SPACED_RULE = /^[ \t>]*([-*])(?:[ \t]*\1){2,}[ \t]*$/

/** A line with nothing on it but spaces and tabs: it ends no quote or list item it is indented under. */
const BLANK_LINE = /^[ \t]*$/

/** The quote marks a line starts with, and the bullets and numbers of list items among them. */
const QUOTE_MARKS = /^(?:[ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+|>))*/

/** A list item after a line's first quote mark, and any more that follow it: a bullet or a number, then a space or the end of the line. */
const LIST_ITEM_IN_QUOTE = /^(?:[ \t]*>)*[ \t]*(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/

/** True when `line`, marked as inside a quote, opens a list item in it. */
function opensQuotedList(line: string): boolean {
  return LIST_ITEM_IN_QUOTE.test(line.slice(line.indexOf('>') + 1))
}

/** How many quotes `line` is marked as inside. */
function quoteMarks(line: string): number {
  const marks = QUOTE_MARKS.exec(line)![0]
  let count = 0
  for (let at = marks.indexOf('>'); at !== -1; at = marks.indexOf('>', at + 1)) count++
  return count
}

/** A bullet or a number at the start of a list item. */
const LIST_MARKER = /(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$)/y

/**
 * How many columns `line` gives a table if it is the divider under a header,
 * or 0 if it cannot be one. As the parser counts them: one more than the
 * pipes between the cells, a pipe at either end being a border.
 */
function dividerColumns(line: string): number {
  if (!line.includes('-')) return 0
  const prefix = CONTAINER_PREFIX.exec(line)![0]
  const divider = line.slice(prefix.length).trimEnd()
  if (!TABLE_DIVIDER.test(divider)) return 0
  let pipes = 0
  for (let i = 0; i < divider.length; i++) if (divider.charCodeAt(i) === PIPE) pipes++
  // A divider without a pipe is one column wide, which no row can add to.
  if (pipes === 0) return 0
  let columns = pipes + 1
  if (divider.endsWith('|')) columns--
  // `- | -` is a divider of two columns as well as a list item holding `| -`:
  // after a bullet the first pipe may not be a border.
  if (divider.startsWith('|') && !prefix.includes('-')) columns--
  return columns
}

/**
 * How many quotes and list items `line` opens one inside the next before its
 * text starts. Stops counting just past the limit.
 */
function lineNesting(line: string): number {
  let depth = 0
  let quotes = 0
  let i = 0
  while (depth <= MAX_LINE_NESTING) {
    while (line.charCodeAt(i) === SPACE || line.charCodeAt(i) === TAB) i++
    if (line.charCodeAt(i) === GREATER_THAN) {
      quotes++
      i++
    } else {
      LIST_MARKER.lastIndex = i
      const marker = LIST_MARKER.exec(line)
      if (!marker) break
      i += marker[0].length
    }
    depth++
  }
  // A long rule looks like that many bullets; only the quotes around it nest.
  return depth > quotes && depth > MAX_LINE_NESTING && SPACED_RULE.test(line) ? quotes : depth
}

export interface MarkdownScan {
  /** At least as many table cells as the parser would build. */
  tableCells: number
  /** The most quotes and list items any one line opens inside each other. */
  nesting: number
  /** At least as many lines as the parser reads inside quotes and list items written on a line, each counted once for each level. */
  nestedLines: number
  /** At least as many characters as the parser reads again for lines of text that carry on a quote holding another quote or a list. */
  quoteRereading: number
  /** At least as many lines as the parser copies for lines of text that carry on a quote holding neither. */
  quoteCopying: number
}

/**
 * Count what the parser would have to build from `markdown`, in one pass over
 * its lines.
 *
 * A table ends at an empty line at the latest, so each run of lines between
 * empty ones is counted on its own: if any of its lines could be the divider
 * under a table header, every other line of the run counts as a row as wide
 * as the widest such divider. Rows need no pipes to be given every column,
 * and the lines may sit in a quote or a list item. This reads more loosely
 * than the parser does, so it never counts fewer cells than the parser
 * builds for a table of two or more columns.
 */
export function scanMarkdown(markdown: string): MarkdownScan {
  let tableCells = 0
  let nesting = 0
  let nestedLines = 0
  let quoteRereading = 0
  let quoteCopying = 0
  let runLines = 0
  let runColumns = 0
  let runLength = 0
  let runCarriedQuotes = 0
  let runCarriedPlainQuotes = 0
  // The levels the line being read may be inside, from the lines before it.
  let depth = 0
  let afterBlank = true
  let quotesAbove = 0
  // The most quotes a line of the run is marked as inside, and whether one of them holds a list.
  let runQuotes = 0
  let runQuotedList = false
  const endRun = (): void => {
    if (runColumns > 0) tableCells += runColumns * (runLines - 1)
    quoteRereading += runCarriedQuotes * runLength
    quoteCopying += runCarriedPlainQuotes * runLines
    runLines = 0
    runColumns = 0
    runLength = 0
    runCarriedQuotes = 0
    runCarriedPlainQuotes = 0
    quotesAbove = 0
    runQuotes = 0
    runQuotedList = false
  }
  for (const line of markdown.split(LINE_END)) {
    const blank = BLANK_LINE.test(line)
    const startsAfresh = afterBlank
    afterBlank = blank
    // A blank line is inside whatever the line before it was.
    if (blank) nestedLines += depth
    if (TABLE_END.test(line)) {
      endRun()
      continue
    }
    runLines++
    runLength += line.length + 1
    runColumns = Math.max(runColumns, dividerColumns(line))
    if (blank) continue
    const own = nesting <= MAX_LINE_NESTING ? lineNesting(line) : 0
    nesting = Math.max(nesting, own)
    // Text at the margin after a blank line is inside nothing, and a marked
    // line there is inside what it opens. Any other line may carry on, or
    // sit inside, what the lines before it opened.
    const atMargin = line.charCodeAt(0) !== SPACE && line.charCodeAt(0) !== TAB
    depth = startsAfresh && atMargin ? own : Math.max(depth, own)
    nestedLines += depth
    // A line marked as inside fewer quotes than the line above carries the
    // others on. The parser reads the run again when a quote above it holds
    // another, or a list: a line carried on stays inside what the lines
    // above it opened, so any line of the run so far may be the one.
    const quotes = quoteMarks(line)
    if (quotes < quotesAbove) {
      if (runQuotes > 1 || runQuotedList) runCarriedQuotes++
      else runCarriedPlainQuotes++
    }
    quotesAbove = quotes
    runQuotes = Math.max(runQuotes, quotes)
    runQuotedList ||= quotes > 0 && opensQuotedList(line)
  }
  endRun()
  return { tableCells, nesting, nestedLines, quoteRereading, quoteCopying }
}

/** Spaces in a row that a link's address may hold: no-break ones and the like, which do not end it. */
const MAX_ADDRESS_SPACES = 1_000
const ADDRESS_SPACES = /[^\S \t\r\n]{2,}/g

/** Check the spacing limit for link addresses. */
function hasSpacedAddress(markdown: string): boolean {
  if (!markdown.includes('](')) return false
  for (const [run] of markdown.matchAll(ADDRESS_SPACES)) {
    if (run.length > MAX_ADDRESS_SPACES) return true
  }
  return false
}

/** True when the parser may read `markdown`: its tables, its nesting, its quotes and its links are within their limits. */
export function markdownFitsParser(markdown: string): boolean {
  if (hasSpacedAddress(markdown)) return false
  const scan = scanMarkdown(markdown)
  return (
    scan.tableCells <= tableCellLimit(markdown.length) &&
    scan.nesting <= MAX_LINE_NESTING &&
    scan.nestedLines <= MAX_NESTED_LINES &&
    scan.quoteRereading <= MAX_QUOTE_REREADING &&
    scan.quoteCopying <= MAX_QUOTE_COPYING
  )
}

/**
 * Estimate JSON size without serializing. Count shared values at each occurrence
 * and stop as soon as the estimate exceeds the limit.
 */
export function exceedsStoredSize(doc: JSONContent, limit: number): boolean {
  let size = 0
  const pending: unknown[] = [doc]
  while (pending.length > 0) {
    const value = pending.pop()
    if (typeof value === 'string') {
      size += value.length + 2
    } else if (Array.isArray(value)) {
      size += 2 + value.length
      for (const item of value) pending.push(item)
    } else if (value && typeof value === 'object') {
      size += 2
      for (const [key, item] of Object.entries(value)) {
        size += key.length + 4
        pending.push(item)
      }
    } else {
      size += 4
    }
    if (size > limit) return true
  }
  return false
}

const childrenOf = (node: JSONContent): JSONContent[] =>
  Array.isArray(node?.content) ? node.content : []

/** The length of the strings among an attribute bag's values: addresses, titles. */
function attrsSize(attrs: unknown): number {
  let size = 0
  if (attrs && typeof attrs === 'object') {
    for (const value of Object.values(attrs)) if (typeof value === 'string') size += value.length
  }
  return size
}

/** What a node or a mark adds besides its strings: a `<br>`, a pair of marks, a bullet. */
const MARKUP_SIZE = 4

/** What each level of quote or list item writes at the start of every line inside it. */
const LINE_PREFIX_SIZE = 2

/** Nodes whose children are blocks, each written on lines of its own with a blank line between. */
const BLOCK_PARENTS = new Set([
  'doc',
  'blockquote',
  'bulletList',
  'orderedList',
  'taskList',
  'listItem',
  'taskItem',
])

/** Nodes that start every line inside them with their own marks. */
const LINE_PREFIXING = new Set(['blockquote', 'listItem', 'taskItem'])

export interface WrittenSize {
  /** What the document holds: its text, its addresses and titles, and a little for each node and mark. */
  held: number
  /** About what the markdown serializer writes for it, or builds on the way when that is more. */
  written: number
}

interface Measure extends WrittenSize {
  /** Line breaks inside the node as written. */
  breaks: number
  /** About what is written for it inside a table cell, where every run of spaces and lines is one space. */
  inCell: number
  /** The tables in it, each with its padding, which a table inside a cell is built with and then loses. */
  padded: number
}

function countLineBreaks(text: string): number {
  let count = 0
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) count++
  return count
}

function measureNode(node: JSONContent): Measure {
  if (!node || typeof node !== 'object') {
    return { held: 0, written: 0, breaks: 0, inCell: 0, padded: 0 }
  }
  let own = attrsSize(node.attrs)
  let breaks = 0
  if (typeof node.text === 'string') {
    own += node.text.length
    breaks = countLineBreaks(node.text)
  } else {
    own += MARKUP_SIZE
    if (node.type === 'hardBreak') breaks = 1
  }
  if (Array.isArray(node.marks)) {
    for (const mark of node.marks) own += MARKUP_SIZE + attrsSize(mark?.attrs)
  }

  if (node.type === 'table') return measureTable(node, own)

  let held = own
  let written = own
  let inCell = own
  let padded = 0
  const blocks = BLOCK_PARENTS.has(node.type ?? '')
  for (const child of childrenOf(node)) {
    const inner = measureNode(child)
    held += inner.held
    written += inner.written
    inCell += inner.inCell
    breaks += inner.breaks
    padded += inner.padded
    if (blocks) {
      written += 2
      inCell += 2
      breaks += 2
    }
  }
  if (LINE_PREFIXING.has(node.type ?? '')) {
    written += LINE_PREFIX_SIZE * (breaks + 1)
    inCell += LINE_PREFIX_SIZE * (breaks + 1)
  }
  return { held, written, breaks, inCell, padded }
}

/**
 * A table is written with every cell as wide as the widest of its column,
 * at three characters or more each and three between them, under a divider
 * of dashes as wide.
 *
 * A cell is one line whatever it holds, with every run of spaces in it
 * written as one. So a table inside a cell loses its padding but keeps its
 * divider: it is written at about twice the width of its rows, and the table
 * around it pads every row to that.
 */
function measureTable(table: JSONContent, own: number): Measure {
  let held = own
  let unpadded = 0
  let padded = 0
  const rows = childrenOf(table)
  const widths: number[] = []
  for (const row of rows) {
    held += MARKUP_SIZE
    unpadded += 2
    childrenOf(row).forEach((cell, column) => {
      const inner = measureNode(cell)
      const width = Math.max(3, inner.inCell)
      held += inner.held
      padded += inner.padded
      unpadded += width + 3
      widths[column] = Math.max(widths[column] ?? 3, width)
    })
  }
  // A row is its cells, three characters between each, and its ends; the divider is one more.
  const rowWidth = widths.reduce((sum, width) => sum + width + 3, 2)
  const written = (rows.length + 1) * rowWidth
  return {
    held,
    written,
    breaks: rows.length + 1,
    inCell: unpadded + rowWidth,
    padded: padded + written,
  }
}

/**
 * Measure `doc` as the markdown serializer would write it, give or take.
 * Total on any shape of document, since stored and client-written ones are
 * measured too: one nested too deeply to measure counts as written without
 * end.
 */
export function measureWritten(doc: JSONContent): WrittenSize {
  try {
    const { held, written, padded } = measureNode(doc)
    return { held, written: Math.max(written, padded) }
  } catch {
    return { held: 0, written: Infinity }
  }
}

/** Two or more spaces of any kind, line ends included, or two or more backslashes. */
const RUN = /\s{2,}|\\{2,}/g

/** Check all strings together so a run spanning adjacent nodes counts as one. */
function hasLongRuns(doc: JSONContent): boolean {
  const strings: string[] = []
  const pending: unknown[] = [doc]
  while (pending.length > 0) {
    const value = pending.pop()
    if (typeof value === 'string') strings.push(value)
    else if (value && typeof value === 'object') {
      const entries = Object.entries(value)
      for (let i = entries.length - 1; i >= 0; i--) {
        const [key, item] = entries[i]!
        if (key !== 'type') pending.push(item)
      }
    }
  }
  const text = strings.join('')
  let cost = -RUN_COST_PER_CHARACTER * text.length
  for (const [run] of text.matchAll(RUN)) {
    cost += run.length * run.length
    if (cost > FREE_RUN_COST) return true
  }
  return false
}

/** The most a document holding `held` may come to as markdown. */
export function writtenSizeLimit(held: number): number {
  return held * WRITTEN_SIZE_PER_HELD + FREE_WRITTEN_SIZE
}

/** Check the estimated output size and the serializer's work budget. */
export function writesTooLarge(doc: JSONContent): boolean {
  const { held, written } = measureWritten(doc)
  return written > writtenSizeLimit(held) || hasLongRuns(doc)
}

/** True when `markdown`, written from `doc`, came to more than `writesTooLarge` allows. */
export function wroteTooLarge(doc: JSONContent, markdown: string): boolean {
  if (markdown.length <= FREE_WRITTEN_SIZE) return false
  return markdown.length > writtenSizeLimit(measureWritten(doc).held)
}

/**
 * The document for markdown the parser does not read: each block of lines
 * becomes a paragraph and each line a line of text, written as it was typed.
 *
 * A stored document holds `maxNodes` nodes and a sanitized one drops what
 * comes after. When the lines need more, the lines that fit are followed by
 * one code block holding all the rest, which is three nodes however many
 * lines it has, so no line is lost.
 */
export function markdownAsPlainDoc(
  markdown: string,
  maxNodes: number = MAX_TIPTAP_NODES
): TiptapContent {
  // Trailing spaces mark a line break in markdown; leading ones are kept.
  const lines = markdown.split(LINE_END).map((line) => line.trimEnd())

  // Each block of lines, as [first line, line after the last].
  const blocks: Array<[number, number]> = []
  let start = -1
  for (let i = 0; i <= lines.length; i++) {
    const blank = i === lines.length || lines[i]!.trim().length === 0
    if (!blank && start === -1) start = i
    if (blank && start !== -1) {
      blocks.push([start, i])
      start = -1
    }
  }

  // The document is one node; a paragraph of n lines is 2n: itself, its lines and the breaks between them.
  const nodesOf = ([from, to]: [number, number]): number => 2 * (to - from)
  const needed = blocks.reduce((sum, block) => sum + nodesOf(block), 1)
  const room = needed <= maxNodes ? maxNodes : maxNodes - 2

  const paragraphOf = (from: number, to: number): TiptapContent => {
    const paragraph: TiptapContent[] = []
    for (let i = from; i < to; i++) {
      if (paragraph.length > 0) paragraph.push({ type: 'hardBreak' })
      paragraph.push({ type: 'text', text: lines[i]! })
    }
    return { type: 'paragraph', content: paragraph }
  }

  const content: TiptapContent[] = []
  let nodes = 1
  for (const block of blocks) {
    if (nodes + nodesOf(block) > room) {
      // The start of a block that does not fit whole still reads as a paragraph.
      const split = block[0] + Math.max(0, Math.floor((room - nodes) / 2))
      if (split > block[0]) content.push(paragraphOf(block[0], split))
      const rest = lines.slice(split).join('\n').trimEnd()
      content.push({ type: 'codeBlock', content: [{ type: 'text', text: rest }] })
      break
    }
    nodes += nodesOf(block)
    content.push(paragraphOf(block[0], block[1]))
  }
  return { type: 'doc', content }
}
