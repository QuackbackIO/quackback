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
 * Known limits, by design: no ToUnicode CMap resolution (non-latin glyphs
 * encoded as custom codes extract as their raw bytes), no xref parsing
 * (streams are found by scanning, which also tolerates slightly malformed
 * files), and no OCR — a scanned/image-only PDF has no text layer and yields
 * nothing, which the ingest service rejects with a clear error rather than
 * storing an empty document.
 */
import { constants, inflateSync } from 'node:zlib'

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

/**
 * Extract the string operands of one `BT…ET` text block. Strings inside a
 * `TJ` array join directly; `Td`/`TD`/`T*` positioning operators become new
 * lines so paragraph structure survives the flattening.
 */
function extractTextBlock(block: string): string {
  const parts: string[] = []
  // Literal strings `(…)` with balanced-paren and escape awareness.
  const literal = /\((?:\\.|[^\\()])*\)/g
  // Split the block on positioning operators first so each text segment lands
  // on its own line.
  for (const segment of block.split(/(?:^|\s)(?:Td|TD|T\*)\b/)) {
    const strings: string[] = []
    for (const match of segment.matchAll(literal)) {
      strings.push(decodeLiteralString(match[0].slice(1, -1)))
    }
    if (strings.length > 0) parts.push(strings.join(''))
  }
  return parts.join('\n')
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

/**
 * Read a PDF: its text layer, page count and whether it is encrypted.
 * `maxChars` stops reading once that much text has been collected, so a long
 * file is never inflated past what the caller keeps.
 */
export function readPdf(bytes: Uint8Array, options: { maxChars?: number } = {}): PdfReadResult {
  const maxChars = options.maxChars ?? Number.POSITIVE_INFINITY
  // A view, not a copy: a large upload should be held in memory once.
  const source = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1')
  // An encrypted file names its security handler in the trailer.
  const encrypted = /\/Encrypt\s*(?:\d+\s+\d+\s+R|<<)/.test(source)
  const pages = source.match(/\/Type\s*\/Page(?![A-Za-z])/g)?.length ?? 0
  const lines: string[] = []
  let chars = 0

  const streamRe = /stream\r?\n/g
  for (const match of encrypted ? [] : source.matchAll(streamRe)) {
    // Text past the caller's ceiling would be cut anyway; stop reading rather
    // than inflate the rest of a long file into memory.
    if (chars >= maxChars) break
    const start = match.index + match[0].length
    const end = source.indexOf('endstream', start)
    if (end === -1) continue
    // The object dictionary sits before the stream keyword on the same object.
    const dictStart = source.lastIndexOf('<<', match.index)
    const dictionary = dictStart === -1 ? '' : source.slice(dictStart, match.index)
    // Images are most of a large file's bytes and never hold text; inflating
    // one only to scan it would also read its pixels as text operators.
    if (/\/Subtype\s*\/Image/.test(dictionary)) continue
    const raw = Buffer.from(source.slice(start, end).replace(/\r?\n$/, ''), 'latin1')

    let content: string
    if (dictionary.includes('FlateDecode')) {
      const inflated = inflateBounded(raw)
      if (!inflated) continue // A stream that does not inflate is not a text stream.
      content = inflated.toString('latin1')
    } else if (dictionary.includes('Filter')) {
      continue // DCTDecode (images) and friends carry no usable text.
    } else {
      content = raw.toString('latin1')
    }

    for (const block of content.matchAll(/BT([\s\S]*?)ET/g)) {
      const text = extractTextBlock(block[1])
      if (text.trim()) {
        lines.push(text)
        chars += text.length + 1
      }
    }
  }

  const text = lines
    .join('\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { text, pageCount: pages > 0 ? pages : null, encrypted }
}

/**
 * Extract the text layer of a PDF, one line per text segment. Returns an
 * empty string when the file has no extractable text (scanned images, an
 * encrypted file, or a file that is not a PDF at all) — the caller decides
 * what that means.
 */
export function extractPdfText(bytes: Uint8Array, options: { maxChars?: number } = {}): string {
  return readPdf(bytes, options).text
}
