/**
 * Bound the input passed to extension tokenizers and track parser work.
 * Keep the stock token semantics except where documented in tokenizeTable.
 * The browser also loads this module, so keep it free of server-only imports.
 */

import type { JSONContent, MarkdownToken, MarkdownTokenizer } from '@tiptap/core'
import { MarkdownManager } from '@tiptap/markdown'
import { Table, preprocessTablePipes } from '@tiptap/extension-table'
import TaskItem from '@tiptap/extension-task-item'
import TaskList from '@tiptap/extension-task-list'
import Underline from '@tiptap/extension-underline'
import StarterKit from '@tiptap/starter-kit'

type Tokenize = MarkdownTokenizer['tokenize']
type Tokens = Parameters<Tokenize>[1]
type TokenizerHelper = Parameters<Tokenize>[2]
type Token = ReturnType<Tokenize>

// Both extensions define a tokenizer; the manager would have nothing to register otherwise.
const stockTable = Table.config.markdownTokenizer!
const stockTaskList = TaskList.config.markdownTokenizer!
const stockUnderline = Underline.config.markdownTokenizer!

/** A tokenizer an extension gives the parser, or the function that tells it where one could start. */
type ExtensionFunction = (this: unknown, ...args: unknown[]) => unknown

/** One of the parser's own rules for a block: what it finds at the start of the text. */
type BlockRule = (this: { lexer: unknown }, src: string) => MarkdownToken | undefined

/** The parts of the parser library this module reaches into. */
interface ParserLibrary {
  /** The options every parse is run with, replaced whenever an extension is registered. */
  defaults: {
    extensions?: {
      block?: ExtensionFunction[]
      inline?: ExtensionFunction[]
      startBlock?: ExtensionFunction[]
      startInline?: ExtensionFunction[]
    }
  }
  Tokenizer: { prototype: { list: BlockRule; blockquote: BlockRule } }
  Lexer: {
    prototype: { blockTokens: (this: unknown, ...args: unknown[]) => unknown }
    rules: {
      block: {
        gfm: {
          table: RegExp
          lheading: RegExp
          paragraph: RegExp
          blockquote: RegExp
          html: RegExp
        }
      }
      inline: {
        gfm: {
          emStrongRDelimAst: RegExp
          emStrongRDelimUnd: RegExp
          delRDelim: RegExp
          link: RegExp
          tag: RegExp
          text: RegExp
          _backpedal: RegExp
          blockSkip: RegExp
          anyPunctuation: RegExp
          reflinkSearch: RegExp
        }
      }
    }
  }
}

/**
 * The parser's own rules, as every manager in the process uses them. The
 * library is not a dependency of this app, so it is reached through a
 * manager, which is built here with no extensions and changes nothing.
 */
const LIBRARY = new MarkdownManager().instance as unknown as ParserLibrary
const RULES = LIBRARY.Lexer.rules

/** Where a table starts and which lines it takes. */
const TABLE_RULE = RULES.block.gfm.table
/** A heading written as a line of text over a line of `=` or `-`. */
const UNDERLINED_HEADING_RULE = RULES.block.gfm.lheading
/** A paragraph: every line up to one that starts another block. */
const PARAGRAPH_RULE = RULES.block.gfm.paragraph
/** A quote: every line marked `>`, and the lines of text that carry on from one. */
const QUOTE_RULE = RULES.block.gfm.blockquote
/** A block of HTML: a tag, a comment or the like at the start of a line, and what follows to the next blank line. */
const HTML_RULE = RULES.block.gfm.html
/** A link or an image written in full: `[text](address)`. */
const LINK_RULE = RULES.inline.gfm.link
/** A tag in a run of text: an element's, a comment, a processing instruction, a declaration or character data. */
const TAG_RULE = RULES.inline.gfm.tag
/** Where a bare web address ends, short of the punctuation after it. */
const ADDRESS_END_RULE = RULES.inline.gfm._backpedal
/** The links, code, tags and escapes in a run of text, which the parser masks before it looks for emphasis. */
const MASK_RULES = [
  RULES.inline.gfm.reflinkSearch,
  RULES.inline.gfm.anyPunctuation,
  RULES.inline.gfm.blockSkip,
]
/** The searches for closing emphasis and strikethrough. */
const CLOSING_RULES = [
  RULES.inline.gfm.emStrongRDelimAst,
  RULES.inline.gfm.emStrongRDelimUnd,
  RULES.inline.gfm.delRDelim,
]

/** The line under a table header: dashes, colons, pipes and spaces, with a dash and a pipe. As the stock tokenizer tests it. */
const TABLE_DIVIDER = /^[ \t|:]*-[ \t|:-]*$/

/**
 * The second line of `src` if it could be the divider under a table header,
 * else null. Null too when a blank line follows the first line, or there is
 * no second line.
 */
function dividerLine(src: string): string | null {
  const firstEnd = src.indexOf('\n')
  if (firstEnd === -1) return null
  const secondEnd = src.indexOf('\n', firstEnd + 1)
  const second = src.slice(firstEnd + 1, secondEnd === -1 ? src.length : secondEnd)
  return TABLE_DIVIDER.test(second) && second.includes('|') ? second : null
}

/** Where a table could start in `src`: at 0 when its first two lines are a header and a divider. */
function startTable(src: string): number {
  const firstEnd = src.indexOf('\n')
  if (firstEnd === -1 || dividerLine(src) === null) return -1
  return src.lastIndexOf('|', firstEnd) === -1 ? -1 : 0
}

/** `src` up to its `count`th line end, or all of it when it has fewer lines. */
function firstLines(src: string, count: number): string {
  let end = -1
  for (let line = 0; line < count; line++) {
    end = src.indexOf('\n', end + 1)
    if (end === -1) return src
  }
  return src.slice(0, end)
}

/**
 * Read a table whose code spans hold pipes: `` `a | b` `` in a cell is one
 * cell, not two. The pipes inside code spans are escaped and the table read
 * again by the parser's own table rule; any other table is left to that rule
 * directly.
 *
 * The stock tokenizer escapes and re-reads everything up to the next blank
 * line. This one takes only the lines the parser's table rule would, which
 * is the same table. The results differ only where a line with a pipe in a
 * code span comes after the table's own lines and before the next blank
 * line. The stock tokenizer re-reads from the table through that line, and
 * in doing so loses text that this one keeps:
 *
 * - the line straight after the table, when that line ended it (a rule, a
 *   heading, a list item, a line of HTML);
 * - inside a list item or a quote, where text is taken a line at a time,
 *   the text between a line that looks like a divider and the line with the
 *   code span.
 */
