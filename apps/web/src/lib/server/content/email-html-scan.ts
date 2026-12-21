/**
 * One pass over HTML: its tags and the text between them, in order.
 *
 * Reads the text once, left to right, and never looks back, so the time it
 * takes follows the length of the HTML whatever the HTML holds. It builds no
 * tree. It is not a sanitizer: `./sanitize-email-html.ts` is, and the rich
 * conversion (`./email-html-to-doc.ts`) reads only what that lets through.
 * `emailHtmlAsText` below reads any HTML, for the message that could not be
 * converted, and what it returns is text and must be stored as text.
 */

/**
 * The longest link or image address kept. A longer one is dropped: the link
 * keeps its text, and the image is left out.
 */
export const MAX_ADDRESS_CHARS = 8_192

export interface HtmlHandlers {
  /** An opening tag: its name in lower case and the raw text of its attributes. */
  open(name: string, attributes: string): void
  /** A closing tag: its name in lower case. */
  close(name: string): void
  /** Text between tags, character references not yet decoded. */
  text(raw: string): void
}

const GREATER_THAN = 0x3e
const SLASH = 0x2f
const BANG = 0x21
const QUESTION = 0x3f
const EQUALS = 0x3d
const DOUBLE_QUOTE = 0x22
const SINGLE_QUOTE = 0x27

function isLetter(code: number): boolean {
  return (code >= 0x61 && code <= 0x7a) || (code >= 0x41 && code <= 0x5a)
}

function isWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x0a || code === 0x09 || code === 0x0d || code === 0x0c
}

/** Where a tag name that starts at `from` ends: at white space, `/` or `>`. */
function tagNameEnd(html: string, from: number): number {
  let i = from
  while (i < html.length) {
    const code = html.charCodeAt(i)
    if (code === GREATER_THAN || code === SLASH || isWhitespace(code)) break
    i++
  }
  return i
}

/**
 * Read the attributes of an opening tag from `from`, as an HTML parser does,
 * and return where the tag ends: after its `>`, or -1 when it is never
 * finished. A name runs to `=`, `/`, `>` or white space. A quote opens a
 * quoted value only straight after the `=` that follows a name, and only such
 * a value can hold a `>`. `attribute` is called for each one, in order, with
 * the name and value as written, the value null when it has none, and where
 * in `html` the value starts.
 */
function readAttributes(
  html: string,
  from: number,
  attribute?: (name: string, value: string | null, valueStart: number) => void
): number {
  let i = from
  while (i < html.length) {
    const code = html.charCodeAt(i)
    if (code === GREATER_THAN) return i + 1
    if (code === SLASH || isWhitespace(code)) {
      i++
      continue
    }

    const nameStart = i++
    while (i < html.length) {
      const nameCode = html.charCodeAt(i)
      if (nameCode === EQUALS || nameCode === GREATER_THAN || nameCode === SLASH) break
      if (isWhitespace(nameCode)) break
      i++
    }
    const nameEnd = i
    while (isWhitespace(html.charCodeAt(i))) i++
    if (html.charCodeAt(i) !== EQUALS) {
      attribute?.(html.slice(nameStart, nameEnd), null, nameEnd)
      continue
    }
    i++
    while (isWhitespace(html.charCodeAt(i))) i++

    const quote = html.charCodeAt(i)
    let valueStart = i
    let valueEnd: number
    if (quote === DOUBLE_QUOTE || quote === SINGLE_QUOTE) {
      valueStart = i + 1
      valueEnd = html.indexOf(quote === DOUBLE_QUOTE ? '"' : "'", valueStart)
      if (valueEnd === -1) return -1
      i = valueEnd + 1
    } else {
      // An unquoted value runs to white space or to the end of the tag.
      while (i < html.length) {
        const valueCode = html.charCodeAt(i)
        if (valueCode === GREATER_THAN || isWhitespace(valueCode)) break
        i++
      }
      valueEnd = i
    }
    attribute?.(html.slice(nameStart, nameEnd), html.slice(valueStart, valueEnd), valueStart)
  }
  return -1
}

