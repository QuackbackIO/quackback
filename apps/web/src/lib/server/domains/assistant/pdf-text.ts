/**
 * Minimal PDF text extraction for knowledge-document ingest.
 *
 * Deliberately dependency-free: the app has no PDF library, and ingest only
 * needs the text layer of typical admin-uploaded documents. The extractor
 * walks every stream object, inflates FlateDecode streams (uncompressed
 * streams pass through), and pulls text out of the text-showing operators
 * inside `BT…ET` blocks: `(…)` literal strings in `Tj`/`TJ`/`'`/`"`, with
 * `Td`/`TD`/`T*` treated as line breaks.
 *
 * Every scan is a single forward pass with no backtracking regex over the
 * file's bytes, every piece of text kept is capped, and the whole read runs
 * against a time budget (`PdfReadTimeout`): the input is an uploaded file,
 * and a crafted one must not hold a worker's event loop.
 *
 * Known limits, by design: no ToUnicode CMap resolution (non-latin glyphs
 * encoded as custom codes extract as their raw bytes), no xref parsing
 * (streams are found by scanning, which also tolerates slightly malformed
 * files), and no OCR — a scanned/image-only PDF has no text layer and yields
 * nothing, which the ingest service rejects with a clear error rather than
 * storing an empty document.
 */
import { constants, inflateSync } from 'node:zlib'
import { tidyExtractedText } from '@/lib/server/content/extracted-text'

/** PDF literal-string escapes worth translating; the rest pass through. */
function decodeLiteralString(raw: string): string {
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (ch !== '\\') {
      out += ch
      continue
    }
    const next = raw[++i]
    if (next === undefined) break
    switch (next) {
      case 'n':
        out += '\n'
        break
      case 'r':
        out += '\r'
        break
      case 't':
        out += '\t'
        break
      case '\\':
      case '(':
      case ')':
        out += next
        break
      default:
        // Octal escapes (\NNN) decode to a byte; anything else is the char.
        if (next >= '0' && next <= '7') {
          let octal = next
          while (octal.length < 3 && raw[i + 1] >= '0' && raw[i + 1] <= '7') {
            octal += raw[++i]
          }
          out += String.fromCharCode(parseInt(octal, 8) & 0xff)
        } else {
          out += next
        }
    }
  }
  return out
}

/** The read took longer than its budget; the file is treated as unreadable. */
export class PdfReadTimeout extends Error {
  constructor() {
    super('PDF read exceeded its time budget')
  }
}

/** A deadline checked every few thousand steps of any scan. */
class Budget {
  private steps = 0
  constructor(private readonly deadline: number) {}
  tick(): void {
    if ((++this.steps & 0x3fff) === 0 && Date.now() > this.deadline) throw new PdfReadTimeout()
  }
}

/** Most characters kept from one literal string; the rest is scanned past, not kept. */
const MAX_LITERAL_CHARS = 64 * 1024

function isWhite(c: number): boolean {
  return c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0x00
}

/** `( ) < > [ ] { } / %`: the characters that end a token. */
function isDelimiter(c: number): boolean {
  return (
    c === 0x28 ||
    c === 0x29 ||
    c === 0x3c ||
    c === 0x3e ||
    c === 0x5b ||
    c === 0x5d ||
    c === 0x7b ||
    c === 0x7d ||
    c === 0x2f ||
    c === 0x25
  )
}

/** The end of the token starting at `i`: the next space or delimiter. */
function tokenEnd(content: string, i: number, budget: Budget): number {
  let j = i
  while (j < content.length) {
    const c = content.charCodeAt(j)
    if (isWhite(c) || isDelimiter(c)) break
    budget.tick()
    j++
  }
  return j
}

/** Where the literal string opened at `open` closes (balanced, escapes skipped), or the end. */
function literalEnd(content: string, open: number, budget: Budget): number {
  let depth = 1
  let j = open + 1
  while (j < content.length) {
    budget.tick()
    const c = content.charCodeAt(j)
    if (c === 0x5c) {
      j += 2
      continue
    }
    if (c === 0x28) depth++
    else if (c === 0x29 && --depth === 0) return j
    j++
  }
  return content.length
}

