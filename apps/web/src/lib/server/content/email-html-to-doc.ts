/**
 * Sanitized email HTML to a rich document, in one pass.
 *
 * Each tag the sanitizer lets through maps straight to a document node or a
 * mark, so nothing is parsed twice and text is not read as markup: a `*` or a
 * `|` in a message is the character its sender typed. The one exception is
 * the numbered line Outlook writes for a list item (`numberedItem` below). The pass keeps a stack of the open lists and quotes and a few
 * counters, so its time and memory follow the length of the HTML, whatever
 * the HTML holds. To keep that true, text is gathered in pieces and joined
 * once: a string that is still being added to is never read.
 *
 * A `pre` is a code block when it opens with `code`, which is how code is
 * written in mail. Any other `pre` is text written to be read as it was
 * typed: a signature, a table drawn with spaces, a log, or a plain-text
 * message sent as HTML. It is kept character for character, indentation,
 * runs of spaces and the space that ends a line included, in one block in
 * the language `EMAIL_PRE_LANGUAGE`, which is shown in a fixed-width font
 * with long lines wrapped. A block holds no formatting, so the address of a
 * link inside it is written after the link's text, and a paragraph, list
 * item or quote inside it starts on a line of its own.
 *
 * A stored document holds a set number of nodes and levels
 * (`@/lib/server/sanitize-tiptap`). The document built here stays inside
 * both and still keeps all the text:
 *  - a list or quote nested deeper than `MAX_CONTAINER_DEPTH` adds no level;
 *    its content joins the list or quote around it;
 *  - once the nodes run out, the rest of the text goes, line by line, into
 *    one closing block, which is two nodes however long it is. It is a code
 *    block in the language `EMAIL_TEXT_LANGUAGE`, which is shown as text that
 *    wraps: a blank line between its paragraphs, after the text of a link
 *    the address in brackets, and `[image]` where an image stood, with its
 *    description when it has one.
 *
 * An image inside a `pre` that is text is written the same way, since a
 * block of text holds no image.
 */
import type { TiptapContent } from '@/lib/server/db'
import { MAX_TIPTAP_NODES } from '@/lib/server/sanitize-tiptap'
import { EMAIL_PRE_LANGUAGE, EMAIL_TEXT_LANGUAGE } from '@/lib/shared/content-html'
import {
  collapseWhitespace,
  cutText,
  decodeCharacterReferences,
  htmlAttribute,
  imageMarker,
  isAddressOf,
  MAX_ADDRESS_CHARS,
  MAX_ALT_CHARS,
  type PlainBlock,
  scanHtml,
  trimLineEnds,
} from './email-html-scan'

/**
 * Most lists, list items and quotes open around a block. A paragraph inside
 * them and its text are two levels more, which stays within the 20 a stored
 * document holds.
 */
export const MAX_CONTAINER_DEPTH = 16

/**
 * The most closing blocks made for the text the document has no nodes for.
 * A new one starts where that text goes into or comes out of a quote, so
 * that the two are still told apart. The last takes the rest, and when that is
 * both, it is no quote and its quoted lines start with `> `.
 */
const MAX_OVERFLOW_BLOCKS = 8

/**
 * Nodes kept back: the closing blocks (a code block, its text and the quote
 * around it, for each), the paragraph being read (counted when it ends), and
 * the paragraph and item a block in a list may bring with it.
 */
const RESERVED_NODES = 6 + 3 * MAX_OVERFLOW_BLOCKS

export { MAX_ADDRESS_CHARS, MAX_ALT_CHARS }

/**
 * The most that all the link addresses of one document may come to. A link's
 * address is stored again on every run of text inside the link, so a few
 * kilobytes of HTML can ask for megabytes of addresses. Runs past this total
 * keep their text and their other marks, and lose the link.
 */
export const MAX_LINK_CHARS = 512 * 1024

type Node = TiptapContent & { content?: Node[] }

type ContainerTag = 'doc' | 'blockquote' | 'ul' | 'ol' | 'li'

interface Frame {
  tag: ContainerTag
  node: Node
}

/** The text of one closing block, in pieces. */
interface OverflowBlock {
  /** Whether the text stood inside a quote. */
  quoted: boolean
  parts: string[]
  /**
   * In the last block, once it holds both kinds: where each stretch of quoted
   * or unquoted lines starts in `parts`. Empty in every other block.
   */
  stretches: Array<{ quoted: boolean; start: number }>
}

/** A run of text with one set of marks, still being read. */
interface Run {
  /** Its text in the pieces it arrived in, none of them empty. */
  parts: string[]
  marks: Node['marks']
}

type MarkTag = 'bold' | 'italic' | 'underline' | 'strike' | 'code'

const MARK_OF_TAG = new Map<string, MarkTag>([
  ['b', 'bold'],
  ['strong', 'bold'],
  ['i', 'italic'],
  ['em', 'italic'],
  ['u', 'underline'],
  ['s', 'strike'],
  ['strike', 'strike'],
  ['del', 'strike'],
  ['code', 'code'],
])

const MARK_ORDER: MarkTag[] = ['bold', 'italic', 'underline', 'strike', 'code']

const HEADING_LEVEL = new Map([
  ['h1', 1],
  ['h2', 2],
  ['h3', 3],
])

