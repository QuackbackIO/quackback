import { getSchema } from '@tiptap/core'
import { TableKit } from '@tiptap/extension-table'
import StarterKit from '@tiptap/starter-kit'
import {
  markdownToTiptapJson,
  markdownToTiptapJsonWithReview,
  projectContentJsonToMarkdown,
} from '../../src/lib/server/markdown-tiptap'
import { collectHeadings, createHeadingIds, plainText } from '../../src/lib/shared/heading-ids'
import { compact, digest, type Document } from './article'

// Only the extensions needed for the subset of HTML the exporter accepts.
const schema = getSchema([StarterKit, TableKit])
type Node = ReturnType<typeof markdownToTiptapJson>

// The destination may normalize whitespace and punctuation or add labels.
// Every source text node must still occur in order. Code is compared separately.
function covers(expected: string[], text: string) {
  const actual = compact(text)
  let cursor = 0
  for (const segment of expected) {
    const at = actual.indexOf(segment, cursor)
    if (at < 0) return false
    cursor = at + segment.length
  }
  return true
}

// Markdown can move spaces outside emphasis and merge adjacent text nodes.
// Compare exact text, block boundaries and the marks on each run of visible
// characters, including repeated links to the same destination.
function signature(doc: Node) {
  const parts: unknown[] = []
  let offset = 0
  let lastMarks = ''
  function visit(node: Node) {
    if (node.type === 'text') {
      const text = node.text ?? ''
      const start = text.search(/\S/)
      const marks = JSON.stringify(node.marks ?? [])
      if (start >= 0 && marks !== lastMarks) {
        parts.push([offset + start, marks])
        lastMarks = marks
      }
      offset += text.length
      return
    }
    parts.push([offset, node.type, node.attrs])
    for (const child of node.content ?? []) visit(child)
    parts.push([offset])
  }
  visit(doc)
  return JSON.stringify([plainText(doc), parts])
}

// A code block inside an ordered list becomes its own block with literal
// numbers on the surrounding paragraphs. The serializer writes "1. " as
// a new list. Start a new chunk at each such paragraph, so the only marker
// we escape is at its start. Real lists and fenced examples stay intact.
function projectForReview(doc: Node) {
  const blocks = doc.content ?? []
  const starts: number[] = []
  for (const [i, block] of blocks.entries()) {
    if (block.type === 'paragraph' && /^\d{1,9}\.(?:\s|$)/.test(block.content?.[0]?.text ?? ''))
      starts.push(i)
  }
  if (!starts.length) return projectContentJsonToMarkdown(doc, '')
  const chunks: string[] = []
  if (starts[0] !== 0) starts.unshift(0)
  for (const [i, start] of starts.entries()) {
    const content = blocks.slice(start, starts[i + 1])
    const text = projectContentJsonToMarkdown({ ...doc, content }, '')
    if (!text) return ''
    chunks.push(
      content[0]?.type === 'paragraph' ? text.replace(/^(\d{1,9})\.(?=\s|$)/, '$1\\.') : text
    )
  }
  return chunks.join('\n\n')
}

// Parse with the same editor as import plan/apply. A successful API replay
// alone cannot detect changes introduced on the first Markdown parse.
export function preflight(source: Document, markdown: string, links: string[]) {
  const { doc: initial, simplifiedInlineCode } = markdownToTiptapJsonWithReview(markdown)
  const proposed = simplifiedInlineCode ? projectForReview(initial) : markdown
  const doc = simplifiedInlineCode ? markdownToTiptapJson(proposed) : initial
  const hrefs = new Set<string>()
  const code: string[] = [],
    segments: string[] = [],
    cells: string[] = []
  let tables = 0
  function visit(n: Node) {
    if (n.type === 'codeBlock') {
      code.push(digest(plainText(n)))
      return
    }
    if (n.type === 'text') segments.push(n.text ?? '')
    if (n.type === 'table') tables++
    if (n.type === 'tableHeader' || n.type === 'tableCell') cells.push(plainText(n))
    for (const m of n.marks ?? []) {
      if (m.type === 'link' && typeof m.attrs?.href === 'string') hrefs.add(m.attrs.href)
    }
    for (const c of n.content ?? []) visit(c)
  }
  visit(doc)
  const anchors = new Set(createHeadingIds(collectHeadings(doc)).values())
  const issue = () => {
    if (!proposed || proposed.includes('\0') || proposed.length > 200000) return 'length'
    if (simplifiedInlineCode && signature(initial) !== signature(doc)) return 'changed_inline_code'
    try {
      schema.nodeFromJSON(doc).check()
    } catch {
      // The editor's error message can contain the original article text.
      return 'invalid_editor_content'
    }
    if (code.length !== source.code.length || code.some((hash, i) => hash !== source.code[i]))
      return 'changed_code'
    if (
      tables !== source.tables ||
      cells.length !== source.cells.length ||
      cells.some((cell, i) => !covers(source.cells[i]!, cell))
    )
      return 'changed_table'
    if (!covers(source.segments, segments.join(''))) return 'missing_text'
    if (links.some((href) => !hrefs.has(href))) return 'missing_link'
  }
  return { anchors, issue: issue(), markdown: proposed, simplifiedInlineCode }
}