/**
 * The text of a content stream, one entry per `BT…ET` block: the operands
 * of its text-showing operators, strings inside a `TJ` array joined
 * directly, `Td`/`TD`/`T*` starting a new line. A single tokenizing pass;
 * stops once `room` characters are kept.
 */
function contentStreamText(content: string, room: number, budget: Budget): string[] {
  const blocks: string[] = []
  let used = 0
  let inText = false
  let lines: string[] = []
  let line = ''
  const endBlock = () => {
    if (line) lines.push(line)
    const text = lines.join('\n')
    if (text.trim()) {
      blocks.push(text)
      used += text.length + 1
    }
    lines = []
    line = ''
  }

  const n = content.length
  let i = 0
  while (i < n && used < room) {
    budget.tick()
    const c = content.charCodeAt(i)
    if (isWhite(c)) {
      i++
    } else if (c === 0x25) {
      // A comment runs to the end of the line.
      const eol = content.indexOf('\n', i)
      i = eol === -1 ? n : eol + 1
    } else if (c === 0x28) {
      const close = literalEnd(content, i, budget)
      if (inText) {
        const keep = Math.min(close, i + 1 + MAX_LITERAL_CHARS)
        const decoded = decodeLiteralString(content.slice(i + 1, keep))
        const space = room - used - line.length
        if (space > 0) line += decoded.length > space ? decoded.slice(0, space) : decoded
      }
      i = close + 1
    } else if (c === 0x3c && content.charCodeAt(i + 1) !== 0x3c) {
      // A hex string: skipped (no glyph mapping without a CMap).
      const close = content.indexOf('>', i)
      i = close === -1 ? n : close + 1
    } else if (c === 0x2f) {
      i = tokenEnd(content, i + 1, budget) // A name.
    } else if (isDelimiter(c)) {
      i += c === 0x3c ? 2 : 1
    } else {
      // A number or an operator.
      const j = tokenEnd(content, i, budget)
      if (j - i <= 2) {
        const op = content.slice(i, j)
        if (op === 'BT') {
          if (inText) endBlock()
          inText = true
        } else if (op === 'ET') {
          if (inText) endBlock()
          inText = false
        } else if (inText && (op === 'Td' || op === 'TD' || op === 'T*')) {
          if (line) lines.push(line)
          line = ''
        }
      }
      i = j
    }
  }
  if (inText) endBlock()
  return blocks
}

/**
 * Most bytes one stream may inflate to. A page's content stream is a few
 * kilobytes; this only bounds a pathological file (one stream holding a whole
 * book, or a compression bomb) so it cannot take the worker's memory.
 */
export const PDF_MAX_STREAM_BYTES = 16 * 1024 * 1024

/** Inflate a stream, keeping at most `PDF_MAX_STREAM_BYTES` of output. */
function inflateBounded(raw: Buffer): Buffer | null {
  try {
    return inflateSync(raw, { maxOutputLength: PDF_MAX_STREAM_BYTES })
  } catch (err) {
    if (!(err instanceof RangeError)) return null // Not a deflate stream at all.
  }
  // Over the bound: inflate a shrinking prefix until its output fits. A sync
  // flush lets zlib return what a truncated input yields.
  for (let take = Math.min(raw.length, PDF_MAX_STREAM_BYTES / 4); take >= 1024; take >>= 1) {
    try {
      return inflateSync(raw.subarray(0, take), {
        maxOutputLength: PDF_MAX_STREAM_BYTES,
        finishFlush: constants.Z_SYNC_FLUSH,
      })
    } catch {
      // Still too big; try half as much.
    }
  }
  return null
}

export interface PdfReadResult {
  /** The text layer, one line per text segment; empty when there is none. */
  text: string
  /** Pages counted from the page objects, or null when none are visible (compressed object streams). */
  pageCount: number | null
  /** The file is encrypted (password-protected), so its streams cannot be read. */
  encrypted: boolean
}

/** Default time budget for one read; a real 50 MB file takes well under a second. */
export const PDF_READ_BUDGET_MS = 15_000

/** How far back from a `stream` keyword its object dictionary is looked for. */
const DICTIONARY_LOOKBACK = 4096