function tokenizeTable(src: string, tokens: Tokens, helper: TokenizerHelper): Token {
  if (dividerLine(src) === null) return undefined
  const match = TABLE_RULE.exec(src)
  if (!match) return undefined

  // The stock tokenizer stops at the first blank line, before the rule is applied.
  const blank = match[0].indexOf('\n\n')
  const table = blank === -1 ? match[0] : match[0].slice(0, blank)
  const escaped = preprocessTablePipes(table)
  if (escaped === table) return undefined

  // Read again with the pipes escaped. This tokenizer is offered the escaped
  // text too, finds nothing left to escape, and leaves it to the parser.
  const token = helper.blockTokens(escaped)[0]
  if (token?.type !== 'table' || !token.raw) return undefined

  // Escaping adds no lines, so the token's line count is the table's in `src`.
  const raw = firstLines(src, token.raw.split('\n').length)
  return { ...token, raw }
}

/** Number of copied lines that count as one unit of parser work. */
const LINE_COPY_DISCOUNT = 16

/** A task list item, as the stock tokenizer matches one line. */
const TASK_ITEM = /^(\s*)([-+*])\s+\[([ xX])\]\s+(.*)$/

/** The start of a task list item, as the stock tokenizer's `start` looks for it. */
const TASK_ITEM_START = /^\s*[-+*]\s+\[([ xX])\]\s+/

/** A line the parser reads as blank: nothing on it but spaces and tabs. */
const PARSER_BLANK_LINE = /^[ \t]*$/

/** The end of the line starting at `from`. */
function lineEnd(src: string, from: number): number {
  const end = src.indexOf('\n', from)
  return end === -1 ? src.length : end
}

/** How far a line is indented, as the stock tokenizer counts it. */
function indentOf(line: string): number {
  return /^\s*/.exec(line)![0].length
}

/**
 * Where the first line of `src` starts that the parser does not read as
 * blank, or -1 when it has none.
 */
function firstLineWithText(src: string): number {
  let from = 0
  let end = lineEnd(src, 0)
  while (PARSER_BLANK_LINE.test(src.slice(from, end))) {
    if (end === src.length) return -1
    from = end + 1
    end = lineEnd(src, from)
  }
  return from
}

/**
 * Charge the parse under way what reading a list will cost. With no
 * parse counting, a list that costs more than a parse's flat allowance is
 * not read.
 */
function chargeList(cost: number): void {
  if (chargeParse) chargeParse(cost)
  else if (cost > FREE_REREADING) throw new RereadingLimitError()
}

/**
 * Read a task list with the stock tokenizer, given only the lines it can
 * use. It skips blank lines and wants an item first. From there it takes
 * items, and under each the lines indented further than the item. It stops
 * at the first line indented no further that is not an item, or that follows
 * a blank line. The source is cut after that line, which the stock tokenizer
 * looks at and does not take, so it reads the same lines either way.
 *
 * Use the parser's blank line rules before the list and the stock tokenizer's
 * rules inside it. Estimate work before handing the list to the tokenizer
 * because the deadline can only be checked between calls.
 */
function tokenizeTaskList(src: string, tokens: Tokens, helper: TokenizerHelper): Token {
  // Blank lines before the list are part of it.
  let from = firstLineWithText(src)
  if (from === -1) return undefined
  let end = lineEnd(src, from)
  let item = TASK_ITEM.exec(src.slice(from, end))
  if (!item) return undefined

  let itemIndent = item[1].length
  // The task items the line being read is inside, by how far each is indented.
  const open = [itemIndent]
  // The line being read, counted from the first item, and the blank lines just above it.
  let line = 0
  let blankLines = 0
  // The blank lines an item goes on after, and the sum of their line numbers,
  // each counted once for each task item it is inside; and the looks through
  // the runs they are in.
  let blanks = 0
  let blanksAt = 0
  let looks = 0
  // What the stock tokenizer re-reads in a list of `lines` lines.
  const cost = (lines: number): number =>
    Math.ceil((blanks * lines - blanksAt) / LINE_COPY_DISCOUNT) + looks
  while (end < src.length) {
    from = end + 1
    end = lineEnd(src, from)
    line++
    const text = src.slice(from, end)
    if (text.trim() === '') {
      blankLines++
      continue
    }
    const indent = indentOf(text)
    if (indent > itemIndent) {
      // The item goes on after the blank lines.
      blanks += open.length * blankLines
      blanksAt += (open.length * blankLines * (2 * line - blankLines - 1)) / 2
      looks += (open.length * blankLines * (blankLines + 1)) / 2
      blankLines = 0
      while (open.length > 1 && open[open.length - 1]! >= indent) open.pop()
      if (TASK_ITEM.test(text)) open.push(indent)
      continue
    }
    item = blankLines > 0 ? null : TASK_ITEM.exec(text)
    if (!item) {
      chargeList(cost(line + 1))
      return stockTaskList.tokenize(src.slice(0, end), tokens, helper)
    }
    itemIndent = item[1].length
    open.length = 0
    open.push(itemIndent)
  }
  chargeList(cost(line + 1))
  return stockTaskList.tokenize(src, tokens, helper)
}

/**
 * Limit the tokenizer to table lines and normalize spacing before rendering
 * each cell on one line.
 */
export const LocalTable = Table.extend({
  renderMarkdown(node, helpers, context) {
    return Table.config.renderMarkdown!.call(
      this,
      node,
      {
        ...helpers,
        renderChildren: (nodes, separator) =>
          helpers.renderChildren(nodes, separator).replace(/[ \t]{2,}/g, ' '),
      },
      context
    )
  },
  markdownTokenizer: { ...stockTable, start: startTable, tokenize: tokenizeTable },
})

/**
 * Check the first nonblank line using the same rules as the parser.
 */
function startTaskList(src: string): number {
  const from = firstLineWithText(src)
  if (from === -1) return -1
  return TASK_ITEM_START.test(src.slice(from, lineEnd(src, from) + 1)) ? 0 : -1
}

/** The task list extension, offered only the lines a task list can use. */
export const LocalTaskList = TaskList.extend({
  markdownTokenizer: { ...stockTaskList, start: startTaskList, tokenize: tokenizeTaskList },
})

/** The tag that opens an underline, as the stock tokenizer tests for it. */
const UNDERLINE_OPEN = /^<u>/i

/**
 * Matches nothing, and reads nothing. The underline tokenizer hands it the
 * text the stock tokenizer has just read, so that the count attached to it
 * for the length of a parse can charge for that text (see
 * `withRereadingLimit`). With no count attached the call does nothing.
 */
const UNDERLINE_READ_RULE = /(?!)/y

/**
 * Read an underline with the stock tokenizer, and count what it read. From
 * the opening tag it reads on for the closing one, past code spans and
 * escaped characters, to the end of the text when there is none. The next
 * opening tag has it read the same text again.
 */
function tokenizeUnderline(src: string, tokens: Tokens, helper: TokenizerHelper): Token {
  if (!UNDERLINE_OPEN.test(src)) return undefined
  const token = stockUnderline.tokenize(src, tokens, helper)
  UNDERLINE_READ_RULE.exec(token?.raw ?? src)
  return token
}

