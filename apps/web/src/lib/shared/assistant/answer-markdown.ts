import type { PhrasingContent, Root, RootContent } from 'mdast'
import { unified } from 'unified'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { CITATION_MARKER_RE } from './citation-markers'

const parser = unified().use(remarkParse).use(remarkGfm)
type Node = Root | RootContent
// Reserve numeric Markdown labels in every script. Only ASCII numbers can
// identify a supplied source. Other digits remain plain text.
const numericLabel = /^\p{Nd}+$/u

// Read only the visible words in a link label. Formatting can surround a
// source number, but an image or embedded HTML is not a number.
function labelText(nodes: PhrasingContent[]): string | undefined {
  let text = ''
  for (const node of nodes) {
    if (node.type === 'text' || node.type === 'inlineCode') text += node.value
    else if (node.type === 'break') text += ' '
    else if (node.type === 'emphasis' || node.type === 'strong' || node.type === 'delete') {
      const inner = labelText(node.children)
      if (inner == null) return
      text += inner
    } else return
  }
  return text
}

/** A list of source numbers by itself is not an answer. */
export function hasAnswerText(text: string): boolean {
  return !/^(?:\[\s*\d+\s*\]\s*)*$/.test(text.trim())
}

// Assistant source numbers belong to the supplied citations. A Markdown
// definition would turn [1] into a regular link before the citation renderer
// sees it. Use Markdown positions so examples inside code stay intact.
export function normalizeSourceLinks(text: string): string {
  // Markdown folds spaces, tabs and line breaks inside a definition label.
  // Let the parser decide whether the normalized label is a source number.
  // Most answers only have prose markers or ordinary inline links. Avoid
  // parsing those twice. A visible "[" can also be escaped or an HTML entity.
  const definitions = text.includes(']:')
  const nested = /\[[\s*_~`]*(?:\\?\[|&)/
  if (!definitions && !(text.includes('](') && nested.test(text))) return text
  const result = rewriteSourceLinks(text)
  // A definition can make the inner [1] in [[1]](/other) a reference.
  // Only after removing the definition can Markdown see the surrounding link.
  return definitions && result !== text && nested.test(result) ? rewriteSourceLinks(result) : result
}

function rewriteSourceLinks(text: string): string {
  const edits: Array<{
    start: number
    end: number
    definition?: string
    label?: string
    wrapper?: number
  }> = []
  const labels = new Map<string, string>()
  // A full reference like [the guide][1] or ![diagram][1] may share an
  // identifier with a citation, including one renumbered after retrieval.
  // Give the ordinary reference a non-numeric label to keep both working.
  const inUse = new Set(Array.from(text.matchAll(/\[\s*ref-(\d+)/gi), (match) => match[1]))
  let next = 1
  function visit(node: Node, wrapper?: number) {
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start == null || end == null) return
    if (node.type === 'link' || node.type === 'linkReference') {
      const label = labelText(node.children)?.trim()
      // A link whose entire visible label is "[1]" looks like a source.
      // Keep ordinary labels, including "Chapter [1]" and the digit in [1](url).
      if (label && /^\[\s*\p{Nd}+\s*\]$/u.test(label)) {
        edits.push({ start, end, label })
        return
      }
      if (
        node.type === 'linkReference' &&
        numericLabel.test(node.identifier) &&
        label &&
        numericLabel.test(label)
      ) {
        // Markdown binds [1][], [*1*][1] and even [1][2] to a definition.
        // Keep distinct adjacent sources in their original order.
        if (node.referenceType !== 'shortcut') {
          const second = label === node.identifier ? '' : '[' + node.identifier + ']'
          edits.push({ start, end, label: '[' + label + ']' + second })
        }
        return
      }
    }
    if (node.type === 'definition' && numericLabel.test(node.identifier)) {
      edits.push({ start, end, definition: node.identifier, wrapper })
    } else if (node.type === 'linkReference' || node.type === 'imageReference') {
      if (!numericLabel.test(node.identifier)) return
      let label = labels.get(node.identifier)
      if (!label) {
        while (inUse.has(String(next))) next++
        label = '[ref-' + next++ + ']'
        labels.set(node.identifier, label)
      }
      const at = node.referenceType === 'shortcut' ? end : text.lastIndexOf('[', end - 1)
      edits.push({ start: at, end, label })
    } else if (node.type === 'text') {
      // Without a blank line first, Markdown treats "[1]: /article" as
      // more prose. Only remove a whole line with a local link target.
      const local = /^[ \t]{0,3}\[[ \t]*\d+[ \t]*\]:[ \t]+(?:\.{0,2}\/|#)\S*[ \t]*$/gm
      for (const match of text.slice(start, end).matchAll(local)) {
        const at = start + match.index
        const to = at + match[0].length
        if (at && text[at - 1] !== '\n') continue
        if (to < text.length && !/[\r\n]/.test(text[to]!)) continue
        edits.push({ start: at, end: to })
      }
    } else if (node.type === 'link') {
      // Some models append "[1]: [Article title](url)". With a space in the
      // title this is ordinary text followed by a link, not a definition.
      if (!/^[ \t]*(?:\r?\n|$)/.test(text.slice(end))) return
      const line = text.lastIndexOf('\n', start - 1) + 1
      if (/^[ \t]*\[[ \t]*\d+[ \t]*\]:[ \t]*$/.test(text.slice(line, start)))
        edits.push({ start: line, end })
    } else if ('children' in node) {
      // Drop the bullet or quote prefix only if the entire item disappears.
      const single =
        (node.type === 'listItem' || node.type === 'blockquote') && node.children.length === 1
      for (const child of node.children) visit(child, single ? start : undefined)
    }
  }
  visit(parser.parse(text))
  let out = ''
  let cursor = 0
  for (const { start, end, definition, label, wrapper } of edits) {
    const replacement = definition && labels.get(definition)
    out += text.slice(cursor, replacement ? start : (wrapper ?? start))
    if (label) out += label
    if (replacement) out += replacement + text.slice(text.indexOf(']:', start) + 1, end)
    cursor = end
  }
  return cursor ? (out + text.slice(cursor)).trimEnd() : text
}

/** Only rewrite prose markers. Keep code, link text and destinations as written. */
export function mapSourceMarkers(text: string, replace: (index: number) => string): string {
  if (!/\[\s*\d+\s*\]/.test(text)) return text
  let out = ''
  let cursor = 0
  function visit(node: Node) {
    if (node.type === 'text') {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (start == null || end == null) return
      for (const match of text.slice(start, end).matchAll(CITATION_MARKER_RE)) {
        const at = start + match.index
        const after = at + match[0].length
        const marker = replace(Number(match[1]))
        // Dropping an unsupported source should leave "Save.", not "Save .".
        let before = at
        if (!marker && /[.,!?;:\s]/.test(text[after] ?? '')) {
          while (before > cursor && text[before - 1] === ' ') before--
        }
        out += text.slice(cursor, before) + marker
        cursor = after
      }
    } else if (node.type !== 'link' && node.type !== 'linkReference' && 'children' in node) {
      for (const child of node.children) visit(child)
    }
  }
  visit(parser.parse(text))
  return out + text.slice(cursor)
}
