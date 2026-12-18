/**
 * Split a document's or web page's extracted text into passages for
 * retrieval. Pure: no I/O, so ingest and the startup backfill share it.
 *
 * The text is read as lines. A markdown heading (`# Billing`) becomes the
 * heading carried by the passages under it, and is dropped from their text.
 * A short title-like line that opens a block and is followed by prose
 * (`Refund policy`, no closing punctuation) becomes the heading too, but
 * stays in the text, so no word of the source is ever lost. Every line is
 * split into sentences, and an over-long sentence into words
 * (or, with no spaces at all, into fixed slices). Those pieces are packed into
 * passages of about `KNOWLEDGE_CHUNK_TARGET_CHARS`, each starting with the
 * last `KNOWLEDGE_CHUNK_OVERLAP_CHARS` or so of the passage before it, so a
 * fact that straddles a boundary is whole in at least one passage. A new
 * heading always starts a new passage, without overlap from the old section.
 */

/** The size a passage is packed to. */
export const KNOWLEDGE_CHUNK_TARGET_CHARS = 1500
/** About how much of a passage's end the next passage repeats. */
export const KNOWLEDGE_CHUNK_OVERLAP_CHARS = 200
/** No passage is longer than this, whatever the input. */
export const KNOWLEDGE_CHUNK_MAX_CHARS = 1600

/** The longest single piece; a passage always has room for overlap plus one piece. */
const PIECE_MAX_CHARS = KNOWLEDGE_CHUNK_TARGET_CHARS - KNOWLEDGE_CHUNK_OVERLAP_CHARS
const HEADING_MAX_CHARS = 80
const HEADING_MAX_WORDS = 10

export interface KnowledgeChunk {
  ordinal: number
  heading: string | null
  content: string
}

/** One packable piece of text and the separator that preceded it in the source. */
interface Piece {
  text: string
  sep: '\n\n' | '\n' | ' '
  heading: string | null
}

const MARKDOWN_HEADING_OPEN = /^#{1,6}\s/

/**
 * The title of a markdown heading line (`## Title`, `## Title ##`), or null for
 * any other line. `line` has its whitespace collapsed to single spaces and
 * trimmed. Closing `#` marks and the space before them are not part of the
 * title, and a title made only of `#` is its first `#`.
 */
function markdownHeadingTitle(line: string): string | null {
  const open = MARKDOWN_HEADING_OPEN.exec(line)
  if (!open) return null
  const rest = line.slice(open[0].length)
  let end = rest.length
  while (end > 0 && rest[end - 1] === '#') end--
  if (end > 0 && rest[end - 1] === ' ') end--
  return rest.slice(0, Math.max(end, 1))
}

/** A title-like line: short, few words, starts with a capital or digit, no closing punctuation. */
function looksLikeHeading(line: string): boolean {
  if (line.length > HEADING_MAX_CHARS) return false
  if (/[.!?,;:]$/.test(line)) return false
  if (!/^[\p{Lu}\p{N}]/u.test(line)) return false
  return line.split(/\s+/).length <= HEADING_MAX_WORDS
}

/** Split an over-long run into pieces of at most `PIECE_MAX_CHARS`, on word breaks when it has any. */
function splitLong(text: string): string[] {
  if (text.length <= PIECE_MAX_CHARS) return [text]
  const out: string[] = []
  let rest = text
  while (rest.length > PIECE_MAX_CHARS) {
    const window = rest.slice(0, PIECE_MAX_CHARS + 1)
    const lastSpace = window.lastIndexOf(' ')
    const cut = lastSpace > PIECE_MAX_CHARS / 2 ? lastSpace : PIECE_MAX_CHARS
    out.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) out.push(rest)
  return out
}

/** Read the text into headed pieces. */
function toPieces(text: string): Piece[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const pieces: Piece[] = []
  let heading: string | null = null
  let blankBefore = true
  // True at the start of the text and after a line that closed a sentence.
  let blockStart = true

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\s+/g, ' ').trim()
    if (!line) {
      blankBefore = true
      blockStart = true
      continue
    }
    const title = markdownHeadingTitle(line)
    if (title !== null) {
      // A markdown heading is context for the passages under it, not passage text.
      heading = title.slice(0, HEADING_MAX_CHARS)
      blankBefore = true
      blockStart = true
      continue
    }
    let j = i + 1
    while (j < lines.length && !lines[j].trim()) j++
    const next = j < lines.length ? lines[j].replace(/\s+/g, ' ').trim() : ''
    // A title-like line opening a block, followed by prose rather than another
    // short line (a run of short lines is a list), names the section. It stays
    // in the passage text too, so no word of the source is lost.
    if (blockStart && next && looksLikeHeading(line) && !looksLikeHeading(next)) {
      heading = line.slice(0, HEADING_MAX_CHARS)
    }
    const sentences = line.split(/(?<=[.!?])\s+/).flatMap(splitLong)
    sentences.forEach((sentence, index) => {
      const sep = index > 0 ? ' ' : blankBefore ? '\n\n' : '\n'
      pieces.push({ text: sentence, sep, heading })
    })
    blankBefore = false
    // A colon introduces a list, whose short lines are not headings.
    blockStart = /[.!?]$/.test(line)
  }
  return pieces
}

/** The tail of a passage the next one repeats: whole trailing pieces, or a word-cut slice. */
function overlapOf(pieces: Piece[]): Piece[] {
  const kept: Piece[] = []
  let length = 0
  for (let i = pieces.length - 1; i >= 0; i--) {
    const add = pieces[i].text.length + (kept.length > 0 ? kept[0].sep.length : 0)
    if (length + add > KNOWLEDGE_CHUNK_OVERLAP_CHARS) break
    kept.unshift(pieces[i])
    length += add
  }
  if (kept.length > 0) return kept
  const last = pieces.at(-1)
  if (!last) return []
  const tail = last.text.slice(-KNOWLEDGE_CHUNK_OVERLAP_CHARS)
  const space = tail.indexOf(' ')
  const cut = space > 0 && space < tail.length / 2 ? tail.slice(space + 1) : tail
  return [{ ...last, text: cut }]
}

function render(pieces: Piece[]): string {
  return pieces.map((p, i) => (i === 0 ? p.text : `${p.sep}${p.text}`)).join('')
}

function renderedLength(pieces: Piece[]): number {
  return pieces.reduce((n, p, i) => n + p.text.length + (i === 0 ? 0 : p.sep.length), 0)
}

/** Split extracted text into ordered, overlapping, headed passages. */
export function chunkKnowledgeText(text: string): KnowledgeChunk[] {
  const pieces = toPieces(text)
  const chunks: KnowledgeChunk[] = []
  let current: Piece[] = []
  let length = 0
  // How many leading pieces of `current` are overlap repeated from the passage before.
  let carried = 0
  let heading: string | null = null

  const emit = () => {
    if (current.length > carried) {
      chunks.push({ ordinal: chunks.length, heading, content: render(current) })
    }
  }

  for (const piece of pieces) {
    if (current.length > 0 && piece.heading !== heading) {
      // A new section starts a new passage, with no overlap from the old one.
      emit()
      current = []
      length = 0
      carried = 0
    }
    if (current.length === carried) heading = piece.heading
    const add = piece.text.length + (current.length > 0 ? piece.sep.length : 0)
    if (current.length > carried && length + add > KNOWLEDGE_CHUNK_TARGET_CHARS) {
      emit()
      current = overlapOf(current)
      carried = current.length
    }
    current.push(piece)
    length = renderedLength(current)
  }
  emit()
  return chunks
}