/** Text already stops before `<`, so the underline tokenizer needs no separate search. */
export const LocalUnderline = Underline.extend({
  markdownTokenizer: {
    ...stockUnderline,
    start: () => -1,
    tokenize: tokenizeUnderline,
  },
})

/** A run of text the parser gives among blocks, holding its inline tokens. */
function isBlockText(token: MarkdownToken): boolean {
  return token.type === 'text' && !!token.tokens?.length
}

/**
 * Read runs of text among a list item's blocks as paragraphs. In a tight list
 * the parser gives the text after a nested list, a heading or a code block as
 * a `text` token. The stock items write its source into the document as it
 * stands.
 */
function textAsParagraphs(tokens: MarkdownToken[]): MarkdownToken[] {
  return tokens.map((token) => (isBlockText(token) ? { ...token, type: 'paragraph' } : token))
}

/** Reads which lines a list takes without parsing what is in them. */
const LINES_ONLY = {
  inlineTokens: () => [],
  blockTokens: () => [],
} as unknown as TokenizerHelper

/** What could be an ordered item: its indent, and its marker with the space after it. */
const ORDERED_ITEM = /^(\s*)([a-z\d]+[.)]\s)/i

/** The end of a line, before one that starts with the mark of a quote. */
const NEXT_QUOTE_LINE = /\n {0,3}>/

/** A line that opens or closes a code fence, after any bullets it is the text of. */
const FENCE = /^\s*(`{3,}(?!.*`)|~{3,})/

/** The markers of the lists and quotes a line starts, which can be several: `- 1. > a`. */
const CONTAINER_MARKERS = /^\s*(?:(?:[-+*]|[a-z\d]+[.)])(?:\s+|$)|>\s*)+/i
const CONTAINER_MARKER = /[-+*>.)]/g

/** A character for private use that `text` does not have, if there is one. */
function unusedCharacter(text: string): string | undefined {
  for (let code = 0xe000; code <= 0xf8ff; code++) {
    const character = String.fromCharCode(code)
    if (!text.includes(character)) return character
  }
  return undefined
}

/**
 * Read an ordered list whose items do not line up, as when numbers are
 * aligned on the right:
 *
 *      9. Nine
 *     10. Ten
 *
 * The stock tokenizer takes the first item of a list, or of a nested list, to
 * be the one furthest left, and loses those that are not in line with that.
 * Indent an item further left than the first of its list to match it, along
 * with the lines under it, and hand that to the stock tokenizer. A list it
 * reads in full is given to it as it is.
 *
 * One wide indent can be added to every line that follows, and each list or
 * quote a line is inside copies it again. Charge for all of that before adding
 * any spaces.
 */
function tokenizeOrderedList(
  stock: MarkdownTokenizer,
  src: string,
  tokens: Tokens,
  helper: TokenizerHelper
): Token {
  // The list can end sooner than the stock tokenizer says, so only read on while it goes on.
  let list: ListLines | undefined
  let end = -1
  for (let count = LIST_LINES; ; count *= 4) {
    for (let line = 0; line < count && end < src.length; line++) end = lineEnd(src, end + 1)
    list = readOrderedList(stock, src.slice(0, end))
    if (!list) return undefined
    if (end === src.length || list.lines.length < count) break
    end = -1
  }
  const { lines, shifts, added, numbered, mark } = list
  if (numbered.size === 0 && shifts.every((shift) => shift === 0))
    return stock.tokenize(src, tokens, helper)
  chargeList(added)
  const aligned = lines
    .map((line, i) => {
      const shift = shifts[i]!
      const moved = shift < 0 ? line.slice(-shift) : ' '.repeat(shift) + line
      return numbered.has(i) ? hideNumber(moved, mark) : moved
    })
    .join('\n')
  const unmarked = (text: string) => text.replaceAll(mark, '')
  const reader = mark
    ? {
        ...helper,
        inlineTokens: (text: string) => helper.inlineTokens(unmarked(text)),
        blockTokens: (text: string) => helper.blockTokens(unmarked(text)),
      }
    : helper
  const token = stock.tokenize(aligned, tokens, reader)
  return token && { ...token, raw: lines.join('\n') }
}

/** How many lines of a list to read first. */
const LIST_LINES = 16

/** The lines of an ordered list, and how to give them to the stock tokenizer. */
type ListLines = {
  lines: string[]
  /** How many spaces to add to each line, or to take off it. */
  shifts: number[]
  /** The spaces that adds, once for each copy made of them. */
  added: number
  /** The lines in a code fence that would be read as items, and the character that hides them. */
  numbered: Set<number>
  mark: string
}

/** Put `mark` before the number a line starts with, so that it does not read as an item. */
function hideNumber(line: string, mark: string): string {
  return line.replace(/^\s*/, (indent) => indent + mark)
}

/**
 * Read the lines of the ordered list that `src` starts with: see `tokenizeOrderedList`.
 * Without `fences`, a numbered line in a code fence is read as an item.
 */
