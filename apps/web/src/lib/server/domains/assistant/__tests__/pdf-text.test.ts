import { describe, it, expect } from 'vitest'
import { deflateSync } from 'node:zlib'
import { extractPdfText, readPdf, PdfReadTimeout, PDF_MAX_STREAM_BYTES } from '../pdf-text'

/**
 * Build the smallest PDF that carries real content: one FlateDecode-compressed
 * content stream with the given text-showing operators inside a BT…ET block.
 * The extractor scans for streams rather than parsing xref tables, so a
 * skeletal file like this exercises the same code path as a full document.
 */
function buildPdf(contentStreamOps: string, compress = true): Uint8Array {
  const stream = compress
    ? deflateSync(Buffer.from(contentStreamOps, 'latin1'))
    : Buffer.from(contentStreamOps, 'latin1')
  const filter = compress ? ' /Filter /FlateDecode' : ''
  const pdf = [
    '%PDF-1.4',
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj`,
    `2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj`,
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj`,
    `4 0 obj\n<< /Length ${stream.length}${filter} >>\nstream\n${stream.toString('latin1')}\nendstream\nendobj`,
    'trailer\n<< /Root 1 0 R >>\n%%EOF',
  ].join('\n')
  return new Uint8Array(Buffer.from(pdf, 'latin1'))
}

describe('extractPdfText', () => {
  it('extracts text from a FlateDecode content stream', () => {
    const ops = 'BT /F1 12 Tf 72 720 Td (Refunds are available within 30 days.) Tj ET'
    const text = extractPdfText(buildPdf(ops))
    expect(text).toContain('Refunds are available within 30 days.')
  })

  it('joins TJ array segments and starts a new line at Td', () => {
    const ops =
      'BT /F1 12 Tf 72 720 Td ' + '[(Quarterly) -20 (Report)] TJ ' + '0 -14 Td (Second line.) Tj ET'
    const text = extractPdfText(buildPdf(ops))
    expect(text).toContain('QuarterlyReport')
    expect(text).toContain('\nSecond line.')
  })

  it('decodes literal-string escapes', () => {
    const ops = 'BT /F1 12 Tf 72 720 Td (50\\% off \\(today only\\)) Tj ET'
    const text = extractPdfText(buildPdf(ops))
    expect(text).toContain('50% off (today only)')
  })

  it('extracts from an uncompressed stream too', () => {
    const ops = 'BT /F1 12 Tf 72 720 Td (Plain stream text.) Tj ET'
    const text = extractPdfText(buildPdf(ops, false))
    expect(text).toContain('Plain stream text.')
  })

  it('returns an empty string for a PDF with no text layer (scanned image)', () => {
    // An image-only page: the content stream draws an image, shows no text.
    const ops = 'q 200 0 0 100 0 0 cm /Im1 Do Q'
    expect(extractPdfText(buildPdf(ops))).toBe('')
  })

  it('returns an empty string for input that is not a PDF at all', () => {
    expect(extractPdfText(new Uint8Array(Buffer.from('not a pdf')))).toBe('')
  })
})

/** A PDF of raw object strings, joined with newlines. */
function pdfOf(...objects: string[]): Uint8Array {
  return new Uint8Array(Buffer.from(['%PDF-1.4', ...objects, '%%EOF'].join('\n'), 'latin1'))
}

function streamObject(n: number, dictionary: string, body: Buffer): string {
  return `${n} 0 obj\n<< /Length ${body.length}${dictionary} >>\nstream\n${body.toString('latin1')}\nendstream\nendobj`
}