/** Where the comment whose content starts at `from` ends: after `-->` or `--!>`, or at the end. */
function commentEnd(html: string, from: number): number {
  if (html.startsWith('>', from)) return from + 1
  if (html.startsWith('->', from)) return from + 2
  for (let at = html.indexOf('--', from); at !== -1; at = html.indexOf('--', at + 1)) {
    const next = html.charCodeAt(at + 2)
    if (next === GREATER_THAN) return at + 3
    if (next === BANG && html.charCodeAt(at + 3) === GREATER_THAN) return at + 4
  }
  return html.length
}

/**
 * Where the content of an element named `name` ends: at its next closing tag,
 * in any letter case, or at the end. White space, `/` or `>` ends the tag's
 * name, as in the sanitizer's parser.
 */
function contentEnd(html: string, from: number, name: string): number {
  for (let at = html.indexOf('</', from); at !== -1; at = html.indexOf('</', at + 2)) {
    const end = at + 2 + name.length
    if (html.slice(at + 2, end).toLowerCase() !== name) continue
    const after = html.charCodeAt(end)
    if (after === GREATER_THAN || after === SLASH || isWhitespace(after)) return at
  }
  return html.length
}

/**
 * Call `handlers` for each tag and each stretch of text in `html`. Comments,
 * declarations, processing instructions and closing tags with no name are
 * passed over. The content of an element named in `skipContentOf` is passed
 * over too, up to its closing tag, or to the end when it has none. So is a
 * tag that is never finished. A `<` that starts no tag is text.
 *
 * Where a tag starts and ends follows the parser the sanitizer reads with, so
 * that broken markup is cut up the same way here as there.
 */
export function scanHtml(
  html: string,
  handlers: HtmlHandlers,
  skipContentOf?: ReadonlySet<string>
): void {
  let textStart = 0
  let at = html.indexOf('<')
  while (at !== -1) {
    const next = html.charCodeAt(at + 1)
    const closing = next === SLASH
    const nameStart = closing ? at + 2 : at + 1
    let end: number

    if (isLetter(html.charCodeAt(nameStart))) {
      const nameEnd = tagNameEnd(html, nameStart)
      const name = html.slice(nameStart, nameEnd).toLowerCase()
      // A closing tag ends at the next `>`, whatever stands before it.
      end = closing ? html.indexOf('>', nameEnd) + 1 || -1 : readAttributes(html, nameEnd)
      if (at > textStart) handlers.text(html.slice(textStart, at))
      if (end === -1) {
        // An unfinished tag: it and what follows are not text, as an HTML parser has it.
        return
      }
      if (closing) {
        handlers.close(name)
      } else if (skipContentOf?.has(name)) {
        end = contentEnd(html, end, name)
      } else {
        handlers.open(name, html.slice(nameEnd, end - 1))
      }
    } else if (html.startsWith('<!--', at)) {
      if (at > textStart) handlers.text(html.slice(textStart, at))
      end = commentEnd(html, at + 4)
    } else if (next === BANG || next === QUESTION || (closing && nameStart < html.length)) {
      // A declaration, a processing instruction, or a closing tag with no name: passed over up to its `>`.
      if (at > textStart) handlers.text(html.slice(textStart, at))
      const close = html.indexOf('>', at + 2)
      end = close === -1 ? html.length : close + 1
    } else {
      // Not a tag: the `<` stays in the text around it.
      at = html.indexOf('<', at + 1)
      continue
    }

    textStart = end
    at = html.indexOf('<', end)
  }
  if (textStart < html.length) handlers.text(html.slice(textStart))
}

/** A `data:` address this long or longer is left out by `withoutUnreadHtml`. */
const LONG_DATA_ADDRESS_CHARS = 256

/** Where an address in `value` starts after `data:`, or 0 when it is not a `data:` address. */
function dataAddressStart(value: string): number {
  return /^[ \t\n\r\f]*data:/i.exec(value)?.[0].length ?? 0
}

