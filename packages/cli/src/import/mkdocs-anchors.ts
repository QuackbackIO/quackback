import type { Nodes } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { object } from '../result'

type FenceMode = 'standard' | 'super' | 'plain'

export interface MkdocsOptions {
  customToc: boolean
  attributes: boolean
  footnotes: boolean
  snippets: boolean
  emoji: false | 'image' | 'unknown'
  smartDashes: boolean
  inlineHilite: boolean
  critic: boolean
  reviewExtensions?: string
  missingProject?: boolean
  keys: boolean
  symbols?: Record<string, unknown>
  math?: Record<string, unknown>
  fences: FenceMode
}

const extra = ['extra', 'markdown.extensions.extra', 'pymdownx.extra']
const attributeExtensions = new Set(['attr_list', 'markdown.extensions.attr_list', ...extra])
const footnoteExtensions = new Set(['footnotes', 'markdown.extensions.footnotes', ...extra])

// These extensions preserve ordinary heading text in our MkDocs builds.
// Other extensions need a manual check when a link depends on heading order.
const standardHeadings = new Set([
  'toc',
  'attr_list',
  'fenced_code',
  'tables',
  'admonition',
  'codehilite',
  'def_list',
  'footnotes',
  'extra',
  'abbr',
  'meta',
  'md_in_html',
  'sane_lists',
  'pymdownx.details',
  'pymdownx.tabbed',
  'pymdownx.extra',
  'pymdownx.highlight',
  'pymdownx.superfences',
])

export function mkdocsOptions(extensions: unknown, emojiText = false): MkdocsOptions {
  const result: MkdocsOptions = {
    customToc: false,
    attributes: false,
    footnotes: false,
    snippets: false,
    emoji: false,
    smartDashes: false,
    inlineHilite: false,
    critic: false,
    keys: false,
    fences: 'standard',
  }
  let highlight = true
  const review = new Set<string>()
  for (const entry of Array.isArray(extensions) ? extensions : [extensions]) {
    const names = object(entry) ? Object.keys(entry) : [entry]
    if (names.includes('pymdownx.superfences') || names.includes('pymdownx.extra'))
      result.fences = 'super'
    if (names.some((name) => typeof name === 'string' && attributeExtensions.has(name)))
      result.attributes = true
    if (names.some((name) => typeof name === 'string' && footnoteExtensions.has(name)))
      result.footnotes = true
    if (names.includes('pymdownx.snippets')) result.snippets = true
    if (names.includes('pymdownx.emoji')) result.emoji = emojiText ? 'unknown' : 'image'
    if (names.includes('pymdownx.keys')) result.keys = true
    if (names.includes('pymdownx.inlinehilite')) result.inlineHilite = true
    if (names.includes('pymdownx.critic')) result.critic = true
    for (const name of names) {
      if (
        typeof name !== 'string' ||
        standardHeadings.has(name.replace(/^markdown\.extensions\./, ''))
      )
        continue
      if (review.size < 3) review.add(/^[\w.-]{1,60}$/.test(name) ? name : 'a custom extension')
      else if (!review.has(name)) review.add('other extensions')
    }
    if (names.includes('smarty') || names.includes('markdown.extensions.smarty')) {
      const value = object(entry) && (entry.smarty ?? entry['markdown.extensions.smarty'])
      result.smartDashes = !object(value) || value.smart_dashes !== false
    }
    if (names.includes('pymdownx.smartsymbols')) {
      const value = object(entry) && entry['pymdownx.smartsymbols']
      result.symbols = object(value) ? value : {}
    }
    if (names.includes('pymdownx.arithmatex')) {
      const value = object(entry) && entry['pymdownx.arithmatex']
      result.math = object(value) ? value : {}
    }
    if (!object(entry)) continue
    const config = entry['pymdownx.highlight']
    if (object(config) && config.use_pygments === false) highlight = false
    const toc = entry.toc ?? entry['markdown.extensions.toc']
    if (object(toc) && ('slugify' in toc || ('separator' in toc && toc.separator !== '-')))
      result.customToc = true
  }
  if (review.size) result.reviewExtensions = [...review].join(', ')
  if (result.fences === 'super' && !highlight) result.fences = 'plain'
  return result
}

export type Heading = {
  name: string
  alias: string
  explicit?: string
  orderDependent: boolean
  emoji?: { slugs: Set<string>; issue: { line: number; message: string } }
}