const PARAGRAPH_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'])

/** The tags whose content is on lines of its own inside a `pre` that is text. */
const PRE_LINE_TAGS = new Set([...PARAGRAPH_TAGS, 'ul', 'ol', 'li', 'blockquote'])

const SPACE = 0x20
const NO_BREAK_SPACE = 0xa0

function isSpace(code: number): boolean {
  return code === SPACE || code === NO_BREAK_SPACE
}

function isDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39
}

/**
 * Outlook writes a numbered list item as a paragraph that opens with the
 * number, a full stop or bracket, and a run of no-break spaces. When `text`
 * opens that way, the number and where the item's own text starts; else null.
 * A number typed with an ordinary space after it is not one of these.
 */
function numberedItem(text: string): { number: number; textStart: number } | null {
  let i = 0
  while (i < 3 && isDigit(text.charCodeAt(i))) i++
  if (i === 0) return null
  const mark = text.charCodeAt(i)
  if ((mark !== 0x2e && mark !== 0x29) || text.charCodeAt(i + 1) !== NO_BREAK_SPACE) return null
  let textStart = i + 2
  while (isSpace(text.charCodeAt(textStart))) textStart++
  return { number: Number(text.slice(0, i)), textStart }
}

/**
 * The numbered item that starts at `nodes[at]`: plain text that opens as
 * `numberedItem` describes, with something of the item after the number.
 */
function numberedItemAt(nodes: Node[], at: number): { number: number; textStart: number } | null {
  const node = nodes[at]
  if (node.type !== 'text' || node.marks) return null
  const text = node.text ?? ''
  const item = numberedItem(text)
  if (!item) return null
  // The number alone is not an item: something must follow it on its line.
  const next = nodes[at + 1]
  if (item.textStart === text.length && (!next || next.type === 'hardBreak')) return null
  return item
}

/**
 * Characters that end a sentence or close a bracket, which a web or mail
 * address in running text does not end with. A closing bracket whose opening
 * one is inside the address is the exception (`withClosedBrackets`).
 */
const TRAILING_PUNCTUATION = new Set([...'.,;:!?)]}>\'"*_~'])
const LEADING_PUNCTUATION = new Set([...'([{<\'"'])

const ROUND_OPEN = 0x28
const ROUND_CLOSE = 0x29
const SQUARE_OPEN = 0x5b
const SQUARE_CLOSE = 0x5d
const CURLY_OPEN = 0x7b
const CURLY_CLOSE = 0x7d

function isClosingBracket(code: number): boolean {
  return code === ROUND_CLOSE || code === SQUARE_CLOSE || code === CURLY_CLOSE
}

/**
 * Where the word `text[from, to)` ends once it has taken back the closing
 * brackets that follow it, up to `end`, and whose opening brackets are inside
 * it: the last bracket of `/wiki/Foo_(bar)` is part of the address, and the
 * one after `(see https://e.com/a)` is not. The word is read once.
 */
function withClosedBrackets(text: string, from: number, to: number, end: number): number {
  let round = 0
  let square = 0
  let curly = 0
  for (let i = from; i < to; i++) {
    const code = text.charCodeAt(i)
    if (code === ROUND_OPEN) round++
    else if (code === SQUARE_OPEN) square++
    else if (code === CURLY_OPEN) curly++
    else if (code === ROUND_CLOSE && round > 0) round--
    else if (code === SQUARE_CLOSE && square > 0) square--
    else if (code === CURLY_CLOSE && curly > 0) curly--
  }
  let closed = to
  for (; closed < end; closed++) {
    const code = text.charCodeAt(closed)
    if (code === ROUND_CLOSE && round > 0) round--
    else if (code === SQUARE_CLOSE && square > 0) square--
    else if (code === CURLY_CLOSE && curly > 0) curly--
    else break
  }
  return closed
}

function isAddressCharacter(code: number): boolean {
  return (
    (code >= 0x61 && code <= 0x7a) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x30 && code <= 0x39) ||
    code === 0x2e ||
    code === 0x2d
  )
}

/** Is `word` a mail address: one `@`, a plain name before it and a dotted host after it? */
function isMailAddress(word: string): boolean {
  if (word.length < 6 || word.length > 254) return false
  const at = word.indexOf('@')
  if (at < 1 || at !== word.lastIndexOf('@')) return false
  for (let i = 0; i < at; i++) {
    const code = word.charCodeAt(i)
    if (!isAddressCharacter(code) && code !== 0x5f && code !== 0x2b && code !== 0x25) return false
  }
  let lastDot = -1
  for (let i = at + 1; i < word.length; i++) {
    const code = word.charCodeAt(i)
    if (!isAddressCharacter(code)) return false
    if (code === 0x2e) {
      if (i === at + 1 || i === lastDot + 1) return false
      lastDot = i
    }
  }
  return lastDot !== -1 && word.length - lastDot > 2
}

/** The address `word` links to, when it is a web or mail address written out in text. */
function linkTarget(word: string): string | null {
  if (word.length > MAX_ADDRESS_CHARS) return null
  // A scheme is the same scheme in capitals.
  const scheme = word.slice(0, 8).toLowerCase()
  if (scheme.startsWith('http://') || scheme === 'https://') {
    return word.length > word.indexOf('/') + 2 ? word : null
  }
  if (word.startsWith('www.')) {
    const dot = word.indexOf('.', 4)
    return dot > 4 && dot < word.length - 1 ? `http://${word}` : null
  }
  return isMailAddress(word) ? `mailto:${word}` : null
}

