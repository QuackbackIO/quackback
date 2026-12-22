import type { Nodes } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { object } from '../result'

export interface MkdocsOptions {
  customToc: boolean
  attributes: boolean
  nestedFences: boolean
}

const attributeExtensions = new Set([
  'attr_list',
  'markdown.extensions.attr_list',
  'extra',
  'markdown.extensions.extra',
  'pymdownx.extra',
])

export function mkdocsOptions(extensions: unknown): MkdocsOptions {
  const result = { customToc: false, attributes: false, nestedFences: false }
  for (const entry of Array.isArray(extensions) ? extensions : [extensions]) {
    const names = object(entry) ? Object.keys(entry) : [entry]
    if (names.includes('pymdownx.superfences') || names.includes('pymdownx.extra'))
      result.nestedFences = true
    if (names.some((name) => typeof name === 'string' && attributeExtensions.has(name)))
      result.attributes = true
    if (!object(entry)) continue
    const toc = entry.toc ?? entry['markdown.extensions.toc']
    if (object(toc) && ('slugify' in toc || ('separator' in toc && toc.separator !== '-')))
      result.customToc = true
  }
  return result
}

export type Heading = { name: string; alias: string; explicit?: string }

// Only recognize options for which we know SuperFences starts a block.
// If the opener is unclear, its closer must not become the next opener.
function panelFence(line: string) {
  const start = /^([ \t]+)(?:`{3,}|~{3,})/.exec(line)
  if (!start) return
  const tail = line.slice(start[0].length)
  if (/[^\S \t\r]/.test(tail)) return
  const info = tail.trim()
  if (
    info &&
    !/^\{\.[\w#+.-]+\}$/.test(info) &&
    !/^[\w#+.-]+(?:[ \t]+(?:title="[^"]+"|(?:hl_lines|linenums)="\d+"))?$/.test(info)
  )
    return
  return { close: start[0], indent: start[1]! }
}

// A nested heading can look like indented code to CommonMark. In a project
// with SuperFences, ignore comments only after seeing a matching closer.
// The standard fenced_code extension does not support nested fences.
export function panelHeading(lines: string[], starts: Set<number>, nestedFences: boolean) {
  for (const start of starts) {
    let tracking = nestedFences
    let fence: ReturnType<typeof panelFence>
    let comment: number | undefined
    for (let i = start + 1; i < lines.length; i++) {
      const line = lines[i]!
      if (/^[ \t]*\r?$/.test(line)) continue
      if (starts.has(i) || !/^(?: {4}|\t)/.test(line)) break
      if (fence && !line.startsWith(fence.indent)) {
        if (comment !== undefined) return comment
        tracking = false
        fence = undefined
      }
      if (
        fence &&
        line.startsWith(fence.close) &&
        /^[ \t]*\r?$/.test(line.slice(fence.close.length))
      ) {
        fence = undefined
        comment = undefined
      } else if (/^\s+#/.test(line)) {
        if (!fence) return i
        comment ??= i
      } else if (tracking && !fence && /^[ \t]+(?:`{3,}|~{3,})/.test(line)) {
        fence = panelFence(line)
        if (!fence) tracking = false
      }
    }
    if (comment !== undefined) return comment
  }
  return undefined
}

// Read a literal trailing attribute list from the last text node. Leave
// code spans alone. A complex list could reserve another heading's ID.
// Return null when we cannot determine the IDs on this page reliably.
export function headingAttributes(name: string, tail: string) {
  const end = tail.trimEnd()
  if (!end.endsWith('}')) return
  const start = end.lastIndexOf(' {')
  if (start === -1) return
  const block = end.slice(start)
  if (end.indexOf(' {') !== start || !name.trimEnd().endsWith(block)) return null
  const tokens = block.slice(2, -1).replace(/^:/, '').trim().split(/\s+/)
  let id: string | undefined
  for (const token of tokens) {
    if (!/^[#.][\p{L}\p{M}\p{N}_.:-]+$/u.test(token)) return null
    if (token.startsWith('#')) {
      if (id) return null
      id = token.slice(1)
    }
  }
  return { title: name.trimEnd().slice(0, -block.length).trim(), id }
}

// Python-Markdown's default toc extension folds accents and joins runs of
// separators. Its second "FAQ" is faq_1. The import service expects faq-1.
// Resolve in source order so one heading's source ID cannot be mistaken for
// another heading's import alias.
export function mkdocsTargets(headings: Heading[]) {
  const targets = new Map<string, string>()
  const next = new Map<string, number>()
  for (const { explicit, alias } of headings)
    if (explicit) targets.set(explicit, targets.has(explicit) ? '' : alias)
  for (const { name, alias, explicit } of headings) {
    if (explicit) continue
    const slug = name
      .normalize('NFKD')
      .replace(/[^\x00-\x7f]/g, '')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .toLowerCase()
      .replace(/[-\s]+/g, '-')
    if (slug.length > 2048) continue
    let id = slug
    if (!id || targets.has(id)) {
      const suffix = /^(.*)_(\d+)$/.exec(slug)
      const base = suffix?.[1] ?? slug
      let n = next.get(slug) ?? Number(suffix?.[2] ?? 0) + 1
      if (!Number.isSafeInteger(n + headings.length)) continue
      do id = base + '_' + n++
      while (targets.has(id))
      next.set(slug, n)
    }
    targets.set(id, alias)
  }
  return targets
}

// Change only literal link destinations. The original Markdown, including
// code, labels, titles and line endings, stays intact. Work on the normalized
// page because reducing a deep heading can move later source positions.
export function rewriteMkdocsLinks(source: string, redirects: Map<string, string>) {
  const stack: Nodes[] = [fromMarkdown(source)]
  const found = new Set<string>()
  const chunks: string[] = []
  let cursor = 0
  while (stack.length) {
    const node = stack.pop()!
    if ('children' in node)
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!)
    if (node.type !== 'link' && node.type !== 'definition') continue
    const url = redirects.get(node.url)
    if (!url) continue
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start === undefined || end === undefined) return
    const from =
      node.type === 'link' ? (node.children.at(-1)?.position?.end.offset ?? start + 1) : start
    const raw = source.slice(from, end)
    const prefix =
      node.type === 'link' ? /^\]\(\s*<?/.exec(raw) : /^\[(?:\\.|[^\]\\])+\]:\s*<?/.exec(raw)
    if (!prefix || !raw.startsWith(node.url, prefix[0].length)) return
    const after = raw[prefix[0].length + node.url.length]
    if (after && !/[\s>)]/.test(after)) return
    const offset = from + prefix[0].length
    if (offset < cursor) return
    chunks.push(source.slice(cursor, offset), url)
    found.add(node.url)
    cursor = offset + node.url.length
  }
  return found.size === redirects.size ? chunks.join('') + source.slice(cursor) : undefined
}