function readOrderedList(
  stock: MarkdownTokenizer,
  src: string,
  fences = true
): ListLines | undefined {
  const taken = stock.tokenize(src, [], LINES_ONLY)?.raw
  if (!taken) return undefined
  // The lists the line being read is in. An item indented further than `reach` starts a new one.
  const open: { reach: number; indent: number; shift: number }[] = []
  let shift = 0
  let added = 0
  // The most lists and quotes the line being read can be in, inside its numbered
  // item. Only another numbered item is sure to end them. One inside another has
  // its marker further right, so count the columns with a marker since the item
  // began. The item's own line and the first with a marker under it lose their
  // indent, so count each marker on those.
  let unindented = 0
  let underItem = false
  const columns = new Set<number>()
  // Where the text of the numbered item being read starts.
  let content = 0
  // The code fence the line being read is in, and how far a line of it is indented at least.
  let fence: { marks: string; indent: number; deeper: number } | null = null
  // A tab counts as one space here, so lines under an item with one in an indent stay as they are.
  const tabbed = new Set<number>()
  const extras: number[] = []
  const itemOf: number[] = []
  let current = 0
  // Whether a list, quote or fence under the item started left of the item's text. The
  // stock tokenizer takes the whole indent off that line, so the lines after it stay as
  // they are, in line with it.
  let shallow = false
  const numbered = new Set<number>()
  const lines = taken.split('\n')
  const shifts = lines.map((line, i) => {
    const blank = line.trim() === ''
    if (fence && !blank && indentOf(line) < fence.indent) fence = null
    const match = ORDERED_ITEM.exec(line)
    const reads = match && stock.tokenize(line, [], LINES_ONLY) ? match : null
    const item = fence ? null : reads
    if (fence && reads) numbered.add(i)
    const from = fence
    if (fence) {
      const close = FENCE.exec(line)?.[1]
      if (close?.startsWith(fence.marks) && line.trim() === close) fence = null
    } else if (!item && fences) {
      const marks = FENCE.exec(line)?.[1]
      if (marks) {
        // The stock tokenizer takes the whole indent off the first line under an item
        // and not off the rest. Up to three spaces are the fence's own to remove.
        const deeper = indentOf(line) - content
        const own = unindented + columns.size === 0 && deeper > 0 && deeper <= 3
        fence = { marks, indent: Math.min(indentOf(line), content), deeper: own ? deeper : 0 }
      }
    }
    if (item) {
      const indent = item[1].length
      content = indent + item[2].length
      current = i
      while (open.length > 1 && indent <= open[open.length - 2]!.reach) open.pop()
      const list = open[open.length - 1]
      if (!list || indent > list.reach) {
        shift = list?.shift ?? 0
        open.push({ reach: indent, indent: indent + shift, shift })
      } else {
        shift = list.indent - indent
        list.shift = shift
        // From here a nested list starts where this item's text does.
        if (shift > 0) list.reach = Math.min(indent + item[2].length - 1, list.indent)
      }
    }
    const spaces = shift > 0 && (item || /^\s+\S/.test(line)) ? shift : 0
    const markers = [...(CONTAINER_MARKERS.exec(line)?.[0] ?? '').matchAll(CONTAINER_MARKER)]
    if (item) {
      unindented = markers.length - 1
      underItem = false
      columns.clear()
    } else if (!underItem) {
      unindented += markers.length
      underItem = markers.length > 0
    } else {
      for (const marker of markers) columns.add(marker.index)
    }
    added += spaces * (open.length + unindented + columns.size)
    // The stock tokenizer takes one space too few off a line under an item: it
    // counts the item's number and the space after it, and not the mark between.
    const under = !item && !blank && /^ +/.test(line) ? /^ +/.exec(line)![0].length - content : -1
    const extra = under < 0 ? 0 : 1 + Math.min(under, (from ?? fence)?.deeper ?? 0)
    if (!item && !blank && /^\s*\t/.test(line)) tabbed.add(current)
    if (item) shallow = false
    else if (!from && under < 0 && line.startsWith(' ') && (markers.length > 0 || FENCE.test(line)))
      shallow = true
    extras.push(shallow ? 0 : extra)
    itemOf.push(current)
    return spaces
  })
  extras.forEach((extra, i) => {
    if (!tabbed.has(itemOf[i]!)) shifts[i]! -= extra
  })
  if (numbered.size === 0) return { lines, shifts, added, numbered, mark: '' }
  const mark = unusedCharacter(taken)
  if (!mark) return readOrderedList(stock, src, false)
  // With those lines hidden, the list can end before text it would have gone on to.
  const hidden = lines.map((line, i) => (numbered.has(i) ? hideNumber(line, mark) : line))
  const read = stock.tokenize(hidden.join('\n'), [], LINES_ONLY)!.raw!.split('\n').length
  return { lines: lines.slice(0, read), shifts, added, numbered, mark }
}

/**
 * The starter kit, with lists that keep the formatting of every run of text in
 * an item, and code blocks that are kept when their fence is indented.
 */
export const LocalStarterKit = StarterKit.extend({
  addExtensions() {
    return this.parent!().map((extension) => {
      if (extension.name === 'listItem') {
        return extension.extend({
          parseMarkdown(token, helpers) {
            const parse = this.parent!
            const [first, ...rest] = token.tokens ?? []
            if (!first || !isBlockText(first)) {
              return parse({ ...token, tokens: textAsParagraphs(token.tokens ?? []) }, helpers)
            }
            // The stock item keeps the formatting of the text it starts with only
            // when no paragraph follows, so it is given that text on its own.
            const item = parse({ ...token, tokens: [first] }, helpers) as JSONContent
            const parseBlocks = helpers.parseBlockChildren ?? helpers.parseChildren
            return { ...item, content: [...item.content!, ...parseBlocks(textAsParagraphs(rest))] }
          },
        })
      }
      if (extension.name === 'codeBlock') {
        return extension.extend({
          // A fence may be indented by up to three spaces, as it often is in a
          // list. The stock node drops the block unless its source starts with
          // the fence itself. The parser's own text has too much or none of that
          // indent removed, so take it off the source: up to as many spaces from
          // each line as the fence has, and never a tab.
          parseMarkdown(token, helpers) {
            const { raw = '', text } = token
            const [, indent, fence] = /^( {1,3})(```|~~~)/.exec(raw) ?? []
            if (!indent) return this.parent!(token, helpers)
            const spaces = new RegExp(`^ {1,${indent.length}}`)
            // Blank lines at the end of an unclosed fence can be missing from the
            // source. Take those from the parser's own text, which has the indent
            // removed only under backticks.
            const source = raw.split('\n').slice(1)
            const code =
              text &&
              text
                .split('\n')
                .map((line, i) =>
                  source[i] === undefined && fence === '```'
                    ? line
                    : (source[i] ?? line).replace(spaces, '')
                )
                .join('\n')
            return this.parent!({ ...token, raw: raw.trimStart(), text: code }, helpers)
          },
        })
      }
      if (extension.name === 'orderedList') {
        const stock: MarkdownTokenizer = extension.config.markdownTokenizer!
        const markdownTokenizer: MarkdownTokenizer = {
          ...stock,
          tokenize: (src, tokens, helper) => tokenizeOrderedList(stock, src, tokens, helper),
        }
        return extension.extend({ markdownTokenizer }).extend({
          parseMarkdown(token, helpers) {
            const items = token.items?.map((item) =>
              item.tokens ? { ...item, tokens: textAsParagraphs(item.tokens) } : item
            )
            return this.parent!({ ...token, items }, helpers)
          },
        })
      }
      return extension
    })
  },
})

/** The task item, reading the text among its nested blocks as the other lists do. */
export const LocalTaskItem = TaskItem.extend({
  parseMarkdown(token, helpers) {
    const { nestedTokens } = token
    return this.parent!(
      nestedTokens ? { ...token, nestedTokens: textAsParagraphs(nestedTokens) } : token,
      helpers
    )
  },
})

/**
 * The parser shares a single budget across rules and tokenizers. Start with a
 * fixed allowance and add a capped amount based on the source length. Weight
 * reads and copies separately. Stop at the limit and keep the source as plain text.
 */
export const FREE_REREADING = 4_000_000
export const REREADING_PER_CHARACTER = 64
export const REREADING_GROWS_TO = 32_768
const CLOSING_LOOK_COST = 8
const QUICK_READ_DISCOUNT = 32
const TITLE_READ_DISCOUNT = 4
const TABLE_LINE_COST = 32
const QUOTE_LINE_COST = 4
const QUOTED_LIST_DISCOUNT = 4
const LONG_QUOTE = 5_000
const LONG_QUOTE_LINE_COST = 24
const MANAGER_READ_DISCOUNT = 4
const MASK_DISCOUNT = 256
const SEARCH_COPY_DISCOUNT = 128
const ADDRESS_RUN_DISCOUNT = 16