const listMarker = /^(?:[-+*:]|\d+[.)])[ \t]+/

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

// A line the Markdown parser did not recognize can still add a heading in
// MkDocs. Do not count comments inside a code fence we have checked.
export function unverifiedHeading(lines: string[], checked: Set<number>) {
  return lines.findIndex((line, i) => !checked.has(i) && possibleHeading(line, lines[i - 1] ?? ''))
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
  checked: Set<number>
) {
  if (!node.position) return
  const { start, end } = node.position
  const first = lines[start.line - 1]!
  const prefix = first.slice(0, start.column - 1)
  if (node.type === 'heading') {
    checked.add(start.line - 1)
    checked.add(end.line - 1)
    // The draft converter keeps the closing marks after a tab. Its
    // section alias can then resolve to a different heading.
    if (start.line === end.line && /\t#+[ \t\r]*$/.test(first))
      return {
        line: start.line,
        message:
          'Replace the tab before the closing # marks with a space. Then check the heading links again.',
      }
    const separate = !lines[start.line - 2]?.trim()
    const atx = start.line === end.line && /^#{1,6}[ \t]+/.test(first)
    const underline =
      end.line === start.line + 1 && /^(?:=+|-+)[ \t\r]*$/.test(lines[end.line - 1]!)
    if (/\\[ \t\r]*$/.test(first))
      return {
        line: start.line,
        message:
          'Remove the backslash at the end of the heading. Then check the heading links again.',
      }
    if (!prefix && separate && (atx || underline)) return
    return {
      line: start.line,
      message:
        'Put the heading at the start of a line, outside lists and quotes. Leave a blank line above it. You can also link to the page without a heading.',
    }
  }

  // Standard fenced_code only recognizes top-level fences. SuperFences
  // can nest a fence when the block keeps its prefix through the closer.
  const opening = first.slice(prefix.length)
  const marker = /^(?:`{3,}|~{3,})/.exec(opening)?.[0]
  if (!marker) return
  for (let i = start.line - 1; i < end.line; i++) checked.add(i)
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
export function panelHeading(
  lines: string[],
  starts: Set<number>,
  fences: FenceMode,
  checked: Set<number>
) {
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
        checked.add(i)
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

// A definition can be inside a list, a quote or a nested callout.
export function footnoteLabels(lines: string[]) {
  const labels = new Set<string>()
  for (const line of lines) {
    if (!line.includes('[^')) continue
    const label = /^(\[\^[^\]]*\]):/.exec(insideContainers(line))?.[1]
    if (label) labels.add(label)
  }
  return labels
}

// The table of contents skips footnote markers, but a draft can keep the
// label in the heading. Ignore code samples, escapes and undefined labels.
export function headingFootnote(node: Nodes, source: string, notes: Set<string>): boolean {
  if ((node.type === 'text' || node.type === 'linkReference') && node.position) {
    const raw = source.slice(node.position.start.offset, node.position.end.offset)
    for (const match of raw.matchAll(/\\.|\[\^[^\[\]\r\n]*\]/g))
      if (notes.has(match[0])) return true
  }
  return 'children' in node && node.children.some((child) => headingFootnote(child, source, notes))
}

function headingSlug(name: string) {
  return name
    .normalize('NFKD')
    .replace(/[^\x00-\x7f]/g, '')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[-\s]+/g, '-')
}

// Keep the source delimiters, even if Markdown splits a formula across
// emphasis nodes. Ignore link destinations. A placeholder separates text
// on either side of a code span without treating its content as markup.
function headingSource(node: Nodes, source: string): string {
  if (node.type === 'text' && node.position)
    return source.slice(node.position.start.offset, node.position.end.offset)
  return 'children' in node
    ? node.children.map((child) => headingSource(child, source)).join('')
    : 'x'
}

function hasFormula(text: string, settings: Record<string, unknown>) {
  const syntax = settings.inline_syntax
  const dollars = !Array.isArray(syntax) || syntax.includes('dollar')
  const brackets = !Array.isArray(syntax) || syntax.includes('round')
  const smart = settings.smart_dollar !== false
  let open = -1
  let round = false
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') {
      const next = text[++i]
      if (brackets && next === '(') round = true
      if (round && next === ')') return true
    } else if (dollars && text[i] === '$') {
      if (open !== -1 && i > open + 1 && (!smart || !/\s/.test(text[i - 1]!))) return true
      open = smart && /\s/.test(text[i + 1] ?? '') ? -1 : i
    }
  }
  return false
}

function symbolsChange(text: string, settings: Record<string, unknown>, emoji: boolean) {
  const replaced = text.replace(/\([cr]\)|\+\/-|<-->|(?<!-)-->|<--(?!-)/g, (symbol) => {
    const key =
      symbol === '(c)'
        ? 'copyright'
        : symbol === '(r)'
          ? 'registered'
          : symbol === '+/-'
            ? 'plusminus'
            : 'arrows'
    return settings[key] === false ? symbol : ''
  })
  return text !== replaced && (emoji || headingSlug(text) !== headingSlug(replaced))
}

// A simple example inside code cannot change the outline. A code span
// inside a heading still contributes to its ID. Keep checking multi-line
// edits and changes that can expose a Markdown delimiter.
function codeExamples(root: Nodes, source: string) {
  const examples = new Set<number>()
  const stack = [root]
  while (stack.length) {
    const node = stack.pop()!
    if (node.type === 'heading') continue
    if ('children' in node) {
      for (const child of node.children) stack.push(child)
    }
    if (node.type !== 'code' && node.type !== 'inlineCode') continue
    const start = node.position?.start.offset
    if (start === undefined) continue
    const raw = source.slice(start, node.position?.end.offset)
    if (node.type === 'inlineCode' && (/[\n\r]/.test(raw) || raw.startsWith('``'))) continue
    // With standard MkDocs fences, quotes and lists can still contain headings.
    if (
      node.type === 'code' &&
      (node.position?.start.column !== 1 || !/^(?:`{3,}|~{3,})/.test(raw))
    )
      continue
    const edit = /\{(?:(--|\+\+|==)[\w .:+\/-]*\1|>>[\w .:+\/-]*<<)\}/g
    for (const line of raw.matchAll(/[^\r\n]+/g)) {
      // Removing text can expose a closing fence on either side of a mark.
      if (node.type === 'code' && (!line.index || /[`~]/.test(line[0].replace(edit, '')))) continue
      for (const part of line[0].matchAll(edit)) examples.add(start + line.index + part.index)
    }
  }
  return examples
}

// CriticMarkup runs before Markdown. One edit can change several headings.
export function trackedEditLine(root: Nodes, source: string) {
  const examples = codeExamples(root, source)
  let first = source.length
  for (const mark of ['--', '++', '~~', '>>', '==']) {
    const end = source.lastIndexOf((mark === '>>' ? '<<' : mark) + '}')
    // A substitution needs ~> before its closing ~~}. Even an apparent
    // code sample like {~~x~~} can start a substitution that spans headings.
    const limit = mark === '~~' ? source.lastIndexOf('~>', end) : end
    let start = source.indexOf('{' + mark)
    while (start !== -1 && start < first && start + 3 <= limit) {
      if (!examples.has(start)) {
        first = start
        break
      }
      start = source.indexOf('{' + mark, start + 3)
    }
  }
  return first === source.length ? undefined : source.slice(0, first).split(/\r\n|\r|\n/).length
}

// InlineHilite removes a language marker immediately after the opening
// backticks. Check the source before CommonMark trims padded code spans.
function hasLanguageMarker(node: Nodes, source: string): boolean {
  if (node.type === 'inlineCode' && node.position)
    return /^`+(?:#!|:{3,})[\p{L}\p{N}_#.+-]*\s/u.test(
      source.slice(node.position.start.offset, node.position.end.offset)
    )
  return 'children' in node && node.children.some((child) => hasLanguageMarker(child, source))
}

// A replacement can reserve a different ID and move a later link to the
// wrong heading. Links to the whole page still work.
export function headingReplacement(
  node: Extract<Nodes, { type: 'heading' }>,
  source: string,
  options: MkdocsOptions | undefined,
  attributeLength = 0
): string | undefined {
  const text = headingSource(node, source)
  const raw = attributeLength ? text.trimEnd().slice(0, -attributeLength) : text
  // The editor keeps some named references as text. The CLI can decode
  // one and use a different alias, even without a Markdown extension.
  // Both parsers decode numeric references such as &#8212; and &#x2014;.
  if (/&(?!(?:amp|lt|gt|quot);)[a-zA-Z][a-zA-Z0-9]+;/.test(raw))
    return 'an HTML character reference'
  if (!options) return
  if (options.inlineHilite && hasLanguageMarker(node, source))
    return 'a language marker in inline code'
  // Removing an emoji can expose a leading or trailing dash. A shortcut
  // that leaves the ID unchanged on its own can then change the ID.
  // Python's \w includes letters such as ñ in the Twemoji name :piñata:.
  const emoji =
    options.emoji && /:(?!\d{1,2}:)[+\p{L}\p{N}_-]+:/u.test(raw.replace(/\\\\|\\:/g, ' '))
  if (options.smartDashes && raw.includes('--')) {
    const replaced = raw.replace(/(?<!-)---?(?!-)/g, '')
    if (replaced !== raw && (emoji || headingSlug(raw) !== headingSlug(replaced))) return 'a dash'
  }
  // One or more keys, each followed by a plus, then the final plus.
  if (
    options.keys &&
    /\+\+(?:(?:[\p{L}\p{N}_-]+|"(?:\\.|[^"\\])+"|'(?:\\.|[^'\\])+')\+)+\+/u.test(raw)
  )
    return 'a keyboard shortcut'
  if (options.symbols && symbolsChange(raw, options.symbols, emoji)) return 'a symbol shortcut'
  const math = options.math
  if (math && hasFormula(raw, math)) {
    // By default, preview text and script text both contribute to the ID.
    // Generic output and scripts without a preview use the text once.
    const single = math.generic === true ? !math.tex_inline_wrap : math.preview === false
    if (!single) return 'a formula'
    // A formula can include Markdown markers. Underscores survive in
    // the source ID but disappear when parsed as emphasis in a draft.
    if (node.position && node.children.some((n) => n.type !== 'text')) {
      const original = source.slice(node.position.start.offset, node.position.end.offset)
      if (headingSlug(original) !== headingSlug(raw)) return 'a formula'
    }
  }
  if (emoji) return 'an emoji code'
  return undefined
}

// attr_list removes attributes attached to inline elements before MkDocs
// creates a heading ID. Check the raw opening brace so escaped text and
// paths such as /users/{id} stay literal.
function inlineAttributes(node: Nodes, source: string): boolean {
  if (!('children' in node)) return false
  return node.children.some((child, i) => {
    if (child.type !== 'text') return inlineAttributes(child, source)
    const start = child.position?.start.offset
    return i > 0 && start !== undefined && source[start] === '{'
  })
}

// Read a literal trailing attribute list from the last text node. Leave
// code spans alone. A complex list could reserve another heading's ID.
// Return null when we cannot determine the IDs on this page reliably.
export function headingAttributes(
  name: string,
  tail: string,
  heading: Extract<Nodes, { type: 'heading' }>,
  source: string
) {
  if (name.includes('}') && inlineAttributes(heading, source)) return null
  const end = tail.trimEnd()
  const from = heading.children.at(-1)?.position?.end.offset
  // Python-Markdown strips hashes touching the final brace of an ATX
  // heading. CommonMark treats them as text. Trailing spaces change this.
  const at = heading.position
  const attached =
    at && at.start.line === at.end.line && from === at.end.offset
      ? (/}(#+)$/.exec(end)?.[1]?.length ?? 0)
      : 0
  if (!attached && !end.endsWith('}')) return
  if (end.includes('\t{')) return null
  const start = end.lastIndexOf(' {')
  if (start === -1) return
  const block = end.slice(start)
  if (end.indexOf(' {') !== start || !name.trimEnd().endsWith(block)) return null
  const tokens = block
    .slice(2, -1 - attached)
    .replace(/^:/, '')
    .trim()
    .split(/\s+/)
  let id: string | undefined
  for (const token of tokens) {
    if (!/^[#.][\p{L}\p{M}\p{N}_.:-]+$/u.test(token)) return null
    if (token.startsWith('#')) {
      if (id) return null
      id = token.slice(1)
    }
  }
  // With spaces after closing hashes, Python-Markdown keeps the hashes.
  // The braces are then part of the title. CommonMark drops the hashes.
  if (
    from !== undefined &&
    heading.position &&
    /#[ \t]+$/.test(source.slice(from, heading.position.end.offset))
  )
    return { title: name, id: undefined }
  return { title: name.trimEnd().slice(0, -block.length).trim(), id, attributeLength: block.length }
}

// An emoji code may be literal (for example, the colons in a C++ name).
// Match a link only if all possible readings identify the same heading.
// Keep the existing page check for complex markup or too many combinations.
export function emojiSlugs(node: Extract<Nodes, { type: 'heading' }>, title: string) {
  if (
    node.children.length !== 1 ||
    node.children[0]?.type !== 'text' ||
    title.length > 2048 ||
    /[{}]/.test(title)
  )
    return
  const forms = [{ prefix: '', end: 0 }]
  // Adjacent names can share a colon. Do not remove overlapping matches.
  for (const match of title.matchAll(/(?=(:[+\p{L}\p{N}_-]+:))/gu)) {
    const at = match.index
    for (let i = forms.length - 1; i >= 0; i--) {
      const { prefix, end } = forms[i]!
      if (end > at) continue
      if (forms.length >= 16) return
      forms.push({ prefix: prefix + title.slice(end, at), end: at + match[1]!.length })
    }
  }
  return new Set(forms.map(({ prefix, end }) => headingSlug(prefix + title.slice(end)) || '_1'))
}

// A change to "setup" can affect "setup_1" and later numbered IDs, but
// cannot change the ID of an unrelated heading such as "download".
function idFamily(id: string) {
  return id.replace(/_\d+$/, '')
}

function emojiTargets(headings: Heading[], targets: Map<string, string>, needsOrder: Set<string>) {
  const conflicts = new Map<string, { line: number; message: string }>()
  const alternatives = new Map<string, string>()
  const reserved = new Set<string>()
  if (headings.some((h) => h.emoji)) {
    const owners = new Map<string, Heading | null>()
    for (const h of headings) {
      // Explicit IDs have priority. Generated IDs in the same family
      // can still move, for example from setup_1 to setup_2.
      if (h.explicit && targets.get(h.explicit)) reserved.add(h.explicit)
      for (const slug of h.emoji?.slugs ?? [h.explicit ?? headingSlug(h.name)]) {
        const family = idFamily(slug)
        if (!owners.has(family)) owners.set(family, h)
        else if (owners.get(family) !== h) owners.set(family, null)
      }
    }
    for (const h of headings) {
      if (!h.emoji) continue
      for (const slug of h.emoji.slugs) {
        const family = idFamily(slug)
        if (!owners.get(family)) {
          if (!conflicts.has(family)) conflicts.set(family, h.emoji.issue)
        } else if (h.alias && !targets.has(slug)) {
          alternatives.set(slug, h.alias)
          if (h.orderDependent) needsOrder.add(slug)
        }
      }
    }
  }
  return {
    emojiConflict: (id: string) => (reserved.has(id) ? undefined : conflicts.get(idFamily(id))),
    alternatives,
  }
}

// Python-Markdown's default toc extension folds accents and joins runs of
// separators. Its second "FAQ" is faq_1. The import service expects faq-1.
// Resolve in source order so one heading's source ID cannot be mistaken for
// another heading's import alias.
export function mkdocsTargets(headings: Heading[]) {
  const targets = new Map<string, string>()
  const next = new Map<string, string>()
  // A unique, ordinary heading is independent of other headings. A link
  // to a nested heading or a duplicate needs a reliable heading order.
  const needsOrder = new Set<string>()
  for (const { explicit, alias, orderDependent } of headings) {
    if (!explicit) continue
    targets.set(explicit, targets.has(explicit) ? '' : alias)
    if (orderDependent) needsOrder.add(explicit)
  }
  for (const { name, alias, explicit, orderDependent } of headings) {
    if (explicit) continue
    const slug = headingSlug(name)
    if (slug.length > 2048) continue
    // A repeated "a_3" needs the first unused ID at or above "a_4".
    // Remember the end of each occupied run. A single counter per base
    // would skip holes when suffixes appear out of order.
    let id = slug
    const occupied: string[] = []
    while (!id || targets.has(id)) {
      occupied.push(id)
      const skip = next.get(id)
      if (skip) {
        id = skip
        continue
      }
      const suffix = /^(.*)_(\d+)$/.exec(id)
      const n = Number(suffix?.[2] ?? 0) + 1
      if (!Number.isSafeInteger(n)) {
        id = ''
        break
      }
      id = (suffix?.[1] ?? id) + '_' + n
    }
    if (!id) continue
    for (const taken of occupied) next.set(taken, id)
    if (id !== slug) needsOrder.add(slug)
    if (id !== slug || orderDependent) needsOrder.add(id)
    targets.set(id, alias)
  }
  return { targets, needsOrder, ...emojiTargets(headings, targets, needsOrder) }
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