class DocBuilder {
  private readonly doc: Node = { type: 'doc', content: [] }
  private readonly frames: Frame[] = [{ tag: 'doc', node: this.doc }]
  private readonly opened = { doc: 1, blockquote: 0, ul: 0, ol: 0, li: 0 }
  /** Lists, items and quotes that opened without adding a level, by tag. */
  private readonly flattened = { blockquote: 0, ul: 0, ol: 0, li: 0 }
  private readonly marks: Record<MarkTag, number> = {
    bold: 0,
    italic: 0,
    underline: 0,
    strike: 0,
    code: 0,
  }
  private readonly links: string[] = []
  /** For each open link, where its text starts in the closing block being added to; -1 when it opened before that block. */
  private readonly linkStarts: number[] = []
  private nodes = 1
  /** The finished inline content of the paragraph or heading being read. */
  private inline: Node[] = []
  /** The text run being read, which follows `inline`. */
  private run: Run | null = null
  /** The list the last block went into as a numbered item, and where that list is. */
  private numbered: { list: Node; parent: Node } | null = null
  private headingLevel = 0
  /** Line breaks seen since the last inline content. */
  private breaks = 0
  /** The open `pre` elements: every tag inside is left out and the text is kept as it is. */
  private preDepth = 0
  private pre: string[] = []
  /** The open `pre` opens with `code`, so it is a code block and not text. */
  private preIsCode = false
  /** The links open in a `pre` that is text: each address, and where its text starts in `pre`. */
  private preLinks: string[] = []
  private preLinkStarts: number[] = []
  /** An image marker ends the text of the open `pre`, so the text that follows it starts after a space. */
  private preWordBreak = false
  /** An image marker ends the closing block, so the text that follows it on its line starts after a space. */
  private overflowWordBreak = false
  /** A `pre` has opened and nothing inside it has been read, so which of the two it is is not known yet. */
  private preOpening = false
  /** The text past what the document has nodes for, in the block being added to; null until they run out. */
  private overflow: string[] | null = null
  private readonly overflowBlocks: OverflowBlock[] = []
  private overflowAtLineStart = true
  /** A paragraph has ended in the closing block, so the next text starts after a blank line. */
  private overflowParagraphEnd = false
  /** What the link addresses stored so far come to. */
  private linkChars = 0

  open(name: string, attributes: string): void {
    if (this.preOpening) this.startPre(name === 'code')
    if (name === 'pre') {
      if (this.preDepth > 0) {
        this.preDepth++
        this.startPreLine()
        return
      }
      this.endBlock()
      this.preOpening = true
      return
    }
    if (name === 'br') {
      if (this.preDepth > 0) this.pre.push('\n')
      else this.endLine()
      return
    }
    if (this.preDepth > 0) {
      if (name === 'a' && !this.preIsCode) {
        const href = htmlAttribute(attributes, 'href') ?? ''
        this.preLinks.push(href.length <= MAX_ADDRESS_CHARS ? href : '')
        this.preLinkStarts.push(this.pre.length)
      } else if (name === 'img' && !this.preIsCode) {
        this.addPreImage(attributes)
      } else if (PRE_LINE_TAGS.has(name)) {
        this.startPreLine()
      }
      return
    }

    const mark = MARK_OF_TAG.get(name)
    if (mark) {
      this.marks[mark]++
    } else if (name === 'a') {
      const href = htmlAttribute(attributes, 'href') ?? ''
      this.links.push(href.length <= MAX_ADDRESS_CHARS ? href : '')
      this.linkStarts.push(this.overflow ? this.overflow.length : -1)
    } else if (name === 'img') {
      this.addImage(attributes)
    } else if (PARAGRAPH_TAGS.has(name)) {
      this.endBlock()
      this.headingLevel = HEADING_LEVEL.get(name) ?? 0
    } else if (name === 'ul' || name === 'ol') {
      this.endBlock()
      const list: Node = { type: name === 'ul' ? 'bulletList' : 'orderedList', content: [] }
      // Room for the list and an item inside it.
      this.openContainer(name, list, 2)
    } else if (name === 'li') {
      this.endItem()
      // The innermost list is the one that added no level, when any did.
      const inFlattenedList = this.flattened.ul + this.flattened.ol > 0
      if (!inFlattenedList && this.top().tag === 'li') this.closeFrame()
      const inList = this.top().tag === 'ul' || this.top().tag === 'ol'
      if (!inFlattenedList && inList && this.hasNodesFor(1)) {
        const item: Node = { type: 'listItem', content: [] }
        this.top().node.content!.push(item)
        this.pushFrame('li', item)
      } else {
        this.flattened.li++
      }
    } else if (name === 'blockquote') {
      this.endBlock()
      this.openContainer('blockquote', { type: 'blockquote', content: [] }, 1)
    }
  }