/** What a comment is replaced with where taking it out would join up the text around it. */
const EMPTY_COMMENT = '<!---->'

/**
 * Would text that follows `at` be read together with what stands before it:
 * a `<` that could start a tag, or the start of a character reference?
 */
function joinsAcross(html: string, at: number): boolean {
  if (html[at - 1] === '<') return true
  let i = at - 1
  while (i >= 0 && /[#0-9a-z]/i.test(html[i])) i--
  return html[i] === '&'
}

/**
 * Elements whose content the sanitizer's parser reads as raw text, up to
 * their closing tag. `plaintext` is one more, and has no closing tag.
 */
const RAW_TEXT = new Set([
  'script',
  'style',
  'title',
  'textarea',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
])

/**
 * Elements of a drawing that open and close in plain sight: none is closed by
 * the start of another, and none but the two below changes how what is inside
 * it is read.
 */
const SVG_TAGS = new Set(
  (
    'svg title desc style defs g symbol use path rect circle ellipse line polyline polygon text ' +
    'tspan image lineargradient radialgradient stop clippath mask pattern filter'
  ).split(' ')
)

/** Elements of a drawing whose content is read as HTML again. */
const SVG_HTML_TAGS = new Set(['title', 'desc'])

/**
 * `html` without the parts of it that the conversion reads nothing from:
 * comments, the content of style and script elements, and what follows
 * `data:` in a long embedded address, which the sanitizer refuses whole. An
 * image pasted into a message, a style sheet and the comments Outlook writes
 * for itself can each be many times the length of the words around them; with
 * them gone, a limit on length counts what can be read. NUL characters go
 * too, as they do from the whole message before it is sanitized. One pass, in
 * time that follows the length of `html`.
 *
 * Everything else is kept as written, so that the sanitizer reads the same
 * words in what is returned as in `html`. Tags are therefore found exactly
 * where its parser finds them, and from the first place where that takes a
 * tree to say (an unusual `svg`, any `math`), the rest is kept whole.
 *
 * A caller that will cut the result to a length passes it as `enough`: the
 * pass stops once it has kept more than that, and what it returns is then
 * the start of the full result, longer than `enough`.
 */
export function withoutUnreadHtml(input: string, enough: number = input.length): string {
  const html = input.includes('\u0000') ? input.replaceAll('\u0000', '') : input
  const kept: string[] = []
  let keptLength = 0
  // Where the stretch being kept started.
  let keptFrom = 0
  const leaveOut = (from: number, to: number): void => {
    if (to <= from) return
    if (from > keptFrom) {
      kept.push(html.slice(keptFrom, from))
      keptLength += from - keptFrom
    }
    keptFrom = to
  }

  // The elements open inside the svg being read, itself included, where a style element is not raw text.
  const svg: string[] = []
  let at = html.indexOf('<')
  while (at !== -1) {
    if (keptLength + (at - keptFrom) > enough) {
      kept.push(html.slice(keptFrom, at))
      return kept.join('')
    }
    const next = html.charCodeAt(at + 1)
    const closing = next === SLASH
    const nameStart = closing ? at + 2 : at + 1
    let end: number

    if (isLetter(html.charCodeAt(nameStart))) {
      const nameEnd = tagNameEnd(html, nameStart)
      const name = html.slice(nameStart, nameEnd).toLowerCase()
      let attributesEnd = nameEnd
      if (closing) {
        end = html.indexOf('>', nameEnd) + 1 || -1
      } else {
        end = readAttributes(html, nameEnd, (attributeName, value, valueStart) => {
          attributesEnd = valueStart + (value?.length ?? 0)
          if (value === null || value.length < LONG_DATA_ADDRESS_CHARS) return
          // An image's description is words, whatever they start with.
          if (attributeName.toLowerCase() === 'alt') return
          const address = dataAddressStart(value)
          if (address > 0) leaveOut(valueStart + address, valueStart + value.length)
        })
      }
      // An unfinished tag: nothing after it is read, and the cut that follows deals with it.
      if (end === -1) break

      if (closing) {
        if (svg.length > 0) {
          const open = svg.lastIndexOf(name)
          // It may close an element around the svg, and the svg with it.
          if (open === -1) break
          svg.length = open
        }
      } else if (name === 'math' || name === 'plaintext') {
        break
      } else if (svg.length > 0 || name === 'svg') {
        if (!SVG_TAGS.has(name) || SVG_HTML_TAGS.has(svg[svg.length - 1])) break
        const selfClosed = html.slice(attributesEnd, end - 1).includes('/')
        if (!selfClosed || SVG_HTML_TAGS.has(name)) svg.push(name)
      } else if (RAW_TEXT.has(name)) {
        const contentStart = end
        end = contentEnd(html, contentStart, name)
        const content = html.slice(contentStart, end)
        // The parser takes these two for the `<` and `/` of a closing tag.
        if (content.includes('\u001c') || content.includes('\u000f')) break
        if (name === 'style' || name === 'script') leaveOut(contentStart, end)
      }
    } else if (html.startsWith('<!--', at)) {
      end = commentEnd(html, at + 4)
      if (!joinsAcross(html, at)) {
        leaveOut(at, end)
      } else if (end - at > EMPTY_COMMENT.length) {
        leaveOut(at, end)
        kept.push(EMPTY_COMMENT)
        keptLength += EMPTY_COMMENT.length
      }
    } else if (next === BANG || next === QUESTION || (closing && nameStart < html.length)) {
      const close = html.indexOf('>', at + 2)
      end = close === -1 ? html.length : close + 1
    } else {
      at = html.indexOf('<', at + 1)
      continue
    }
    at = html.indexOf('<', end)
  }
  if (keptFrom === 0) return html
  kept.push(html.slice(keptFrom))
  return kept.join('')
}

/**
 * The value of attribute `name` (in lower case) in the raw attribute text of
 * a tag, decoded, or null when the tag has no such attribute or it has no
 * value. The attributes are read in order, so text inside another attribute's
 * value is never taken for one, and the first of two with the same name is
 * the one read, as in an HTML parser.
 */
export function htmlAttribute(attributes: string, name: string): string | null {
  let seen = false
  let found: string | null = null
  readAttributes(attributes, 0, (attributeName, value) => {
    if (seen || attributeName.length !== name.length || attributeName.toLowerCase() !== name) return
    seen = true
    found = value
  })
  return found === null ? null : decodeCharacterReferences(found)
}

/**
 * `text` as a database stores it: without NUL characters, which Postgres
 * takes in neither text nor JSON, and with each surrogate that has no partner
 * replaced, which it does not take in JSON.
 */
export function storableText(text: string): string {
  const withoutNul = text.includes('\u0000') ? text.replaceAll('\u0000', '') : text
  // With the `u` flag a surrogate matches only when it stands alone.
  return withoutNul.replace(/\p{Surrogate}/gu, '\ufffd')
}

// The names a sanitizer writes, and the ones mail is most often written with.
const NAMED_CHARACTERS = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', '\u00a0'],
  ['lsquo', '\u2018'],
  ['rsquo', '\u2019'],
  ['ldquo', '\u201c'],
  ['rdquo', '\u201d'],
  ['ndash', '\u2013'],
  ['mdash', '\u2014'],
  ['hellip', '\u2026'],
  ['bull', '\u2022'],
  ['middot', '\u00b7'],
  ['laquo', '\u00ab'],
  ['raquo', '\u00bb'],
  ['copy', '\u00a9'],
  ['reg', '\u00ae'],
  ['trade', '\u2122'],
  ['euro', '\u20ac'],
  ['pound', '\u00a3'],
  ['deg', '\u00b0'],
  ['zwnj', '\u200c'],
  ['shy', '\u00ad'],
])

