import type { Nodes } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { TiptapContent } from '@/lib/server/db'
import { markdownToTiptapJson } from '@/lib/server/markdown-tiptap'
import { markdownFitsParser } from '@/lib/server/markdown-budget'
import { ValidationError } from '@/lib/shared/errors'
import { collectHeadings, createHeadingIds, plainText } from '@/lib/shared/heading-ids'

const sourceParser = unified().use(remarkParse).freeze()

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
  // The editor ignores top-level fences indented by 1–3 spaces. Remove only
  // the container indent within the bounds of those CommonMark blocks.
  let lines: string[] | undefined
  for (const node of parsed.children) {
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
  const expected: string[] = []
  const pending: Nodes[] = [parsed]
  while (pending.length) {
    const node = pending.pop()!
    if (node.type === 'code') expected.push(node.value)
    if ('children' in node)
      for (let i = node.children.length - 1; i >= 0; i--) pending.push(node.children[i]!)
  }
  const doc = markdownToTiptapJson(lines?.join('\n') ?? source)
  reconcileCodeBlocks(doc, expected)
  return doc
}

export function reconcileCodeBlocks(doc: TiptapContent, expected: string[]) {
  let index = 0
  const stack = [doc]
  while (stack.length) {
    const node = stack.pop()!
    if (node.type === 'codeBlock') {
      const original = expected[index++]
      const actual = plainText(node)
      if (original === undefined || original.replace(/[ \t]/g, '') !== actual.replace(/[ \t]/g, ''))
        changedCode()
      if (original !== actual) node.content = original ? [{ type: 'text', text: original }] : []
    }
    if (node.content)
      for (let i = node.content.length - 1; i >= 0; i--) stack.push(node.content[i]!)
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