  close(name: string): void {
    if (this.preOpening) {
      this.preOpening = false
      // A `pre` with nothing in it.
      if (name === 'pre') return
      this.startPre(false)
    }
    if (name === 'pre') {
      if (this.preDepth > 0 && --this.preDepth === 0) this.endPre()
      else this.startPreLine()
      return
    }
    if (this.preDepth > 0) {
      if (name === 'a' && this.preLinks.length > 0) this.addPreAddress()
      else if (PRE_LINE_TAGS.has(name)) this.startPreLine()
      return
    }

    const mark = MARK_OF_TAG.get(name)
    if (mark) {
      if (this.marks[mark] > 0) this.marks[mark]--
    } else if (name === 'a') {
      const href = this.links.pop()
      const start = this.linkStarts.pop()
      if (this.overflow && href) this.addOverflowAddress(href, start ?? -1)
    } else if (PARAGRAPH_TAGS.has(name)) {
      this.endBlock()
      this.headingLevel = 0
    } else if (name === 'ul' || name === 'ol' || name === 'li' || name === 'blockquote') {
      if (name === 'li') this.endItem()
      else this.endBlock()
      if (this.flattened[name] > 0) {
        this.flattened[name]--
      } else if (this.opened[name] > 0) {
        while (this.closeFrame() !== name);
      }
    }
  }

  text(raw: string): void {
    const decoded = decodeCharacterReferences(raw)
    if (this.preOpening) {
      // The line end straight after the tag is not part of what the `pre` holds.
      if (decoded === '\n' || decoded === '\r\n') return
      this.startPre(false)
    }
    if (this.preDepth > 0) {
      if (decoded.length === 0) return
      if (this.preWordBreak) {
        this.preWordBreak = false
        if (decoded.charCodeAt(0) > SPACE) this.pre.push(' ')
      }
      this.pre.push(decoded)
      return
    }
    this.addLineText(decoded)
  }

  /** The `pre` that has just opened is a code block when it opens with `code`, and text kept as it was written when not. */
  private startPre(code: boolean): void {
    this.preOpening = false
    this.preDepth = 1
    this.preIsCode = code
  }

  /**
   * A block has opened or closed inside a `pre` that is text, so what comes
   * next starts on a line of its own. Only the last piece is looked at.
   */
  private startPreLine(): void {
    if (this.preDepth === 0 || this.preIsCode || this.pre.length === 0) return
    const last = this.pre[this.pre.length - 1]
    if (last.charCodeAt(last.length - 1) !== 0x0a) this.pre.push('\n')
  }

  /**
   * Write the address of the link that has just closed in a `pre` after its
   * text. An address that is the text itself is not written twice. The text
   * is looked at only when it is one piece, so a link costs the same however
   * long its text is.
   */
  private addPreAddress(): void {
    const href = this.preLinks.pop()
    const start = this.preLinkStarts.pop()
    if (!href) return
    const last = this.pre.length - 1
    if (start === last && isAddressOf(this.pre[last], href)) return
    this.pre.push(` (${href})`)
  }

  /** Write an image in a `pre` that is text as its marker, a word of its own. */
  private addPreImage(attributes: string): void {
    if (htmlAttribute(attributes, 'src') === null) return
    const last = this.pre[this.pre.length - 1]
    const apart = last === undefined || last.charCodeAt(last.length - 1) <= SPACE
    this.pre.push(`${apart ? '' : ' '}${imageMarker(htmlAttribute(attributes, 'alt') ?? '')}`)
    this.preWordBreak = true
  }

  /** A line break: one in the paragraph being read, or the end of a line of the closing block. */
  private endLine(): void {
    if (!this.overflow) this.breaks++
    else if (this.overflowAtLineStart) this.overflowParagraphEnd = true
    else this.endOverflowLine()
  }

  /** Add text that holds no line end of its own: white space in it is only space. */
  private addLineText(decoded: string): void {
    let text = collapseWhitespace(decoded)
    if (this.overflow) {
      this.addOverflow(text)
      return
    }
    const atLineStart = this.lineIsEmpty() || this.breaks > 0
    if (atLineStart && text.trim().length === 0) return
    if (text.charCodeAt(0) === SPACE && (atLineStart || this.endsWithSpace())) text = text.slice(1)
    if (text.length === 0) return
    if (!this.hasNodesFor(2)) {
      this.startOverflow()
      this.addOverflow(text)
      return
    }
    this.placeBreaks()
    if (this.links.length > 0 || this.marks.code > 0) this.addText(text, this.currentMarks())
    else this.addTextWithAddresses(text)
  }

  finish(): Node {
    if (this.preDepth > 0) this.endPre()
    this.endBlock()
    while (this.frames.length > 1) this.closeFrame()
    for (const { quoted, parts, stretches } of this.overflowBlocks) {
      for (let i = 0; i < stretches.length; i++) {
        if (!stretches[i].quoted) continue
        const start = stretches[i].start
        const end = i + 1 < stretches.length ? stretches[i + 1].start : parts.length
        parts[start] = parts
          .slice(start, end)
          .join('')
          .replace(/[^\r\n]+/g, '> $&')
        parts.fill('', start + 1, end)
      }
      const rest = trimLines(parts.join(''))
      if (rest.length === 0) continue
      const block: Node = {
        type: 'codeBlock',
        attrs: { language: EMAIL_TEXT_LANGUAGE },
        content: [{ type: 'text', text: rest }],
      }
      this.doc.content!.push(quoted ? { type: 'blockquote', content: [block] } : block)
    }
    return this.doc
  }

