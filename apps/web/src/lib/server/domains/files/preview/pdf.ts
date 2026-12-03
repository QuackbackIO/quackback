/**
 * PDF: page count, page one as a PNG thumbnail, and the text of the first
 * pages (`derivePdfPreview`), or the whole text layer of a knowledge
 * document (`readPdfText`). An unreadable document throws.
 */
import { tidyExtractedText } from '@/lib/server/content/extracted-text'
import { loadMupdf, destroy, cappedRenderScale, renderThumbnail } from './mupdf'
import {
  NO_DEADLINE,
  cleanText,
  clip,
  normalizeExcerpt,
  EXCERPT_MAX_CHARS,
  type DerivedObject,
  type PreviewResult,
} from './result'
import type { Deadline } from './result'

/** Thumbnail width; neither side may exceed the cap. */
const THUMB_WIDTH = 480
const THUMB_MAX_SIDE = 1200
/** Pages whose text is read for the excerpt. */
const TEXT_PAGES = 10

export async function derivePdfPreview(
  bytes: Uint8Array,
  deadline: Pick<Deadline, 'check'> = NO_DEADLINE
): Promise<PreviewResult> {
  const mupdf = await loadMupdf()
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf')
  try {
    if (doc.needsPassword()) throw new Error('Encrypted PDF')
    const pages = doc.countPages()
    if (!Number.isSafeInteger(pages) || pages < 1) throw new Error('PDF has no pages')
    deadline.check()

    const first = doc.loadPage(0)
    let thumb: DerivedObject
    try {
      const [x0, y0, x1, y1] = first.getBounds()
      const width = x1 - x0
      const height = y1 - y0
      if (!(width > 0 && height > 0)) throw new Error('PDF page has no area')
      const scale = cappedRenderScale(
        width,
        height,
        Math.min(THUMB_WIDTH / width, THUMB_MAX_SIDE / height)
      )
      thumb = renderThumbnail(mupdf, first, scale, { extras: true })
    } finally {
      destroy(first)
    }

    const parts: string[] = []
    let length = 0
    for (let i = 0; i < Math.min(pages, TEXT_PAGES) && length < EXCERPT_MAX_CHARS; i++) {
      deadline.check()
      const page = doc.loadPage(i)
      try {
        const text = page.toStructuredText('preserve-whitespace')
        const s = text.asText()
        destroy(text)
        parts.push(s)
        length += s.length
      } finally {
        destroy(page)
      }
    }

    return {
      status: 'ready',
      meta: { pages },
      excerpt: normalizeExcerpt(parts.join('\n\n')),
      derived: [thumb],
    }
  } finally {
    destroy(doc)
  }
}

/** A PDF's whole text layer, or that it is locked. */
export type PdfText =
  | { encrypted: true }
  | {
      encrypted: false
      /** Clean, tidied text of the pages read, at most `maxChars` characters. */
      text: string
      /** Pages in the document, whether or not every one was read. */
      pageCount: number
    }

/**
 * Every page's text, in order, until `maxChars` characters are collected.
 * mupdf maps each font's glyphs to characters (ToUnicode maps, Type0 fonts,
 * hex strings), so a PDF printed by a browser or exported by an office suite
 * reads as it shows. A document that will not open, or opens with no pages,
 * throws; one with pages but no text layer (a scan) returns empty text. A
 * password is an answer, not an error, so it returns rather than throws.
 */
export async function readPdfText(
  bytes: Uint8Array,
  maxChars: number,
  deadline: Pick<Deadline, 'check'> = NO_DEADLINE
): Promise<PdfText> {
  const mupdf = await loadMupdf()
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf')
  try {
    if (doc.needsPassword()) return { encrypted: true }
    const pageCount = doc.countPages()
    if (!Number.isSafeInteger(pageCount) || pageCount < 1) throw new Error('PDF has no pages')

    const parts: string[] = []
    let length = 0
    for (let i = 0; i < pageCount && length < maxChars; i++) {
      deadline.check()
      const page = doc.loadPage(i)
      try {
        const text = page.toStructuredText('preserve-whitespace')
        const s = text.asText()
        destroy(text)
        parts.push(s)
        length += s.length
      } finally {
        destroy(page)
      }
    }
    deadline.check()

    // Clean before tidying: a control character removed can leave a line
    // with only trailing spaces, which tidying then drops.
    const joined = cleanText(clip(parts.join('\n\n'), maxChars)).replace(/\r\n?/g, '\n')
    return { encrypted: false, text: tidyExtractedText(joined), pageCount }
  } finally {
    destroy(doc)
  }
}