/** Check the spacing limit before a link address. */
const LINK_GAP = /\]\(\s{101}/

/**
 * Backslashes a link's title may hold: `[text](address "title")`. One with
 * more is not a title, and what it was written in is not a link.
 */
export const LINK_TITLE_ESCAPES = 1_000

/**
 * The three ways a title is written, as the link rule reads each, and the
 * same read a run at a time. The rule takes one step for each character up
 * to the mark that closes the title, a backslash and that mark after it as
 * one. Read as runs of characters with a backslash between, it is the same
 * title, and the steps are as many as its backslashes.
 */
const TITLES = [
  ['"(?:\\\\"?|[^"\\\\])*"', `"[^"\\\\]*(?:\\\\"?[^"\\\\]*){0,${LINK_TITLE_ESCAPES}}"`],
  ["'(?:\\\\'?|[^'\\\\])*'", `'[^'\\\\]*(?:\\\\'?[^'\\\\]*){0,${LINK_TITLE_ESCAPES}}'`],
  ['\\((?:\\\\\\)?|[^)\\\\])*\\)', `\\([^)\\\\]*(?:\\\\\\)?[^)\\\\]*){0,${LINK_TITLE_ESCAPES}}\\)`],
] as const

/**
 * The link rule, reading a title a run at a time, or null if the parser's
 * rule is not written as this expects. It finds what the parser's rule
 * finds, but for a title of more than `LINK_TITLE_ESCAPES` backslashes.
 */
export const LINK_BY_RUNS = ((): RegExp | null => {
  const source = TITLES.reduce<string | null>(
    (rule, [byCharacter, byRun]) =>
      rule !== null && rule.split(byCharacter).length === 2
        ? rule.replace(byCharacter, () => byRun)
        : null,
    LINK_RULE.source
  )
  return source === null ? null : new RegExp(source, LINK_RULE.flags)
})()

/**
 * The link rule up to the mark that opens a title, or null if the parser's
 * rule is not written as this expects. Where it has a match, the link rule
 * goes on to read a title.
 */
export const LINK_TITLE_OPEN = ((): RegExp | null => {
  const title = LINK_RULE.source.indexOf(`(${TITLES[0][0]}`)
  if (title === -1) return null
  try {
    return new RegExp(`${LINK_RULE.source.slice(0, title)}["'(])`, LINK_RULE.flags)
  } catch {
    return null
  }
})()

/** Read longer heading candidates as paragraphs on every runtime. */
export const HEADING_READ_LIMIT = 8_000

/** The table rule from where its rows start: the header and divider lines come before. */
const TABLE_ROWS = '(?:\\n((?:(?!'

/**
 * The paragraph rule, stopping before a table it tells from the table's
 * header and divider lines alone, or null if the parser's rule is not
 * written as this expects.
 *
 * A paragraph ends at a line that starts a table. To find out, the parser's
 * rule reads the whole table from that line, rows and all, though the header
 * and the divider under it are a table whatever follows them. Then the table
 * rule reads the same rows. Where the two lines are not a table after all
 * (their columns do not match), the next such pair is read from in the same
 * way, by both rules.
 */
export const PARAGRAPH_TO_TABLE_START = ((): RegExp | null => {
  const tableRule = TABLE_RULE.source.slice(1)
  const rows = tableRule.indexOf(TABLE_ROWS)
  if (!TABLE_RULE.source.startsWith('^') || rows === -1) return null
  if (!PARAGRAPH_RULE.source.includes(tableRule)) return null
  const tableStart = `${tableRule.slice(0, rows)}(?:\\n|$)`
  return new RegExp(
    PARAGRAPH_RULE.source.replace(tableRule, () => tableStart),
    PARAGRAPH_RULE.flags
  )
})()

/** The start of a quote, as the quote rule wants it: the rule then has a match. */
const QUOTE_START = /^ {0,3}>/

/**
 * The header and divider lines of a table, as the table rule wants them. The
 * rule needs no more to have a match: the rows may be none.
 */
export const TABLE_START = /^ *[^\n ].*\n {0,3}(?:\| *)?:?-+:? *(?:\| *:?-+:? *)*(?:\| *)?(?:\n|$)/

/** Where the HTML rule reads on to the end of a block: the next blank line, or the end of the text. */
const HTML_BLOCK_END = '[\\s\\S]*?(?:(?:\\n[ \t]*)+\\n|$)'

/**
 * The HTML rule with those ends taken off, or null if the parser's rule is
 * not written as this expects. Whatever it matches starts a block of HTML,
 * and the rule has a match there: the end of the text ends any block.
 */
export const HTML_BLOCK_START = ((): RegExp | null => {
  if (!HTML_RULE.source.includes(HTML_BLOCK_END)) return null
  return new RegExp(HTML_RULE.source.split(HTML_BLOCK_END).join(''), HTML_RULE.flags)
})()

/**
 * How far from its end `text` last has a mark that could open a link's
 * title, a space or a line end before it. Further than any text when it has
 * none.
 */
function lastTitleMark(text: string): number {
  for (let at = text.length - 1; at > 0; at--) {
    const mark = text.charCodeAt(at)
    if (mark !== 0x22 && mark !== 0x27 && mark !== 0x28) continue
    const before = text.charCodeAt(at - 1)
    if (before === 0x20 || before === 0x09 || before === 0x0a) return text.length - at + 1
  }
  return Infinity
}

/** How many lines `text` is. */
function lineCount(text: string): number {
  let lines = 1
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) lines++
  return lines
}

/** The re-reading a parse of markdown of `length` characters may do. */
export function rereadingLimit(length: number): number {
  return FREE_REREADING + Math.min(length, REREADING_GROWS_TO) * REREADING_PER_CHARACTER
}

/** Thrown out of a parse that re-read more than its limit. */
export class RereadingLimitError extends Error {
  constructor(message = 'markdown parser re-reading limit reached') {
    super(message)
    this.name = 'RereadingLimitError'
  }
}

/**
 * Processor time budget in milliseconds. Deadlines are checked between calls,
 * so individual rules and tokenizers still need their own limits.
 */
export const DEADLINE_MS = 1_000

/** The clocks a deadline is told the time by. */
export interface DeadlineClock {
  /** Milliseconds on a clock that only goes forward. Read at every check, so it has to be quick. */
  now(): number
  /**
   * Milliseconds of processor time used so far, where the runtime can tell.
   * Read only once `now` says the time is up. On a busy machine a parse can
   * be kept waiting for longer than the deadline while using little of it.
   */
  cpu?(): number
}

/** How long a parse or a write may take, and the clocks that say how long it has taken. */
export interface Deadline {
  ms: number
  clock: DeadlineClock
}