  private top(): Frame {
    return this.frames[this.frames.length - 1]
  }

  private hasNodesFor(count: number): boolean {
    return this.overflow === null && this.nodes + count <= MAX_TIPTAP_NODES - RESERVED_NODES
  }

  /**
   * From here on, text is kept as lines for the closing block. The line being
   * read moves there whole, so it is not split in two; the lines of its
   * paragraph that were finished before it stay a paragraph, formatting and
   * all.
   */
  private startOverflow(): void {
    if (this.breaks > 0) this.trimLineEnd()
    this.endRun()
    // The last line break before the line being read, which may itself be about to start.
    const lineStart =
      this.breaks > 0
        ? this.inline.length
        : this.inline.findLastIndex((node) => node.type === 'hardBreak') + 1
    if (lineStart > 0) {
      const line = this.inline.slice(lineStart)
      const finished = this.inline.slice(0, this.breaks > 0 ? lineStart : lineStart - 1)
      this.nodes -= lineStart - finished.length
      this.addInlineBlock(finished)
      this.inline = line
      this.breaks = 0
    }
    this.startOverflowBlock()
    // A link that is still open writes its address when it closes.
    const open = this.links[this.links.length - 1]
    const line = this.inline
    for (let i = 0; i < line.length; i++) {
      const node = line[i]
      if (node.type === 'hardBreak') this.endOverflowLine()
      // An image on the line moves with it, as the words that stand for one.
      if (node.type === 'image') this.addOverflowImage(String(node.attrs?.alt ?? ''))
      if (node.type !== 'text') continue
      const text = node.text ?? ''
      this.addOverflow(text)
      const href = linkOf(node)
      if (href === undefined || href === linkOf(line[i + 1])) continue
      if (i === line.length - 1 && href === open) continue
      // Its text is one run, or the text before it was the same link.
      const alone = href !== linkOf(line[i - 1])
      if (!alone || !isAddressOf(text, href)) this.addOverflow(` (${href})`)
    }
    this.nodes -= this.inline.length
    this.inline = []
    if (this.breaks > 0) this.endOverflowLine()
    this.breaks = 0
  }

  private inQuote(): boolean {
    return this.opened.blockquote + this.flattened.blockquote > 0
  }

  private startOverflowBlock(): void {
    const block: OverflowBlock = { quoted: this.inQuote(), parts: [], stretches: [] }
    this.overflowBlocks.push(block)
    this.overflow = block.parts
    this.overflowAtLineStart = true
  }

  private addOverflow(text: string): void {
    if (this.overflowAtLineStart && text.trim().length === 0) return
    let block = this.overflowBlocks[this.overflowBlocks.length - 1]
    const quoted = this.inQuote()
    if (block.stretches.length === 0 && block.quoted !== quoted && this.overflowAtLineStart) {
      // Text that goes into or comes out of a quote starts a block of its own, while there are blocks left.
      if (block.parts.length === 0) {
        block.quoted = quoted
      } else if (this.overflowBlocks.length < MAX_OVERFLOW_BLOCKS) {
        this.startOverflowBlock()
        block = this.overflowBlocks[this.overflowBlocks.length - 1]
      } else {
        block.stretches.push({ quoted: block.quoted, start: 0 })
        block.quoted = false
      }
    }
    if (this.overflowParagraphEnd) {
      this.overflowParagraphEnd = false
      if (this.overflowAtLineStart && block.parts.length > 0) block.parts.push('\n')
    }
    if (block.stretches.length > 0 && this.overflowAtLineStart) {
      const last = block.stretches[block.stretches.length - 1]
      if (last.quoted !== quoted) block.stretches.push({ quoted, start: block.parts.length })
    }
    if (this.overflowWordBreak) {
      this.overflowWordBreak = false
      const parts = this.overflow!
      const apart =
        this.overflowAtLineStart ||
        text.charCodeAt(0) === SPACE ||
        parts[parts.length - 1].endsWith(' ')
      if (!apart) this.overflow!.push(' ')
    }
    this.overflow!.push(text)
    this.overflowAtLineStart = false
  }

  /**
   * Write an image the document has no nodes for as its marker, a word of
   * its own in the closing block, so the reader sees that one stood there.
   */
  private addOverflowImage(alt: string): void {
    this.overflowWordBreak = true
    this.addOverflow(imageMarker(alt))
    this.overflowWordBreak = true
  }

  /**
   * Write the address of the link that has just closed after its text, which
   * is all the closing block keeps of a link. An address that is the text
   * itself is not written twice. The text is looked at only when it is one
   * piece, so a link costs the same however long its text is.
   */
  private addOverflowAddress(href: string, start: number): void {
    const parts = this.overflow!
    const last = parts.length - 1
    if ((start === last || start === -1) && last >= 0 && isAddressOf(parts[last], href)) return
    this.addOverflow(` (${href})`)
  }

  private endOverflowLine(): void {
    if (this.overflowAtLineStart) return
    const parts = this.overflow!
    const last = parts[parts.length - 1]
    if (last.endsWith(' ')) parts[parts.length - 1] = last.slice(0, -1)
    parts.push('\n')
    this.overflowAtLineStart = true
    this.overflowWordBreak = false
  }

