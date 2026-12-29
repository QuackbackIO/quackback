import type { ListItem, Nodes } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { TiptapContent } from '@/lib/server/db'
import { markdownToTiptapJson } from '@/lib/server/markdown-tiptap'
import { markdownFitsParser } from '@/lib/server/markdown-budget'
import { ValidationError } from '@/lib/shared/errors'
import { collectHeadings, createHeadingIds, plainText } from '@/lib/shared/heading-ids'

const sourceParser = unified().use(remarkParse).freeze()

// A tab or extra spaces can make the editor drop a fenced block. Align
// only a simple paragraph + fence item at the editor's content column.
// Other blocks can change how the editor reads the list indentation.
function alignListFence(item: ListItem, lines: string[]) {
  const [first, child] = item.children
  if (first?.type !== 'paragraph' || !first.position) return
  if (child?.type !== 'code' || !child.position) return
  const { line, column } = first.position.start
  if (item.position?.start.line !== line) return
  const marker = lines[line - 1]!.slice(0, column - 1)
  if (!/^ *(?:[-+*]|\d{1,9}[.)]) +$/.test(marker)) return
  // The editor consumes one space after an ordered marker. Using the
  // full padding here can turn its fence into indented literal text.
  const width = /\d[.)] /.test(marker) ? marker.trimEnd().length + 1 : marker.length
  const indent = ' '.repeat(width)
  const { start, end } = child.position
  const opening = lines[start.line - 1]!
  const prefix = opening.slice(0, start.column - 1)
  if (prefix === indent || !/^[ \t]+$/.test(prefix)) return
  const fence = /^(?:`{3,}|~{3,})/.exec(opening.slice(prefix.length))?.[0]
  if (!fence || end.line === start.line) return
  const close = lines[end.line - 1]!.slice(prefix.length)
  if (!close.startsWith(fence) || !/^(?:`+|~+)[ \t]*$/.test(close)) return
  const block = lines.slice(start.line - 1, end.line)
  // Spaces on an otherwise blank line need no prefix. Reconciliation
  // below restores the original CommonMark value, including whitespace.
  if (block.some((s) => !s.startsWith(prefix) && /[^ \t]/.test(s))) return
  for (let i = start.line - 1; i < end.line; i++) {
    const text = lines[i]!
    lines[i] = text.startsWith(prefix) ? indent + text.slice(prefix.length) : ''
  }
}

function changedCode(): never {
  throw new ValidationError(
    'IMPORT_CODE',
    'A code block changed during conversion. Move the code outside its list or quote and review the selection.'
  )
}

/**
 * The editor can leave list indentation inside code, or expand source tabs.
 * Compare affected fences with the CommonMark interpretation used by the CLI.
 * Never guess block boundaries or accept a change to non-whitespace text.
 */
export function parseArticleMarkdown(markdown: string): TiptapContent {
  if (!/^(?:[ \t>]|[-+*][ \t]|\d{1,9}[.)][ \t])+(?:`{3,}|~{3,})/m.test(markdown))
    return markdownToTiptapJson(markdown)
  const source = markdown.replace(/\r\n?/g, '\n')
  let parsed
  try {
    if (!markdownFitsParser(source)) return changedCode()
    parsed = sourceParser.parse(source)
  } catch {
    return changedCode()
  }
  // Line up top-level fences indented by 1–3 spaces. Remove only the container
  // indent within the bounds of those CommonMark blocks.
  let lines: string[] | undefined
  let listColumn: number | undefined
  for (const node of parsed.children) {
    if (node.type === 'list') {
      // The parsers can disagree on the depth of a repeated list at a
      // different indent. Only adjust same-column, top-level items.
      listColumn ??= node.position?.start.column
      for (const item of node.children) {
        if (item.position?.start.column !== listColumn || item.children.length !== 2) continue
        lines ??= source.split('\n')
        alignListFence(item, lines)
      }
      continue
    }
    listColumn = undefined
    if (node.type !== 'code' || !node.position) continue
    const { start, end } = node.position
    const indent = start.column - 1
    if (indent < 1 || indent > 3) continue
    lines ??= source.split('\n')
    for (let i = start.line - 1; i < end.line; i++) {
      const line = lines[i]!
      let j = 0
      while (j < indent && line[j] === ' ') j++
      lines[i] = line.slice(j)
    }
  }
  const expected: SourceBlock[] = []
  const pending: { node: Nodes; listDepth: number }[] = [{ node: parsed, listDepth: 0 }]
  while (pending.length) {
    const { node, listDepth } = pending.pop()!
    if (node.type === 'code') expected.push({ value: node.value, listDepth })
    if ('children' in node) {
      const depth = node.type === 'listItem' ? listDepth + 1 : listDepth
      for (let i = node.children.length - 1; i >= 0; i--)
        pending.push({ node: node.children[i]!, listDepth: depth })
    }
  }
  const doc = markdownToTiptapJson(lines?.join('\n') ?? source)
  reconcileCodeBlocks(doc, expected)
  return doc
}

type SourceBlock = { value: string; listDepth: number }

/** What the converter may change in code: indents, and a line separator it reads as a space. */
const CODE_SPACING = /[ \t\u2028\u2029]/g

export function reconcileCodeBlocks(doc: TiptapContent, expected: SourceBlock[]) {
  let index = 0
  const stack = [{ node: doc, listDepth: 0 }]
  while (stack.length) {
    const { node, listDepth } = stack.pop()!
    if (node.type === 'codeBlock') {
      const block = expected[index++]
      if (!block || block.listDepth !== listDepth) changedCode()
      const original = block.value
      const actual = plainText(node)
      if (original.replace(CODE_SPACING, '') !== actual.replace(CODE_SPACING, '')) changedCode()
      if (original !== actual) node.content = original ? [{ type: 'text', text: original }] : []
    }
    if (node.content) {
      const depth = node.type === 'listItem' || node.type === 'taskItem' ? listDepth + 1 : listDepth
      for (let i = node.content.length - 1; i >= 0; i--)
        stack.push({ node: node.content[i]!, listDepth: depth })
    }
  }
  if (index !== expected.length) changedCode()
}

/**
 * Import links use Markdown source IDs. The help center instead derives
 * ASCII heading IDs from the editor document and reserves every natural
 * slug before assigning suffixes. Keep the same duplicate order as the CLI.
 */
export function headingTargets(doc: TiptapContent) {
  const headings = collectHeadings(doc)
  const actual = createHeadingIds(headings)
  const aliases = new Map<string, string>()
  const used = new Set<string>()
  const suffixes = new Map<string, number>()
  for (const h of headings) {
    const name = plainText(h).trim()
    const base =
      /\{#([^}]+)\}$/.exec(name)?.[1] ??
      name
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, '')
        .replace(/\s/g, '-')
    let id = base,
      next = suffixes.get(base) ?? 1
    while (used.has(id)) id = base + '-' + next++
    used.add(id)
    suffixes.set(base, next)
    const target = actual.get(h)
    if (target && id) aliases.set(id, target)
  }
  // The website/export path may already provide a help-center fragment.
  for (const value of actual.values()) if (!used.has(value)) aliases.set(value, value)
  return aliases
}

export function resolveFragment(targets: Map<string, string>, fragment: string) {
  let id: string | undefined
  try {
    id = targets.get(decodeURIComponent(fragment.slice(1)))
  } catch {
    // Report an invalid escape like a missing target, without echoing the URL.
  }
  if (!id)
    throw new ValidationError(
      'IMPORT_LINK',
      'A link has no matching heading in the converted article.'
    )
  return '#' + id
}
