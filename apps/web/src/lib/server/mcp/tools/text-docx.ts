/**
 * Plain text as a minimal Word document, so an MCP client can add a knowledge
 * document from text it holds. Knowledge documents are PDFs and Word files,
 * read by one ingest job; wrapping text as a .docx sends it through that same
 * job rather than a second path.
 *
 * The archive holds the three parts Word needs and one paragraph per line.
 * Entries are stored, not compressed: the ingest's zip budget refuses an entry
 * over 1 MB that inflates more than 200 times, which very repetitive text
 * would.
 */
import { zipSync, strToU8 } from 'fflate'

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`

const RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`

/**
 * Characters XML 1.0 cannot hold (controls other than tab), as a pattern
 * source. The pattern names control characters on purpose: they are what it
 * removes. A global RegExp keeps `lastIndex` between uses, so each call makes
 * its own rather than sharing one at module scope.
 */
const XML_INVALID_SOURCE = '[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\uFFFE\\uFFFF]'

function escapeXml(text: string): string {
  return text
    .replace(new RegExp(XML_INVALID_SOURCE, 'g'), '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function paragraph(line: string): string {
  if (!line) return '<w:p/>'
  return `<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`
}

/** A .docx whose body is `text`, one paragraph per line. */
export function textToDocx(text: string): Uint8Array {
  const body = text.replace(/\r\n?/g, '\n').split('\n').map(paragraph).join('')
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`
  return zipSync(
    {
      '[Content_Types].xml': strToU8(CONTENT_TYPES),
      '_rels/.rels': strToU8(RELS),
      'word/document.xml': strToU8(document),
    },
    { level: 0 }
  )
}