  private pushFrame(tag: ContainerTag, node: Node): void {
    this.frames.push({ tag, node })
    this.opened[tag]++
    this.nodes++
  }

  /** Close the innermost list, item or quote, dropping it if it stayed empty. Returns its tag. */
  private closeFrame(): ContainerTag {
    const frame = this.frames.pop()!
    this.opened[frame.tag]--
    if (frame.node.content!.length === 0) {
      this.top().node.content!.pop()
      this.nodes--
    }
    return frame.tag
  }

  /** The list, quote, item or document a new block goes into. A list takes blocks only inside an item. */
  private blockParent(): Node {
    const top = this.top()
    if (top.tag === 'ul' || top.tag === 'ol') {
      const item: Node = { type: 'listItem', content: [] }
      top.node.content!.push(item)
      this.pushFrame('li', item)
      return item
    }
    return top.node
  }

  private openContainer(tag: 'ul' | 'ol' | 'blockquote', node: Node, levels: number): void {
    const fits = this.frames.length - 1 + levels <= MAX_CONTAINER_DEPTH
    if (!fits || !this.hasNodesFor(levels + 1)) {
      this.flattened[tag]++
      return
    }
    this.addBlock(node)
    this.frames.push({ tag, node })
    this.opened[tag]++
  }

  private addBlock(node: Node): void {
    this.numbered = null
    const parent = this.blockParent()
    // A list item starts with a paragraph, whatever else it holds.
    if (parent.type === 'listItem' && parent.content!.length === 0 && node.type !== 'paragraph') {
      parent.content!.push({ type: 'paragraph' })
      this.nodes++
    }
    parent.content!.push(node)
    this.nodes++
  }

  /** End the block being read where a list item starts or ends: in the closing block, items follow one another with no blank line. */
  private endItem(): void {
    const paragraphEnd = this.overflowParagraphEnd
    this.endBlock()
    this.overflowParagraphEnd = paragraphEnd
  }

  /** End the paragraph or heading being read, and the line at the same time. */
  private endBlock(): void {
    this.breaks = 0
    if (this.overflow) {
      this.endOverflowLine()
      this.overflowParagraphEnd = true
      return
    }
    this.trimLineEnd()
    this.endRun()
    const content = this.inline
    this.inline = []
    this.addInlineBlock(content)
  }

  /** Add `content` as a heading, as items of a numbered list, or as a paragraph. */
  private addInlineBlock(content: Node[]): void {
    if (content.length === 0) return
    if (this.headingLevel > 0) {
      this.addBlock({ type: 'heading', attrs: { level: this.headingLevel }, content })
    } else if (!this.addNumberedItems(content)) {
      this.addBlock({ type: 'paragraph', content })
    }
  }

  /**
   * Add the paragraph `content` as items of a numbered list, when it opens
   * the way Outlook writes one and there is room for the list. Each line of
   * the paragraph that opens with a number is an item, and a line that does
   * not belongs to the item before it. Items that follow one another share a
   * list.
   */
  private addNumberedItems(content: Node[]): boolean {
    if (numberedItemAt(content, 0) === null) return false
    const top = this.top()
    // A list item's own text is left as written, and so is a list the document has no levels for.
    if (top.tag === 'ul' || top.tag === 'ol' || top.tag === 'li') return false
    if (this.frames.length - 1 + 2 > MAX_CONTAINER_DEPTH) return false

    // Where each item starts: at the first node, and after each line break that a number follows.
    const starts = [0]
    for (let i = 1; i < content.length - 1; i++) {
      if (content[i].type === 'hardBreak' && numberedItemAt(content, i + 1) !== null) {
        starts.push(i + 1)
      }
    }
    // A list, and an item and a paragraph for each.
    if (!this.hasNodesFor(1 + 2 * starts.length)) return false

    const parent = top.node
    const siblings = parent.content!
    let list = this.numbered?.list
    if (!list || this.numbered?.parent !== parent || siblings[siblings.length - 1] !== list) {
      list = { type: 'orderedList', content: [] }
      const first = numberedItemAt(content, 0)!.number
      if (first !== 1) list.attrs = { start: first }
      siblings.push(list)
      this.nodes++
      this.numbered = { list, parent }
    }
    for (let k = 0; k < starts.length; k++) {
      // Up to the line break before the next item, which the list takes the place of.
      const end = k + 1 < starts.length ? starts[k + 1] - 1 : content.length
      const line = content.slice(starts[k], end)
      if (end < content.length) this.nodes--
      const text = line[0].text!.slice(numberedItemAt(line, 0)!.textStart)
      if (text.length > 0) {
        line[0] = { type: 'text', text }
      } else {
        line.shift()
        this.nodes--
      }
      list.content!.push({ type: 'listItem', content: [{ type: 'paragraph', content: line }] })
      this.nodes += 2
    }
    return true
  }

  private lineIsEmpty(): boolean {
    return this.inline.length === 0 && this.run === null
  }

  /** Make the run being read a finished text node. Its pieces are joined here, once. */
  private endRun(): void {
    const run = this.run
    if (!run) return
    this.run = null
    const text = run.parts.length === 1 ? run.parts[0] : run.parts.join('')
    this.inline.push(run.marks ? { type: 'text', text, marks: run.marks } : { type: 'text', text })
  }

