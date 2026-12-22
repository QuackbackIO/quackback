import type { Nodes } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { object } from '../result'

type FenceMode = 'standard' | 'super' | 'plain'

export interface MkdocsOptions {
  customToc: boolean
  attributes: boolean
  fences: FenceMode
}

const attributeExtensions = new Set([
  'attr_list',
  'markdown.extensions.attr_list',
  'extra',
  'markdown.extensions.extra',
  'pymdownx.extra',
])

export function mkdocsOptions(extensions: unknown): MkdocsOptions {
  const result: MkdocsOptions = { customToc: false, attributes: false, fences: 'standard' }
  let highlight = true
  for (const entry of Array.isArray(extensions) ? extensions : [extensions]) {
    const names = object(entry) ? Object.keys(entry) : [entry]
    if (names.includes('pymdownx.superfences') || names.includes('pymdownx.extra'))
      result.fences = 'super'
    if (names.some((name) => typeof name === 'string' && attributeExtensions.has(name)))
      result.attributes = true
    if (!object(entry)) continue
    const config = entry['pymdownx.highlight']
    if (object(config) && config.use_pygments === false) highlight = false
    const toc = entry.toc ?? entry['markdown.extensions.toc']
    if (object(toc) && ('slugify' in toc || ('separator' in toc && toc.separator !== '-')))
      result.customToc = true
  }
  if (result.fences === 'super' && !highlight) result.fences = 'plain'
  return result
}

export type Heading = { name: string; alias: string; explicit?: string }

const listMarker = /^ {0,3}(?:[-+*]|\d+\.)[ \t]+/

// CommonMark accepts "1)" and can start a list in the middle of a
// paragraph. Only trust headings in a list that both parsers recognize.
export function listHeadings(nodes: Nodes[], lines: string[]) {
  const headings = new Set<number>()
  for (const node of nodes) {
    if (node.type !== 'list' || !node.position) continue
    const first = node.position.start.line
    if (lines[first - 2]?.trim() || !listMarker.test(lines[first - 1]!)) continue
    for (const item of node.children) {
      for (const child of item.children) {
        if (!child.position) continue
        const line = child.position.start.line
        // After a blank line, Python-Markdown ends a list if the next
        // paragraph starts with less than four columns of indentation.
        if (
          line !== item.position?.start.line &&
          !lines[line - 2]?.trim() &&
          !/^(?: {4}|\t)/.test(lines[line - 1]!)
        )
          break
        if (child.type === 'heading') headings.add(line)
      }
    }
  }
  return headings
}

function insideContainers(line: string) {
  let content = line.trimStart()
  while (true) {
    const next = content.startsWith('>') ? content.slice(1) : content.replace(listMarker, '')
    if (next === content) return content
    content = next.trimStart()
  }
}

function possibleHeading(line: string, previous: string) {
  const content = insideContainers(line)
  return content.startsWith('#') || (!!previous.trim() && /^(?:=+|-+)[ \t\r]*$/.test(content))
}

// Python-Markdown also accepts headings without a space after the marker.
// CommonMark leaves those in paragraph text, even in lists and quotes.
export function compactHeading(line: string) {
  return /^#{1,6}[^\s#]/.test(insideContainers(line))
}