/**
 * `text` with its character references decoded: the numeric ones, and the
 * named ones above. Any other named reference is left as it is.
 */
export function decodeCharacterReferences(text: string): string {
  if (!text.includes('&')) return text
  return text.replace(
    /&(?:#[xX]([0-9a-fA-F]{1,6})|#([0-9]{1,7})|([a-zA-Z]{2,6}));/g,
    (reference, hex: string | undefined, decimal: string | undefined, name: string | undefined) => {
      if (name !== undefined) return NAMED_CHARACTERS.get(name) ?? reference
      const code = hex !== undefined ? parseInt(hex, 16) : Number(decimal)
      const valid = code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
      return valid ? String.fromCodePoint(code) : '\ufffd'
    }
  )
}

/** `text` with each run of spaces, tabs and line ends made one space. */
export function collapseWhitespace(text: string): string {
  return text.replace(/[ \t\n\r\f]+/g, ' ')
}

/**
 * Elements whose content is read as raw text, not as markup, and is not
 * message text. The sanitizer's parser reads the same ones this way.
 */
const RAW_NOT_TEXT = new Set(['script', 'style', 'title', 'textarea', 'xmp', 'iframe'])

/** The longest image description kept; the rest is cut off. */
export const MAX_ALT_CHARS = 500

/** `text` cut to `max` characters, never between the two halves of one. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text
  const last = text.charCodeAt(max - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max)
}

/** `text` without the line ends before its first line and after its last. */
export function trimLineEnds(text: string): string {
  let start = 0
  while (text.charCodeAt(start) === 0x0a || text.charCodeAt(start) === 0x0d) start++
  let end = text.length
  while (end > start && (text.charCodeAt(end - 1) === 0x0a || text.charCodeAt(end - 1) === 0x0d)) {
    end--
  }
  return text.slice(start, end)
}

/** Is `text` the address `href` written out, as the text of a link often is? */
export function isAddressOf(text: string, href: string): boolean {
  const label = text.trim()
  return label === href || `mailto:${label}` === href || `http://${label}` === href
}

/**
 * What stands for an image where text is all that is kept: the words the
 * plain text of a stored document has for one, with its description when it
 * has any.
 */
export function imageMarker(alt: string): string {
  const words = cutText(collapseWhitespace(alt).trim(), MAX_ALT_CHARS)
  return words.length > 0 ? `[image: ${words}]` : '[image]'
}

/** Tags that end a line of text. */
const LINE_TAGS = new Set(
  (
    'div tr li dt dd option section article header footer main nav aside address center ' +
    'figure figcaption form fieldset legend caption details summary'
  ).split(' ')
)

/** Tags that end a paragraph of text. */
const PARAGRAPH_TAGS = new Set('p ul ol dl pre blockquote table hr h1 h2 h3 h4 h5 h6'.split(' '))

/** Tags whose content is a word of its own on its line. */
const WORD_TAGS = new Set(['td', 'th', 'button'])

/** The address schemes written out after the text of a link. */
const WRITTEN_ADDRESS = /^(?:https?:\/\/|mailto:)/i

/** A stretch of the text of a message: lines of words, or preformatted text kept as written. */
export interface PlainBlock {
  text: string
  /** The text stood in a `pre`: its spaces and line ends are the sender's. */
  pre: boolean
}

function endsWithWhitespace(piece: string | undefined): boolean {
  return piece === undefined || isWhitespace(piece.charCodeAt(piece.length - 1))
}

/**
 * Gathers the text of HTML as `PlainBlock`s. Every tag is dealt with as it
 * is read and no piece of text is read twice, so the time and memory follow
 * the length of the HTML. Nothing is kept for an open element but a count
 * of the open `pre`s and the one open link.
 */
class PlainTextBuilder {
  private readonly blocks: PlainBlock[] = []
  /** The text of the block being read, in pieces. */
  private parts: string[] = []
  private preDepth = 0
  /** Line ends owed before the next words: one for a new line, two for a new paragraph. */
  private pending = 0
  /** The next words are a word of their own: a space goes before them unless one is there. */
  private wordBreak = false
  private endsWithSpace = false
  /**
   * The open link: its address, the piece its text starts at (-1 while it
   * has none in this block), and whether it has text in a block before.
   */
  private link: { href: string; first: number; split: boolean } | null = null

  open(name: string, attributes: string): void {
    if (name === 'pre') {
      if (this.preDepth === 0) this.endBlock(false)
      else this.startPreLine()
      this.preDepth++
    } else if (name === 'br') {
      if (this.preDepth > 0) this.parts.push('\n')
      else this.pending = Math.min(2, this.pending + 1)
    } else if (name === 'img') {
      this.addImage(attributes)
    } else if (name === 'a') {
      // A link ends where the next one starts, as in a browser.
      this.endLink()
      const href = writtenAddress(attributes)
      if (href !== null) this.link = { href, first: -1, split: false }
    } else {
      this.boundary(name)
    }
  }

  close(name: string): void {
    if (name === 'pre') {
      if (this.preDepth === 0) return
      if (--this.preDepth === 0) this.endBlock(true)
      else this.startPreLine()
    } else if (name === 'a') {
      this.endLink()
    } else if (name !== 'br') {
      this.boundary(name)
    }
  }

  text(raw: string): void {
    const decoded = decodeCharacterReferences(raw)
    if (this.preDepth > 0) this.addPre(decoded)
    else this.addWords(collapseWhitespace(decoded))
  }

  finish(): PlainBlock[] {
    this.endLink()
    this.endBlock(this.preDepth > 0)
    return this.blocks
  }

  /** A block has started or ended: what follows is on a new line, in a new paragraph, or a word of its own. */
  private boundary(name: string): void {
    const paragraph = PARAGRAPH_TAGS.has(name)
    if (WORD_TAGS.has(name)) this.wordBreak = true
    else if (this.preDepth > 0) {
      if (paragraph || LINE_TAGS.has(name)) this.startPreLine()
    } else if (paragraph) this.pending = 2
    else if (LINE_TAGS.has(name)) this.pending = Math.max(this.pending, 1)
  }

  /** Add words that hold no line end of their own: white space in them is one space. */
  private addWords(words: string): void {
    const atStart = this.parts.length === 0
    let text = words
    if (text.charCodeAt(0) === 0x20 && (atStart || this.pending > 0 || this.endsWithSpace)) {
      text = text.slice(1)
    }
    if (text.length === 0) return
    if (!atStart && this.pending > 0) {
      const last = this.parts[this.parts.length - 1]
      if (this.endsWithSpace) this.parts[this.parts.length - 1] = last.slice(0, -1)
      this.parts.push(this.pending === 1 ? '\n' : '\n\n')
    } else if (!atStart && this.wordBreak && !this.endsWithSpace && text.charCodeAt(0) !== 0x20) {
      this.parts.push(' ')
    }
    this.pending = 0
    this.wordBreak = false
    this.push(text)
    this.endsWithSpace = text.charCodeAt(text.length - 1) === 0x20
  }

  /** Add preformatted text, as it was written. */
  private addPre(text: string): void {
    if (text.length === 0) return
    if (this.wordBreak) {
      this.wordBreak = false
      const apart = endsWithWhitespace(this.parts[this.parts.length - 1])
      if (!apart && !isWhitespace(text.charCodeAt(0))) this.parts.push(' ')
    }
    this.push(text)
  }

  private push(text: string): void {
    if (this.link && this.link.first === -1) this.link.first = this.parts.length
    this.parts.push(text)
  }

  /** What follows in a `pre` starts on a line of its own. Only the last piece is looked at. */
  private startPreLine(): void {
    if (this.parts.length === 0) return
    const last = this.parts[this.parts.length - 1]
    if (last.charCodeAt(last.length - 1) !== 0x0a) this.parts.push('\n')
  }

  /** An image that is shown is a word of its own. One with no address, or drawn too small to see, is nothing. */
  private addImage(attributes: string): void {
    const src = htmlAttribute(attributes, 'src')
    if (src === null || src.trim().length === 0) return
    const width = htmlAttribute(attributes, 'width')
    const height = htmlAttribute(attributes, 'height')
    // An empty size is no size, as the sanitizer reads it, so it is not 0.
    const sized = width !== null && height !== null && width !== '' && height !== ''
    if (sized && Number(width) <= 2 && Number(height) <= 2) return
    const marker = imageMarker(htmlAttribute(attributes, 'alt') ?? '')
    this.wordBreak = true
    if (this.preDepth > 0) this.addPre(marker)
    else this.addWords(marker)
    this.wordBreak = true
  }

  /**
   * Write the address of the link that has just ended after its text. A link
   * with nothing in it has none, and an address that is the text itself is
   * not written twice. The text is looked at only when it is one piece, so a
   * link costs the same however long its text is.
   */
  private endLink(): void {
    const link = this.link
    if (!link) return
    this.link = null
    if (link.first === -1) {
      if (!link.split) return
      // Its text ended with the block before: the address opens this one.
      if (this.preDepth > 0) this.addPre(`(${link.href})`)
      else this.addWords(`(${link.href})`)
      return
    }
    const alone = !link.split && link.first === this.parts.length - 1
    if (alone && isAddressOf(this.parts[link.first], link.href)) return
    if (this.endsWithSpace) {
      const last = this.parts[this.parts.length - 1]
      this.parts[this.parts.length - 1] = last.slice(0, -1)
      this.wordBreak = true
    }
    this.parts.push(` (${link.href})`)
    this.endsWithSpace = false
  }

  /** End the block being read. Its pieces are joined here, once. */
  private endBlock(pre: boolean): void {
    if (this.link && this.link.first !== -1) {
      this.link.first = -1
      this.link.split = true
    }
    const written = this.parts.join('')
    this.parts = []
    this.pending = 0
    this.wordBreak = false
    this.endsWithSpace = false
    const text = pre ? trimLineEnds(written) : written.trimEnd()
    if (text.trim().length > 0) this.blocks.push({ text, pre })
  }
}

/**
 * The address of the link whose attributes these are, when it is one to
 * write out after the link's text: a web or mail address of a length that is
 * kept. This reads HTML that may not have been sanitized, so any other
 * scheme is left out.
 */
function writtenAddress(attributes: string): string | null {
  const href = htmlAttribute(attributes, 'href')
  if (href === null || href.length > MAX_ADDRESS_CHARS) return null
  const address = collapseWhitespace(href).trim()
  if (!WRITTEN_ADDRESS.test(address) || address.includes('<!--')) return null
  return address
}

/**
 * The text of any HTML, for a message that is stored without its formatting:
 * tags taken out, a new line where a line ends and a blank line where a
 * block does, and nothing from inside `style`, `script`, `title` and the
 * other elements whose content is raw text. Takes raw or sanitized HTML, in
 * one pass.
 *
 * What a reader would otherwise lose with the tags is written out as text:
 *  - preformatted text is a block of its own, kept character for character;
 *  - an image is `[image]`, with its description when it has one, and is a
 *    word of its own, as is each cell of a table;
 *  - the address of a link follows the link's text in brackets, unless the
 *    text is the address.
 *
 * It keeps the text of forms, buttons and option lists, which the sanitizer
 * drops: where those end in broken markup takes a parser to say, and a few
 * labels too many is the better mistake than a message cut short.
 */
export function emailHtmlAsBlocks(html: string): PlainBlock[] {
  const builder = new PlainTextBuilder()
  scanHtml(
    html,
    {
      open: (name, attributes) => builder.open(name, attributes),
      close: (name) => builder.close(name),
      text: (raw) => builder.text(raw),
    },
    RAW_NOT_TEXT
  )
  return builder.finish()
}

/** The blocks as one text, a blank line between them. */
export function plainBlocksText(blocks: PlainBlock[]): string {
  return blocks.map((block) => block.text).join('\n\n')
}

/** The text of any HTML as one string: `emailHtmlAsBlocks`, joined. */
export function emailHtmlAsText(html: string): string {
  return plainBlocksText(emailHtmlAsBlocks(html))
}