/** Occurrences of `keyword` whose next few characters match `after`. One forward pass. */
function countKeyword(source: string, keyword: string, after: RegExp, budget: Budget): number {
  let count = 0
  for (let p = source.indexOf(keyword); p !== -1; p = source.indexOf(keyword, p + 1)) {
    budget.tick()
    // A short window keeps the pattern's work bounded per occurrence.
    if (after.test(source.slice(p + keyword.length, p + keyword.length + 64))) count++
  }
  return count
}

/**
 * Read a PDF: its text layer, page count and whether it is encrypted.
 * `maxChars` stops reading once that much text has been collected, so a long
 * file is never inflated past what the caller keeps. Throws `PdfReadTimeout`
 * past `budgetMs`.
 */
export function readPdf(
  bytes: Uint8Array,
  options: { maxChars?: number; budgetMs?: number } = {}
): PdfReadResult {
  const maxChars = options.maxChars ?? Number.POSITIVE_INFINITY
  const budget = new Budget(Date.now() + (options.budgetMs ?? PDF_READ_BUDGET_MS))
  // A view, not a copy: a large upload should be held in memory once. Latin-1
  // maps each byte to one character, so string offsets are byte offsets.
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const source = file.toString('latin1')
  // An encrypted file names its security handler in the trailer.
  const encrypted = countKeyword(source, '/Encrypt', /^\s*(?:\d+\s+\d+\s+R|<<)/, budget) > 0
  const pages = countKeyword(source, '/Type', /^\s*\/Page(?![A-Za-z])/, budget)
  const blocks: string[] = []
  let chars = 0

  // Each search starts where the last stream ended, so the file is walked once.
  let pos = 0
  let lastEnd = 0
  while (!encrypted && chars < maxChars) {
    budget.tick()
    const keyword = source.indexOf('stream', pos)
    if (keyword === -1) break
    pos = keyword + 6
    if (keyword >= 3 && source.startsWith('end', keyword - 3)) continue
    let start = keyword + 6
    if (source.charCodeAt(start) === 0x0d) start++
    if (source.charCodeAt(start) !== 0x0a) continue
    start++
    const end = source.indexOf('endstream', start)
    if (end === -1) break // No later stream can be complete either.
    pos = end + 9
    let stop = end
    if (source.charCodeAt(stop - 1) === 0x0a) stop--
    if (source.charCodeAt(stop - 1) === 0x0d) stop--
    stop = Math.max(start, stop)

    // The object dictionary sits before the stream keyword on the same object.
    // Never back past the previous stream, so no byte is searched twice.
    const windowStart = Math.max(lastEnd, keyword - DICTIONARY_LOOKBACK)
    lastEnd = end + 9
    const dictAt = source.slice(windowStart, keyword).lastIndexOf('<<')
    const dictionary = dictAt === -1 ? '' : source.slice(windowStart + dictAt, keyword)
    // Images are most of a large file's bytes and never hold text; inflating
    // one only to scan it would also read its pixels as text operators.
    if (/\/Subtype\s*\/Image/.test(dictionary)) continue

    let content: string
    if (dictionary.includes('FlateDecode')) {
      const inflated = inflateBounded(file.subarray(start, stop))
      if (!inflated) continue // A stream that does not inflate is not a text stream.
      content = inflated.toString('latin1')
    } else if (dictionary.includes('Filter')) {
      continue // DCTDecode (images) and friends carry no usable text.
    } else {
      content = source.slice(start, Math.min(stop, start + PDF_MAX_STREAM_BYTES))
    }

    for (const block of contentStreamText(content, maxChars - chars, budget)) {
      blocks.push(block)
      chars += block.length + 1
    }
  }

  return {
    text: tidyExtractedText(blocks.join('\n')),
    pageCount: pages > 0 ? pages : null,
    encrypted,
  }
}

/**
 * Extract the text layer of a PDF, one line per text segment. Returns an
 * empty string when the file has no extractable text (scanned images, an
 * encrypted file, or a file that is not a PDF at all) — the caller decides
 * what that means.
 */
export function extractPdfText(
  bytes: Uint8Array,
  options: { maxChars?: number; budgetMs?: number } = {}
): string {
  return readPdf(bytes, options).text
}