function knownInfo(tail: string, fences: FenceMode) {
  if (/[^\S \t\r]/.test(tail)) return false
  const info = tail.trim()
  if (!info || /^[\w#+.-]+$/.test(info)) return true
  if (info.startsWith('{') && info.endsWith('}')) {
    if (fences === 'standard' && /}[ \t]+\r?$/.test(tail)) return false
    // In braces, Markdown parses these attributes even without highlighting.
    return /^\.[\w#+.-]+(?:[ \t]+\.[\w#+.-]+)*(?:[ \t]+(?:title|hl_lines|linenums)=(?:"[^"]*"|'[^']*'))*$/.test(
      info.slice(1, -1).trim()
    )
  }
  const options = info.replace(/^[\w#+.-]+[ \t]+/, '')
  if (fences === 'standard') return /^hl_lines=(?:"[^"]*"|'[^']*')$/.test(options)
  // SuperFences can ignore the whole opening line for an unknown
  // option, an invalid value or an option that needs highlighting.
  if (fences === 'plain') return false
  const option = /(?:^|[ \t]+)(title|hl_lines|linenums)=(?:"([^"]*)"|'([^']*)')/y
  while (option.lastIndex < options.length) {
    const match = option.exec(options)
    if (!match) return false
    const value = match[2] ?? match[3]!
    if (match[1] === 'hl_lines' && !/^\d+(?:-\d+)?(?:[ \t]+\d+(?:-\d+)?)*$/.test(value))
      return false
    if (match[1] === 'linenums' && !/^\d+(?:[ \t]+\d+){0,2}$/.test(value)) return false
  }
  return true
}

// Only recognize options for which we know SuperFences starts a block.
// If the opener is unclear, its closer must not become the next opener.
function panelFence(line: string, fences: FenceMode) {
  const start = /^([ \t]+)(?:`{3,}|~{3,})/.exec(line)
  if (!start) return
  if (!knownInfo(line.slice(start[0].length), fences)) return
  return { close: start[0], indent: start[1]! }
}

// Python-Markdown and CommonMark count some nested headings differently.
// A single extra heading shifts all later duplicate IDs, even outside a list.
export function headingLayout(
  node: Extract<Nodes, { type: 'heading' | 'code' }>,
  lines: string[],
  fences: FenceMode,
  inList: boolean
) {
  if (!node.position) return
  const { start, end } = node.position
  const first = lines[start.line - 1]!
  const prefix = first.slice(0, start.column - 1)
  if (node.type === 'heading') {
    const quote = /^ {0,3}(?:> ?)+$/.test(prefix)
    const list = inList && listMarker.test(prefix)
    const continuation = inList && prefix === '    ' && !lines[start.line - 2]?.trim()
    if (start.line === end.line) {
      if (!prefix || quote || list || continuation) return
    } else if (end.line === start.line + 1) {
      const underline = lines[end.line - 1]!
      if (/^[-=]/.test(underline)) return
      if (
        (quote || continuation) &&
        underline.startsWith(prefix) &&
        /^[-=]/.test(underline.slice(prefix.length))
      )
        return
    }
    return {
      line: start.line,
      message:
        'Write the heading on one line with # marks at the start of a line, outside any list or quote. Then check the heading links again.',
    }
  }

  // Standard fenced_code only recognizes top-level fences. SuperFences
  // can nest a fence when the block keeps its prefix through the closer.
  const opening = first.slice(prefix.length)
  const marker = /^(?:`{3,}|~{3,})/.exec(opening)?.[0]
  if (!marker) return
  const closing = lines[end.line - 1]!.trimEnd()
  const paired = end.line > start.line && closing === prefix + marker
  const info = opening.slice(marker.length)
  const recognized = paired && knownInfo(info, fences)
  if (!prefix && recognized) return
  let nested = fences !== 'standard' && recognized
  let possible: number | undefined
  for (let i = start.line; i < end.line; i++) {
    const raw = lines[i]!
    // A blank quoted line can end at '>' even when the fence starts with '> '.
    if (raw.trim() && !raw.startsWith(prefix) && raw.trimEnd() !== prefix.trimEnd()) nested = false
    // With the default extensions an indented comment at the top level
    // is plain text. A dedented comment can still become a heading.
    const content = raw.replace(/^ {0,3}(?:> ?)+/, '')
    if (/^(?:[ \t]{4,}|\t)?(?:#|(?:=+|-+)[ \t\r]*$)/.test(content)) possible ??= i + 1
  }
  if (!nested && possible !== undefined)
    return {
      line: possible,
      message:
        'MkDocs may treat text in this code block as a heading. Use matching fences at the left margin with only a language name, or link to the page without a heading.',
    }
  // A closing marker can open another block in MkDocs. This hides
  // later headings even when the first block contains no comments.
  if (!recognized || (fences !== 'standard' && !nested))
    return {
      line: start.line,
      message:
        'A fence option or a mismatched closing fence may hide a later heading in MkDocs. Use matching fences with only a language name, or link to the page without a heading.',
    }
  return undefined
}

// A nested heading can look like indented code to CommonMark. In a project
// with SuperFences, ignore comments only after seeing a matching closer.
// The standard fenced_code extension does not support nested fences.
export function panelHeading(lines: string[], starts: Set<number>, fences: FenceMode) {
  for (const start of starts) {
    let tracking = fences !== 'standard'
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
      } else if (possibleHeading(line, lines[i - 1]!)) {
        if (!fence) return i
        comment ??= i
      } else if (tracking && !fence && /^[ \t]+(?:`{3,}|~{3,})/.test(line)) {
        fence = panelFence(line, fences)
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