describe('readPdf', () => {
  it('counts pages and reports an unencrypted file', () => {
    const result = readPdf(buildPdf('BT (One page.) Tj ET'))
    expect(result).toEqual({ text: 'One page.', pageCount: 1, encrypted: false })
  })

  it('reports a password-protected file and reads none of its streams', () => {
    const body = Buffer.from('BT (Looks like text.) Tj ET', 'latin1')
    const pdf = pdfOf(streamObject(4, '', body), 'trailer\n<< /Root 1 0 R /Encrypt 9 0 R >>')
    expect(readPdf(pdf)).toMatchObject({ encrypted: true, text: '' })
  })

  it('skips image streams, whose pixels would otherwise read as text operators', () => {
    // Compressed "pixels" that happen to contain a text block.
    const pixels = deflateSync(Buffer.from('BT (pixel noise) Tj ET', 'latin1'))
    const text = deflateSync(Buffer.from('BT (Real caption.) Tj ET', 'latin1'))
    const pdf = pdfOf(
      streamObject(5, ' /Type /XObject /Subtype /Image /Filter /FlateDecode', pixels),
      streamObject(4, ' /Filter /FlateDecode', text)
    )
    expect(readPdf(pdf).text).toBe('Real caption.')
  })

  it('stops reading once maxChars of text are collected', () => {
    const streams = Array.from({ length: 20 }, (_, i) =>
      streamObject(
        10 + i,
        ' /Filter /FlateDecode',
        deflateSync(Buffer.from(`BT (Stream ${i} text.) Tj ET`, 'latin1'))
      )
    )
    const text = readPdf(pdfOf(...streams), { maxChars: 30 }).text
    expect(text).toContain('Stream 0 text.')
    expect(text).not.toContain('Stream 5 text.')
  })

  it('keeps a bounded prefix of a stream that inflates past the per-stream limit', () => {
    const line = 'BT (Lorem ipsum dolor sit amet.) Tj ET\n'
    const huge = line.repeat(Math.ceil((PDF_MAX_STREAM_BYTES * 1.5) / line.length))
    const pdf = pdfOf(streamObject(4, ' /Filter /FlateDecode', deflateSync(Buffer.from(huge))))
    const text = readPdf(pdf).text
    expect(text.startsWith('Lorem ipsum dolor sit amet.')).toBe(true)
    // Some of the stream, never all of it.
    expect(text.length).toBeGreaterThan(1000)
    expect(text.length).toBeLessThan(PDF_MAX_STREAM_BYTES)
  })
})

/**
 * Crafted files, each a few megabytes, that made the earlier reader's
 * backtracking regexes and repeated searches run for minutes or hours while
 * blocking the event loop. Each must now finish well inside two seconds.
 */
describe('readPdf on crafted input', () => {
  const MB = 1024 * 1024
  const latin1 = (text: string) => new Uint8Array(Buffer.from(text, 'latin1'))
  const uncompressed = (ops: string) =>
    latin1(
      `%PDF-1.4\n4 0 obj\n<< /Length ${ops.length} >>\nstream\n${ops}\nendstream\nendobj\n%%EOF`
    )

  function timed(bytes: Uint8Array): { ms: number; text: string } {
    const started = performance.now()
    const { text } = readPdf(bytes, { maxChars: 2_000_000 })
    return { ms: performance.now() - started, text }
  }

  it('a literal string holding megabytes of spaces', () => {
    const { ms, text } = timed(uncompressed(`BT (a${' '.repeat(3 * MB)}b) Tj ET`))
    expect(ms).toBeLessThan(2000)
    expect(text.startsWith('a')).toBe(true)
  })

  it('a stream of nothing but BT operators', () => {
    expect(timed(uncompressed('BT'.repeat(1.5 * MB))).ms).toBeLessThan(2000)
  })

  it('a text block that never ends, then megabytes of operands', () => {
    expect(timed(uncompressed(`BT ${'1 '.repeat(1.5 * MB)}`)).ms).toBeLessThan(2000)
  })

  it('an unclosed string of nested parentheses', () => {
    expect(timed(uncompressed(`BT ${'('.repeat(3 * MB)}`)).ms).toBeLessThan(2000)
  })

  it('stream keywords with no endstream', () => {
    expect(timed(latin1(`%PDF-1.4\n${'stream\n'.repeat(500_000)}`)).ms).toBeLessThan(2000)
  })

  it('hundreds of thousands of empty streams', () => {
    const many = latin1(`%PDF-1.4\n${'<<>>stream\nendstream\n'.repeat(200_000)}`)
    expect(timed(many).ms).toBeLessThan(2000)
  })

  it('an encryption key with a megabyte-long number', () => {
    expect(timed(latin1(`%PDF-1.4\n/Encrypt ${'9'.repeat(3 * MB)}`)).ms).toBeLessThan(2000)
  })

  it('stops with PdfReadTimeout once its time budget is spent', () => {
    const big = uncompressed(`BT ${'(x) Tj '.repeat(600_000)} ET`)
    expect(() => readPdf(big, { budgetMs: -1 })).toThrow(PdfReadTimeout)
  })
})