  /** Take the spaces, and then any line break, off the end of the line being read. */
  private trimLineEnd(): void {
    const run = this.run
    if (run) {
      const parts = run.parts
      while (parts.length > 0) {
        const part = parts[parts.length - 1]
        let end = part.length
        while (end > 0 && isSpace(part.charCodeAt(end - 1))) end--
        if (end > 0) {
          if (end < part.length) parts[parts.length - 1] = part.slice(0, end)
          return
        }
        parts.pop()
      }
      this.run = null
      this.nodes--
    }
    for (
      let last = this.inline[this.inline.length - 1];
      last;
      last = this.inline[this.inline.length - 1]
    ) {
      if (last.type === 'text') {
        const text = last.text ?? ''
        let end = text.length
        while (end > 0 && isSpace(text.charCodeAt(end - 1))) end--
        if (end > 0) {
          if (end < text.length) last.text = text.slice(0, end)
          return
        }
      } else if (last.type !== 'hardBreak') {
        return
      }
      this.inline.pop()
      this.nodes--
    }
  }

  /** Does the line being read end with a space, or with a line break? */
  private endsWithSpace(): boolean {
    if (this.run) {
      const part = this.run.parts[this.run.parts.length - 1]
      return part.charCodeAt(part.length - 1) === SPACE
    }
    const last = this.inline[this.inline.length - 1]
    if (!last || last.type !== 'text') return last?.type === 'hardBreak'
    const text = last.text ?? ''
    return text.charCodeAt(text.length - 1) === SPACE
  }

  /** One line break before more content is a break in the paragraph; two or more start a new one. */
  private placeBreaks(): void {
    const breaks = this.breaks
    this.breaks = 0
    if (breaks === 0 || this.lineIsEmpty()) return
    if (breaks > 1) {
      const level = this.headingLevel
      this.endBlock()
      this.headingLevel = level
      return
    }
    this.trimLineEnd()
    if (this.lineIsEmpty()) return
    this.addInline({ type: 'hardBreak' })
  }

  private addInline(node: Node): void {
    this.endRun()
    this.inline.push(node)
    this.nodes++
  }

  private currentMarks(link?: string): Node['marks'] {
    const href = link ?? this.links[this.links.length - 1]
    // Code takes no other formatting. It keeps the link it is in, which goes
    // last on every run: that is where `withinLinkBudget` reads it.
    const marks: NonNullable<Node['marks']> =
      this.marks.code > 0
        ? [{ type: 'code' }]
        : MARK_ORDER.filter((mark) => this.marks[mark] > 0).map((type) => ({ type }))
    if (href) marks.push({ type: 'link', attrs: { href } })
    return marks.length > 0 ? marks : undefined
  }

  private addText(text: string, marks: Node['marks']): void {
    if (text.length === 0) return
    if (this.run && sameMarks(this.run.marks, marks)) {
      this.run.parts.push(text)
      return
    }
    // A new run stores its link address again.
    const kept = this.withinLinkBudget(marks)
    if (kept !== marks && this.run && sameMarks(this.run.marks, kept)) {
      this.run.parts.push(text)
      return
    }
    this.endRun()
    this.run = { parts: [text], marks: kept }
    this.nodes++
  }

  /** `marks` as they are, or without the link when the document has taken all the link addresses it may. */
  private withinLinkBudget(marks: Node['marks']): Node['marks'] {
    const link = marks?.[marks.length - 1]
    const href = link?.type === 'link' ? link.attrs?.href : undefined
    if (typeof href !== 'string') return marks
    if (this.linkChars + href.length <= MAX_LINK_CHARS) {
      this.linkChars += href.length
      return marks
    }
    return marks!.length > 1 ? marks!.slice(0, -1) : undefined
  }

  /** Add text, with each web or mail address written out in it as a link. */
  private addTextWithAddresses(text: string): void {
    const plain = this.currentMarks()
    if (!text.includes('://') && !text.includes('@') && !text.includes('www.')) {
      this.addText(text, plain)
      return
    }
    let copied = 0
    let wordStart = 0
    for (let i = 0; i <= text.length; i++) {
      if (i < text.length && !isSpace(text.charCodeAt(i))) continue
      let from = wordStart
      let to = i
      wordStart = i + 1
      while (from < to && LEADING_PUNCTUATION.has(text[from])) from++
      while (to > from && TRAILING_PUNCTUATION.has(text[to - 1])) to--
      if (to < i && isClosingBracket(text.charCodeAt(to)))
        to = withClosedBrackets(text, from, to, i)
      // Past the node budget the rest stays text; an address is a few nodes.
      if (to - from < 6 || !this.hasNodesFor(4)) continue
      const word = text.slice(from, to)
      const target = linkTarget(word)
      if (!target) continue
      if (from > copied) this.addText(text.slice(copied, from), plain)
      this.addText(word, this.currentMarks(target))
      copied = to
    }
    if (copied < text.length) this.addText(text.slice(copied), plain)
  }