/** Processor time by the thread where the runtime counts it, else by the process. */
function processorClock(): DeadlineClock['cpu'] {
  const runtime = (
    globalThis as {
      process?: {
        threadCpuUsage?: () => { user: number; system: number }
        cpuUsage?: () => { user: number; system: number }
      }
    }
  ).process
  const usage =
    typeof runtime?.threadCpuUsage === 'function'
      ? () => runtime.threadCpuUsage!()
      : typeof runtime?.cpuUsage === 'function'
        ? () => runtime.cpuUsage!()
        : null
  if (!usage) return undefined
  try {
    usage()
  } catch {
    return undefined
  }
  return () => {
    const { user, system } = usage()
    return (user + system) / 1_000
  }
}

/** The runtime's own clocks. A browser has no processor clock, and goes by the time alone. */
export const RUNTIME_CLOCK: DeadlineClock = Object.freeze({
  now: () => performance.now(),
  cpu: processorClock(),
})

/** The deadline every parse and every write runs under, unless it is given another. */
export const DEADLINE: Deadline = Object.freeze({ ms: DEADLINE_MS, clock: RUNTIME_CLOCK })

/** Thrown out of a parse, or a write, that took longer than its deadline. */
export class DeadlineError extends RereadingLimitError {
  constructor() {
    super('markdown deadline reached')
    this.name = 'DeadlineError'
  }
}

/**
 * A check to call wherever work can be stopped: it throws `DeadlineError`
 * once `deadline` has passed, and at every call after that, so that code
 * which catches the error and carries on is stopped again. With no deadline
 * it does nothing.
 */
function deadlineCheck(deadline: Deadline | null): () => void {
  if (!deadline) return () => {}
  const { ms, clock } = deadline
  const cpuStarted = clock.cpu?.() ?? 0
  let due = clock.now() + ms
  let passed = false
  return () => {
    if (!passed) {
      const now = clock.now()
      if (now <= due) return
      if (clock.cpu) {
        // Time passed while another program had the processor does not count:
        // look again once what is left of the deadline could have been used.
        const used = clock.cpu() - cpuStarted
        if (used <= ms) {
          due = now + (ms - used)
          return
        }
      }
      passed = true
    }
    throw new DeadlineError()
  }
}

/**
 * Adds to the count of the parse under way, and checks its deadline, or does
 * nothing when none is counting.
 */
let chargeParse: ((cost: number) => void) | null = null

/** A tag that opens, and one that closes, as the manager tells them in a paragraph. */
const OPENING_TAG = /^<\s*([\w-]+)(?:\s|>|\/|$)/
const CLOSING_TAG = /^<\/\s*([\w-]+)/

/**
 * How many tokens the manager looks at for closing tags that are not there,
 * or a few more: it skips a tag inside one that is closed. A tag that is
 * closed is looked for once, and what is between is not looked at again.
 */
function unclosedTagLooks(tokens: readonly MarkdownToken[]): number {
  const closed = new Set<string>()
  let looks = 0
  for (let i = tokens.length - 1; i >= 0; i--) {
    const token = tokens[i]!
    if (token.type !== 'html') continue
    const raw = token.raw ?? token.text ?? ''
    const closing = CLOSING_TAG.exec(raw)
    if (closing) {
      closed.add(closing[1]!.toLowerCase())
      continue
    }
    const opening = raw.endsWith('/>') ? null : OPENING_TAG.exec(raw)
    if (opening && !closed.has(opening[1]!.toLowerCase())) looks += tokens.length - 1 - i
  }
  return looks
}

/** The characters the manager reads looking for blank lines at the end of each token. */
function blankLineReads(tokens: readonly MarkdownToken[]): number {
  let reads = 0
  for (const token of tokens) {
    if (token.type === 'space' || !token.raw) continue
    for (const [gap] of token.raw.matchAll(/\n\s+/g)) {
      reads += gap.length * (gap.split('\n').length - 1)
    }
  }
  return reads
}

/**
 * Make `manager` count two things it re-reads itself, after the parser's
 * rules are done: see `FREE_REREADING`. Both methods are called for every
 * run of blocks and of text, through the manager, at every level.
 *
 * Make it check the deadline as well, there and at every node it writes as
 * markdown (see `DEADLINE_MS`).
 */
export function countManagerReading(manager: MarkdownManager): void {
  const counted = manager as unknown as {
    parseInlineTokens(tokens: MarkdownToken[]): JSONContent[]
    parseTokens(tokens: MarkdownToken[], emptyParagraphs?: boolean): JSONContent[]
    renderNodeToMarkdown(...args: unknown[]): string
    encodeTextForMarkdown(...args: unknown[]): string
  }
  const { parseInlineTokens, parseTokens, renderNodeToMarkdown, encodeTextForMarkdown } = counted
  // Every node is written through one of these two: a text, or any other.
  counted.renderNodeToMarkdown = (...args) => {
    chargeParse?.(0)
    return renderNodeToMarkdown.apply(manager, args)
  }
  counted.encodeTextForMarkdown = (...args) => {
    chargeParse?.(0)
    return encodeTextForMarkdown.apply(manager, args)
  }
  counted.parseInlineTokens = (tokens) => {
    chargeParse?.(Math.ceil(unclosedTagLooks(tokens) / MANAGER_READ_DISCOUNT))
    return parseInlineTokens.call(manager, tokens)
  }
  counted.parseTokens = (tokens, emptyParagraphs) => {
    chargeParse?.(emptyParagraphs ? Math.ceil(blankLineReads(tokens) / MANAGER_READ_DISCOUNT) : 0)
    return parseTokens.call(manager, tokens, emptyParagraphs)
  }
}

/** A blank line, or a line of `=` or `-` as the underlined heading rule wants it: whichever comes first. */
const BLANK_OR_UNDERLINE = /\n(?:\n| {0,3}(?:=+|-+) *(?:\n|$))/

/**
 * Run `parse`, adding up the parser's re-reading, and throw
 * `RereadingLimitError` out of it once that passes `limit`.
 *
 * The parser shares its rules across the whole process, so the counting is
 * attached to them only for the length of this call and taken off again
 * whatever happens. Parsing is synchronous: nothing else runs in between.
 */
export function withRereadingLimit<T>(
  limit: number,
  parse: () => T,
  deadline: Deadline | null = DEADLINE
): T {
  return countRereading(limit, parse, deadline).result
}

/**
 * Run `write`, which writes a document as markdown through a manager made
 * to check (see `countManagerReading`), and throw `DeadlineError` out of it
 * once `deadline` has passed.
 */
export function withDeadline<T>(write: () => T, deadline: Deadline | null = DEADLINE): T {
  const checkDeadline = deadlineCheck(deadline)
  const outer = chargeParse
  chargeParse ??= checkDeadline
  try {
    return write()
  } finally {
    chargeParse = outer
  }
}