  private addImage(attributes: string): void {
    const src = htmlAttribute(attributes, 'src')
    if (src === null) return
    const alt = cutText(htmlAttribute(attributes, 'alt') ?? '', MAX_ALT_CHARS)
    if (!this.hasNodesFor(2)) {
      if (!this.overflow) this.startOverflow()
      this.addOverflowImage(alt)
      return
    }
    this.placeBreaks()
    this.addInline({ type: 'image', attrs: { src, alt } })
  }

  private endPre(): void {
    const written = this.pre.join('')
    // Text keeps the spaces that end its last line. Code has never kept them.
    const text = this.preIsCode ? trimLines(written) : trimLineEnds(written)
    this.pre = []
    this.preWordBreak = false
    this.preDepth = 0
    this.preLinks = []
    this.preLinkStarts = []
    if (text.trim().length === 0) return
    if (this.overflow || !this.hasNodesFor(3)) {
      if (!this.overflow) this.startOverflow()
      this.endOverflowLine()
      this.addOverflow(text)
      this.endOverflowLine()
      return
    }
    this.addBlock({
      type: 'codeBlock',
      attrs: { language: this.preIsCode ? '' : EMAIL_PRE_LANGUAGE },
      content: [{ type: 'text', text }],
    })
    this.nodes++
  }
}

/** The address of the link `node` carries, when it is text in a link. */
function linkOf(node: Node | undefined): string | undefined {
  const mark = node?.marks?.[node.marks.length - 1]
  const href = mark?.type === 'link' ? mark.attrs?.href : undefined
  return typeof href === 'string' ? href : undefined
}

function sameMarks(a: Node['marks'], b: Node['marks']): boolean {
  if (!a || !b) return a === b
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].type !== b[i].type || a[i].attrs?.href !== b[i].attrs?.href) return false
  }
  return true
}

/** `text` without the line ends at its start and the white space at its end. */
function trimLines(text: string): string {
  let start = 0
  while (text.charCodeAt(start) === 0x0a || text.charCodeAt(start) === 0x0d) start++
  let end = text.length
  while (end > start && text.charCodeAt(end - 1) <= SPACE) end--
  return text.slice(start, end)
}

/** The rich document for sanitized email HTML. */
export function emailHtmlToDoc(safeHtml: string): TiptapContent {
  const builder = new DocBuilder()
  scanHtml(safeHtml, {
    open: (name, attributes) => builder.open(name, attributes),
    close: (name) => builder.close(name),
    text: (raw) => builder.text(raw),
  })
  return builder.finish()
}

/**
 * The document for a message stored without its formatting: a paragraph for
 * each run of lines in `blocks` with a line break for each line, and for each
 * preformatted block a block of text in the language `EMAIL_PRE_LANGUAGE`,
 * which keeps every character of it. When these need more nodes than a
 * stored document holds, the ones that fit are followed by one block holding
 * all the rest as it was written, so no line is lost.
 */
export function plainBlocksAsDoc(
  blocks: PlainBlock[],
  maxNodes: number = MAX_TIPTAP_NODES
): TiptapContent {
  // In order: the lines of each paragraph, and the text of each preformatted block.
  const units: Array<string[] | string> = []
  for (const block of blocks) {
    if (block.pre) {
      if (block.text.trim().length > 0) units.push(block.text)
      continue
    }
    let lines: string[] = []
    for (const written of block.text.split('\n')) {
      const line = written.trim()
      if (line.length > 0) {
        lines.push(line)
      } else if (lines.length > 0) {
        units.push(lines)
        lines = []
      }
    }
    if (lines.length > 0) units.push(lines)
  }

  // The document is one node. A paragraph of n lines is 2n: itself, its lines
  // and the breaks between them. A preformatted block and its text are two.
  const nodesOf = (unit: string[] | string): number =>
    typeof unit === 'string' ? 2 : 2 * unit.length
  const needed = units.reduce((sum, unit) => sum + nodesOf(unit), 1)
  const room = needed <= maxNodes ? maxNodes : maxNodes - 2

  const content: Node[] = []
  let nodes = 1
  for (let i = 0; i < units.length; i++) {
    const unit = units[i]
    if (nodes + nodesOf(unit) > room) {
      const rest = units
        .slice(i)
        .map((left) => (typeof left === 'string' ? left : left.join('\n')))
        .join('\n\n')
      content.push({
        type: 'codeBlock',
        attrs: { language: EMAIL_TEXT_LANGUAGE },
        content: [{ type: 'text', text: rest }],
      })
      break
    }
    nodes += nodesOf(unit)
    if (typeof unit === 'string') {
      content.push({
        type: 'codeBlock',
        attrs: { language: EMAIL_PRE_LANGUAGE },
        content: [{ type: 'text', text: unit }],
      })
      continue
    }
    const paragraph: Node[] = []
    for (const line of unit) {
      if (paragraph.length > 0) paragraph.push({ type: 'hardBreak' })
      paragraph.push({ type: 'text', text: line })
    }
    content.push({ type: 'paragraph', content: paragraph })
  }
  return { type: 'doc', content }
}

/** The document for plain text: `plainBlocksAsDoc` of the text as one block of lines. */
export function textAsPlainDoc(text: string, maxNodes: number = MAX_TIPTAP_NODES): TiptapContent {
  return plainBlocksAsDoc([{ text, pre: false }], maxNodes)
}