/**
 * The re-reading `parse` does with no limit on it, for tests and
 * measurement. A parse inside it is counted here and not stopped.
 */
export function measureRereading(parse: () => unknown): number {
  return countRereading(Infinity, parse, null).reread
}

/** The characters an email address may hold before its `@`: a run of them, and one. */
const ADDRESS_RUN = /[a-zA-Z0-9.!#$%&'*+/=?_`{|}~-]*/y
const ADDRESS_CHARACTER = /[a-zA-Z0-9.!#$%&'*+/=?_`{|}~-]/

/** How far the parser's rule for quotes has read one, once it reads the block the quote ends with again. */
interface QuoteRead {
  /** The quote, as the rule found it in the source. */
  text: string
  /** What was left of it after the block last read again, or null while there is none. */
  left: string | null
  /** What the rule read of that since, in turn. */
  linesRead: string[]
}

/** A further line of a quote with nothing on it but its `>`. */
const EMPTY_QUOTE_LINE = /\n {0,3}>[ \t]*(?=\n|$)/y

function readAgain(quote: QuoteRead, src: string, block: MarkdownToken): void {
  quote.left = src.slice(block.raw!.length)
  quote.linesRead = []
}

/**
 * The part of a quote its rule read. The rule only stops at the end of a
 * line, and drops the `>` of a line but never the line, so the lines it had
 * left are as many as the source has after that part. A quote in it can stop
 * before empty lines that are still this one's: left out, they would start
 * another quote, and take in the text after them.
 */
function quoteSource({ text, left, linesRead }: QuoteRead): string {
  // What was left starts in the line the block stopped in, and so does the first piece read of it.
  let lines = lineCount(left!) - (linesRead.length ? 0 : 1)
  for (const piece of linesRead) lines -= lineCount(piece)
  let end = text.length
  while (text[end - 1] === '\n') end--
  for (; lines > 0; lines--) end = text.lastIndexOf('\n', end - 1)
  EMPTY_QUOTE_LINE.lastIndex = end
  while (EMPTY_QUOTE_LINE.test(text)) end = EMPTY_QUOTE_LINE.lastIndex
  return text.slice(0, end)
}

function countRereading<T>(
  limit: number,
  parse: () => T,
  deadline: Deadline | null
): { result: T; reread: number } {
  let reread = 0
  const checkDeadline = deadlineCheck(deadline)
  const charge = (cost: number) => {
    checkDeadline()
    reread += cost
    if (reread > limit) throw new RereadingLimitError()
  }
  const exec = RegExp.prototype.exec

  function closingLook(this: RegExp, text: string): RegExpExecArray | null {
    charge(CLOSING_LOOK_COST)
    // The first look for this delimiter: the text was copied for it.
    if (this.lastIndex === 0) charge(Math.ceil(text.length / SEARCH_COPY_DISCOUNT))
    return exec.call(this, text)
  }
  // The rule needs a line of `=` or `-` under the text, and cannot reach one
  // past a blank line. With none before the next blank line it cannot match.
  function underlinedHeading(this: RegExp, text: string): RegExpExecArray | null {
    const stop = BLANK_OR_UNDERLINE.exec(text)
    charge(1 + Math.ceil((stop ? stop.index : text.length) / QUICK_READ_DISCOUNT))
    if (!stop || stop[0] === '\n\n') return null
    if (stop.index > HEADING_READ_LIMIT) return null
    charge(stop.index)
    return exec.call(this, text)
  }
  // The quote whose rule is running, unless the parser is reading the blocks in
  // it: only then does a call of a rule come from the quote's.
  let quoteRead: QuoteRead | null = null
  // Each of these four has a match whenever the text starts as it wants.
  // Finding none there, the engine gave up on the rule.
  function paragraph(this: RegExp, text: string): RegExpExecArray | null {
    const found = exec.call(PARAGRAPH_TO_TABLE_START ?? this, text)
    if (!found && text.length > 0 && text[0] !== '\n') throw new RereadingLimitError()
    return found
  }
  function quote(this: RegExp, text: string): RegExpExecArray | null {
    const found = exec.call(this, text)
    if (found) {
      if (quoteRead) quoteRead.text = found[0]
      const lines = lineCount(found[0])
      charge(
        found[0].length + lines * (lines > LONG_QUOTE ? LONG_QUOTE_LINE_COST : QUOTE_LINE_COST)
      )
    } else if (QUOTE_START.test(text)) throw new RereadingLimitError()
    return found
  }
  function html(this: RegExp, text: string): RegExpExecArray | null {
    const found = exec.call(this, text)
    if (!found && HTML_BLOCK_START && exec.call(HTML_BLOCK_START, text)) {
      throw new RereadingLimitError()
    }
    return found
  }
  // Text found to hold no such gap; what the rule is handed next is most often the end of it.
  let gapless = ''
  // How far from the end of that text the last mark that could open a title
  // is, a space or a line end before it. Further than any text when it has none.
  let lastTitleOpen = Infinity
  // What the link rule reads of `text` to find a title and to read it: up
  // to the mark that opens one, at the rate of an address, and from there
  // to the mark that closes it, or to the end of the text, at a title's.
  function titleRead(text: string): number {
    if (!LINK_TITLE_OPEN) return Math.ceil(text.length / TITLE_READ_DISCOUNT)
    if (text.length < lastTitleOpen) return 0
    const open = exec.call(LINK_TITLE_OPEN, text)
    if (!open) return 0
    const from = open[0].length
    const mark = text[from - 1] === '(' ? ')' : text[from - 1]!
    // A mark after a backslash does not have to close the title.
    let end = from - 1
    for (let escaped = 0; escaped <= LINK_TITLE_ESCAPES; escaped++) {
      end = text.indexOf(mark, end + 1)
      if (end === -1) break
      if (text[end - 1] !== '\\') break
    }
    const title = (end === -1 ? text.length : end) - from
    return Math.ceil(from / QUICK_READ_DISCOUNT) + Math.ceil(title / TITLE_READ_DISCOUNT)
  }
  // What the rule read: the link it found, or everything while finding none.
  function link(this: RegExp, text: string): RegExpExecArray | null {
    const opens = text.startsWith('[') || text.startsWith('![')
    if (opens && !gapless.endsWith(text)) {
      charge(Math.ceil(text.length / QUICK_READ_DISCOUNT))
      if (LINK_GAP.test(text)) throw new RereadingLimitError()
      gapless = text
      lastTitleOpen = lastTitleMark(text)
    }
    const found = exec.call(LINK_BY_RUNS ?? this, text)
    if (opens) {
      charge(
        Math.ceil((found ? found[0].length : text.length) / QUICK_READ_DISCOUNT) + titleRead(text)
      )
    }
    return found
  }
  // A comment, a processing instruction, a declaration and character data
  // each go on to a mark that closes them, and the rule reads on for it to
  // the end of the text when there is none. What it read: the tag it
  // found, or everything while finding none.
  function tag(this: RegExp, text: string): RegExpExecArray | null {
    const found = exec.call(this, text)
    if (text.startsWith('<?') || text.startsWith('<!')) {
      charge(Math.ceil((found ? found[0].length : text.length) / QUICK_READ_DISCOUNT))
    }
    return found
  }
  function mask(this: RegExp, text: string): RegExpExecArray | null {
    const found = exec.call(this, text)
    if (found) charge(Math.ceil(text.length / MASK_DISCOUNT))
    return found
  }
  function addressEnd(this: RegExp, text: string): RegExpExecArray | null {
    charge(Math.ceil(text.length / QUICK_READ_DISCOUNT))
    return exec.call(this, text)
  }
  // Handed the text the underline tokenizer read. It never matches.
  function underlineRead(this: RegExp, text: string): RegExpExecArray | null {
    charge(text.length)
    return null
  }
  // The tokenizer here asks the rule where a table ends, and the parser then
  // asks it the same of the same text. The second answer is the first.
  let tableText: string | null = null
  let tableFound: RegExpExecArray | null = null
  function table(this: RegExp, text: string): RegExpExecArray | null {
    if (text === tableText) return tableFound
    const found = exec.call(this, text)
    if (found) charge(found[0].length + lineCount(found[0]) * TABLE_LINE_COST)
    else if (TABLE_START.test(text)) throw new RereadingLimitError()
    tableText = text
    tableFound = found
    return found
  }

  // Charge for the unread suffix, applying the address discount when there is no @.
  function addressText(this: RegExp, text: string): RegExpExecArray | null {
    const found = exec.call(this, text)
    if (!found || found[0].length === text.length) return found
    const end = found[0].length
    if (end > 1 && !ADDRESS_CHARACTER.test(text[end - 1]!)) return found
    ADDRESS_RUN.lastIndex = end
    const left = exec.call(ADDRESS_RUN, text)![0].length
    charge(end === 1 ? left : Math.ceil(left / ADDRESS_RUN_DISCOUNT))
    return found
  }
  // A rule already counting belongs to a call around this one, which goes on counting.
  const attached: RegExp[] = []
  const attach = (rule: RegExp, counted: RegExp['exec']) => {
    if (Object.prototype.hasOwnProperty.call(rule, 'exec')) return
    rule.exec = function (this: RegExp, text: string) {
      checkDeadline()
      return counted.call(this, text)
    }
    attached.push(rule)
  }
  for (const rule of CLOSING_RULES) attach(rule, closingLook)
  attach(UNDERLINED_HEADING_RULE, underlinedHeading)
  attach(LINK_RULE, link)
  attach(TAG_RULE, tag)
  for (const rule of MASK_RULES) attach(rule, mask)
  attach(ADDRESS_END_RULE, addressEnd)
  attach(TABLE_RULE, table)
  attach(PARAGRAPH_RULE, paragraph)
  attach(QUOTE_RULE, quote)
  attach(HTML_RULE, html)
  attach(RULES.inline.gfm.text, addressText)
  attach(UNDERLINE_READ_RULE, underlineRead)
  const outer = chargeParse
  chargeParse ??= charge
  // The list a block extension last read.
  let listRead = ''
  // The parser offers every block and every run of text to each extension's
  // tokenizer, and asks each where its next one could start: the deadline is
  // checked at every one of those calls, whichever extension it belongs to.
  // The lists are the parser's own, shared by every manager, and are read
  // here because registering an extension adds to them.
  const restore: Array<() => void> = []
  const extensions = outer ? undefined : LIBRARY.defaults.extensions
  for (const list of [
    extensions?.block,
    extensions?.inline,
    extensions?.startBlock,
    extensions?.startInline,
  ]) {
    list?.forEach((extension, at) => {
      list[at] = function (this: unknown, ...args: unknown[]) {
        checkDeadline()
        const token = extension.apply(this, args)
        if (list === extensions?.block) {
          const { type, raw } = (token ?? {}) as Partial<MarkdownToken>
          if (type === 'list') listRead = raw ?? ''
        }
        return token
      }
      restore.push(() => (list[at] = extension))
    })
  }
  // When text goes on after a quote that ends with a list, the quote's rule
  // reads that list again, with the lines after it, by the list's rule. Two
  // things go wrong there:
  // - It fails if the list's rule finds none. That rule does not know letters,
  //   or a number with only a space after it. The extensions do, so offer them
  //   the list up to the next line of the quote, where the rule would stop.
  // - What it says it read is then longer than what it did read. The parser goes
  //   on after that many characters, and would leave out the start of what
  //   follows the quote. So work it out from the lines the rule had left.
  const tokenizer = LIBRARY.Tokenizer.prototype
  const lexer = LIBRARY.Lexer.prototype
  const { list: listRule, blockquote: quoteRule } = tokenizer
  const { blockTokens } = lexer
  if (extensions?.block) {
    const { block } = extensions
    lexer.blockTokens = function (...args) {
      const around = quoteRead
      if (around?.left != null) around.linesRead.push(args[0] as string)
      quoteRead = null
      try {
        return blockTokens.apply(this, args)
      } finally {
        quoteRead = around
      }
    }
    tokenizer.blockquote = function (src) {
      const around = quoteRead
      const reading: QuoteRead = (quoteRead = { text: '', left: null, linesRead: [] })
      try {
        const found = quoteRule.call(this, src)
        if (found && reading.left !== null) found.raw = quoteSource(reading)
        // A quote that ends with a quote reads that one again as well.
        if (found && around) readAgain(around, src, found)
        return found
      } finally {
        quoteRead = around
      }
    }
    tokenizer.list = function (src) {
      const found = listRule.call(this, src) ?? listByExtension(this.lexer, src)
      if (found && quoteRead) readAgain(quoteRead, src, found)
      return found
    }
    const listByExtension = (from: unknown, src: string): MarkdownToken | undefined => {
      if (!quoteRead) return undefined
      // The parser puts all that is left of the quote together for each such list.
      charge(Math.ceil(src.length / QUOTED_LIST_DISCOUNT))
      const next = src.slice(listRead.length).search(NEXT_QUOTE_LINE)
      const again = next === -1 ? src : src.slice(0, listRead.length + next)
      for (const extension of block) {
        const token = extension.call({ lexer: from }, again, []) as MarkdownToken | undefined
        if (token) return token
      }
      return undefined
    }
    restore.push(() => {
      tokenizer.list = listRule
      tokenizer.blockquote = quoteRule
      lexer.blockTokens = blockTokens
    })
  }
  try {
    return { result: parse(), reread }
  } finally {
    chargeParse = outer
    for (const rule of attached) delete (rule as { exec?: unknown }).exec
    for (const putBack of restore) putBack()
  }
}
