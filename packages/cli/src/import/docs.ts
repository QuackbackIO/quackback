import { posix as path } from 'node:path'
import { collectionPaths, docusaurusPage, docusaurusSources } from './docusaurus'
import { fromMarkdown } from 'mdast-util-from-markdown'
import type { Nodes, Root } from 'mdast'
import { parse as parseHtml, type DefaultTreeAdapterTypes } from 'parse5'
import { parseDocument } from 'yaml'
import { digest } from '../files'
import { object, type Options, type RecordData } from '../result'
import { safeImportLabel, type Scan } from './report'
import { textFile } from './tables'
import { navigation } from './navigation'
import { removeComments, structure } from './markdown-comments'
import { readmeFile } from './readme'
import { docProject, gitbookSite } from './doc-project'
import {
  footnoteLabels,
  emojiSlugs,
  headingAttributes,
  headingFootnote,
  headingLayout,
  headingReplacement,
  mkdocsOptions,
  mkdocsTargets,
  panelHeading,
  rewriteMkdocsLinks,
  trackedEditLine,
  unverifiedHeading,
  type Heading,
  type MkdocsOptions,
} from './mkdocs-anchors'

export const docsPattern = /\.(?:mdx?|markdown|html?)$/i
const maxPageReferences = 2000
class TooManyReferences extends Error {}

const staticHeadingId = /\s\{#[\p{L}\p{M}\p{N}\p{Extended_Pictographic}_.:-]+\}\s*$/u
const configPattern =
  /(^|\/)(?:docs\.json|mint\.json|docusaurus\.config\.[cm]?[jt]s|mkdocs\.ya?ml|\.gitbook\.ya?ml|gitbook-docs\.ya?ml|SUMMARY\.md|docs\.yml|_order\.ya?ml)$/i
const projectConfig = /(^|\/)(?:(?:docs|mint)\.json|docusaurus\.config\.[cm]?[jt]s|docs\.yml)$/i
const configuration = (name: string) =>
  configPattern.test(name) && !/(^|\/)\.github\/workflows\//i.test(name)
const mediaPattern = /\.(?:png|jpe?g|gif|bmp|webp|svg|avif|ico|mp4|wav|webm|mov|mp3|pdf)$/i
const notionFolder = /^Export-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\//i
const notionId = / ([\da-f]{32})$/i

export function detectDocs(names: string[]) {
  if (
    names.some(
      (name) =>
        notionFolder.test(name) &&
        docsPattern.test(name) &&
        notionId.test(name.replace(docsPattern, ''))
    )
  )
    return 'notion'
  const config = names.filter(configuration).map((x) => path.basename(x).toLowerCase())
  if (config.some((n) => gitbookSite.test(n))) return 'gitbook'
  if (
    config.some((x) => x.startsWith('docusaurus.')) ||
    names.some((n) => n.includes('versioned_docs/'))
  )
    return 'docusaurus'
  if (config.some((x) => ['docs.json', 'mint.json'].includes(x))) return 'mintlify'
  if (config.some((x) => x.startsWith('mkdocs.'))) return 'mkdocs'
  if (config.includes('summary.md') || config.some((x) => x.startsWith('.gitbook.')))
    return 'gitbook'
  if (config.some((name) => readmeFile.test(name))) return 'readme'
  if (config.includes('docs.yml')) return 'fern'
  return names.some((x) => /\.(mdx?|markdown)$/i.test(x)) ? 'markdown' : 'html'
}

function yaml(text: string): RecordData {
  if (text.length > 65536) throw Error()
  const doc = parseDocument(text, { schema: 'core', strict: true, uniqueKeys: true })
  if (doc.errors.length || doc.warnings.length) throw Error()
  const v: unknown = doc.toJS({ maxAliasCount: 0 })
  if (v != null && !object(v)) throw Error()
  return v ?? {}
}

interface Reference {
  url: string
  image: boolean
  line: number
}
interface Page {
  name: string
  text: string
  title: string
  slug: string
  id: string
  keepNumbers?: boolean
  docusaurus?: { linkBase: string; docsRoot: string }
  locale?: string
  article?: Scan['articles'][number]
  unsupported: Set<string>
  skipped?: boolean
  refs: Reference[]
  anchors: Set<string>
  mkdocs?: ReturnType<typeof mkdocsTargets>
  complexHeading?: { line: number; message: string }
  mkdocsOptions?: MkdocsOptions
  unsupportedHeading?: { line: number; message: string }
  redirects?: Map<string, string>
}

function slugify(text: string) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-')
}

function visibleText(node: Nodes): string {
  if ('value' in node) return node.value
  if ('children' in node) return node.children.map(visibleText).join('')
  return ''
}

function articleMarkdown(scan: Scan, page: Page, offset: number, sourceLines: number[]) {
  let root = fromMarkdown(page.text)
  const blocks = new Set<number>()
  if (page.text.includes('<!--')) {
    const result = removeComments(page.text, root, blocks)
    if (result.line !== undefined || !result.text.trim()) {
      const file = page.name
      const line = (result.line ?? root.children[0]!.position!.start.line) + offset
      page.unsupported.add('HTML comment')
      scan.count('htmlBlocks')
      scan.issue(
        'warning',
        'html_comment',
        `Remove the HTML comment on line ${line}.`,
        { file, line },
        file
      )
      return
    }
    root = result.root
    page.text = result.text
  }
  const gaps = new Map<number, string>()
  if (page.text.includes('[^')) root = escapeFootnotes(scan, page, root, gaps)
  if (!blocks.size && !gaps.size) return root

  // Change spacing only in the draft. Diagnostics refer to the source lines.
  const lines = page.text.split(/(?<=\n)|(?<=\r)(?!\n)/)
  const content: string[] = []
  for (let i = 0; i < lines.length; i++) {
    if (blocks.has(i + 1)) {
      while (content.length && /^[ \t\r\n]*$/.test(content.at(-1)!)) {
        content.pop()
        sourceLines.pop()
      }
      while (i + 1 < lines.length && /^[ \t\r\n]*$/.test(lines[i + 1]!)) i++
      if (!content.length) continue
    }
    if (gaps.has(i + 1)) {
      content.push(lines[i - 1]!.match(/(\r\n?|\n)$/)![0])
      sourceLines.push(i + 1)
    }
    content.push(lines[i]!)
    sourceLines.push(i + 1)
  }
  page.text = content.join('')
  return fromMarkdown(page.text)
}

function escapeFootnotes(scan: Scan, page: Page, root: Root, following: Map<number, string>) {
  // Escape one-word footnote definitions so the server keeps them as text.
  const stack: Nodes[] = [root]
  const parts: string[] = []
  let cursor = 0
  while (stack.length) {
    const node = stack.pop()!
    const start = node.position?.start.offset
    if (start === undefined) continue
    const note = node.type === 'definition' && node.identifier.startsWith('^')
    if (note) {
      parts.push(page.text.slice(cursor, start), '\\')
      cursor = start
      const next = stack.at(-1)
      const line = node.position!.end.line + 1
      // An indented line belongs to the note. A gap would turn it into code.
      if (
        next?.position?.start.line === line &&
        !/^[^\r\n]*(?:\r\n?|\n)(?: {4}| {0,3}\t)/.test(
          page.text.slice(node.position!.end.offset)
        ) &&
        root.children.some((block) => block === next)
      )
        following.set(line, structure(next))
    }
    if (note || (node.type === 'text' && /\[\^[^\]\r\n]+\]/.test(node.value)))
      scan.coverage.footnotes = 'Footnotes appear as plain text without links or numbering.'
    if ('children' in node)
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!)
  }
  if (!parts.length) return root
  page.text = parts.join('') + page.text.slice(cursor)
  const parsed = fromMarkdown(page.text)
  // An escaped definition can absorb the next block as a setext underline.
  stack.push(parsed)
  while (stack.length && following.size) {
    const node = stack.pop()!
    const line = node.position!.start.line
    if (following.has(line) && following.get(line) === structure(node)) following.delete(line)
    if ('children' in node) for (const child of node.children) stack.push(child)
  }
  return parsed
}

function markdown(scan: Scan, page: Page, framework: string, skipUnsupported: boolean) {
  const file = page.name
  let offset = 0
  if (/^---[ \t]*\r?\n/.test(page.text)) {
    const match = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(page.text)
    if (!match) throw Error()
    const meta = yaml(match[1]!)
    if (framework === 'docusaurus') page.keepNumbers = meta.parse_number_prefixes === false
    offset = match[0].split('\n').length - 1
    page.text = page.text.slice(match[0].length)
    for (const field of ['title', 'id', 'slug', 'locale'] as const) {
      const value = meta[field]
      if (typeof value === 'string' && value.trim()) page[field] = value.trim()
    }
    if (meta.draft === true) scan.sourceDrafts.push(safeImportLabel(file))
    if (
      meta.draft ||
      meta.hidden ||
      meta.unlisted ||
      meta.private ||
      (meta.privacy !== undefined && (!object(meta.privacy) || meta.privacy.view !== 'public')) ||
      meta.published === false ||
      meta.access ||
      meta.visibility ||
      meta.groups
    ) {
      scan.count('restrictedPages')
      scan.issue(
        'warning',
        'restricted_page',
        'Preserve source visibility and keep this page in draft.',
        { file },
        file
      )
    }
  }
  const notes = page.mkdocsOptions?.footnotes
    ? footnoteLabels(page.text.split(/\r\n|\r|\n/))
    : undefined
  const sourceLines: number[] = []
  const root = articleMarkdown(scan, page, offset, sourceLines)
  if (!root) return
  const sourceLine = (line: number) => (sourceLines[line - 1] ?? line) + offset
  const lines = page.text.split(/\r\n|\r|\n/)
  const fences = page.mkdocsOptions?.fences ?? 'standard'
  const checked = new Set<number>()
  if (page.mkdocsOptions?.critic) {
    const edit = trackedEditLine(root, page.text)
    if (edit !== undefined)
      page.unsupportedHeading ??= {
        line: sourceLine(edit),
        message:
          'A tracked edit can add or remove headings. Accept or reject the tracked changes. For a code example, link to the page without a section ID.',
      }
  }
  const stack: Nodes[] = [root]
  const definitions = new Map<string, string>()
  // A link can appear before its definition, even when the definition is
  // inside a list or quote. CommonMark uses the first definition.
  while (stack.length) {
    const node = stack.pop()!
    if (node.type === 'definition' && !definitions.has(node.identifier))
      definitions.set(node.identifier, node.url)
    if (
      node.type === 'root' ||
      node.type === 'blockquote' ||
      node.type === 'list' ||
      node.type === 'listItem'
    )
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!)
  }
  stack.push(root)
  const codeLines = new Set<number>()
  const headingIds = new Set<number>()
  const normalized: string[] = []
  let cursor = 0
  let firstHeading = ''
  const visited = new Set<string>()
  const htmlLines = new Set<number>()
  function reportComponent(component: string, line: number) {
    if (visited.has(component)) return
    visited.add(component)
    page.unsupported.add('Component')
    scan.count('components')
    const interactive = /^(?:Playground|Sandbox|Interactive|Live|Demo|Embed)/.test(component)
    scan.issue(
      interactive && !skipUnsupported ? 'error' : 'warning',
      'unsupported_component',
      interactive
        ? 'Replace the interactive component with a static alternative.'
        : 'Review this MDX component before converting the page.',
      { file, line },
      file
    )
  }
  const nextSuffix = new Map<string, number>()
  const headings: Heading[] = []
  while (stack.length) {
    const node = stack.pop()!
    const line = sourceLine(node.position?.start.line ?? 1)
    let complex = false
    if (
      framework === 'mkdocs' &&
      !page.unsupportedHeading &&
      (node.type === 'heading' || node.type === 'code')
    ) {
      const issue = headingLayout(node, lines, fences, checked)
      if (issue) {
        const problem = { ...issue, line: sourceLine(issue.line) }
        if (node.type === 'code') page.unsupportedHeading = problem
        else {
          complex = true
          page.complexHeading ??= problem
        }
      }
    }
    if (node.type === 'link' || node.type === 'image') {
      page.refs.push({ url: node.url, image: node.type === 'image', line })
    } else if (node.type === 'linkReference' || node.type === 'imageReference') {
      const url = definitions.get(node.identifier)
      if (url) page.refs.push({ url, image: node.type === 'imageReference', line })
    } else if (node.type === 'heading') {
      // The help center supports H1–H3. Change only a real Markdown
      // heading marker. Slicing by the parser's positions keeps code, escapes,
      // indentation, front matter line numbers and CRLF input intact.
      if (node.depth > 3) {
        const start = node.position?.start.offset
        if (
          start === undefined ||
          page.text.slice(start, start + node.depth) !== '#'.repeat(node.depth)
        )
          throw Error()
        if (!normalized.length)
          scan.issue(
            'warning',
            'heading_depth',
            'Headings deeper than level three will become level three. Review the article outline.',
            { file, line },
            file
          )
        scan.count('loweredHeadings')
        normalized.push(page.text.slice(cursor, start), '###')
        cursor = start + node.depth
      }
      const name = visibleText(node)
      const explicit = /\{#([^}]+)\}\s*$/.exec(name)
      // Keep the source heading and its link target. Omit a recognized ID
      // from the title. Preserve escaped text and inline code.
      const last = node.children.at(-1)
      const position = last?.type === 'text' ? last.position : undefined
      const tail = position ? page.text.slice(position.start.offset, position.end.offset) : ''
      const marker = framework === 'docusaurus' && explicit && staticHeadingId.test(tail)
      const attributes = page.mkdocsOptions?.attributes
        ? headingAttributes(name, tail, node, page.text)
        : undefined
      const options = page.mkdocsOptions
      let emoji: Heading['emoji']
      // An explicit MkDocs ID bypasses extension-based slug generation.
      // The draft also needs a stable alias. With {.wide #start} it uses
      // the title, so named references can still make the alias drift.
      if (options && attributes !== null && !(attributes?.id && explicit)) {
        const replacement = headingReplacement(
          node,
          page.text,
          attributes?.id ? undefined : options,
          attributes?.attributeLength
        )
        if (replacement) {
          const repair = attributes?.id
            ? 'Keep the ID alone at the end, as in {#start}. Use that ID in the link.'
            : options.attributes
              ? 'Give this heading a unique ID such as {#start} and update the links to use that ID.'
              : 'Move it below the heading or link to the page without a section ID.'
          const literal =
            {
              'an HTML character reference': 'You can also use the actual character.',
              'a language marker in inline code': 'Remove the language marker from the code span.',
            }[replacement] ?? 'For literal text, use a code span.'
          const textEmoji = replacement === 'an emoji code' && options.emoji === 'unknown'
          const reason = textEmoji
            ? 'The configured emoji generator can add text to the heading ID. The CLI cannot check section links to this page.'
            : `This heading contains ${replacement} that can change the section ID.`
          const issue = { line, message: `${reason} ${repair} ${literal}` }
          const slugs =
            replacement === 'an emoji code' && options.emoji === 'image'
              ? emojiSlugs(node, attributes?.title ?? name)
              : undefined
          if (slugs) emoji = { slugs, issue }
          else page.unsupportedHeading ??= issue
        }
      }
      if (notes?.size && headingFootnote(node, page.text, notes))
        page.unsupportedHeading ??= {
          line,
          message:
            'Move the footnote reference from the heading to the text below it. Then check the heading links again.',
        }
      if (attributes === null)
        page.unsupportedHeading ??= {
          line,
          message:
            'Remove inline attributes from this heading. Use only a simple ID or class at the end. Then check the heading links again.',
        }
      if ((marker || attributes) && position) {
        if (!headingIds.size)
          scan.issue(
            'warning',
            'heading_id',
            'Heading IDs can appear as text. Check the headings and links in the draft before publishing.',
            { file, line: sourceLine(position.end.line) },
            file
          )
        headingIds.add(sourceLine(position.end.line))
      }
      if (!firstHeading && node.depth === 1)
        firstHeading = attributes?.title ?? (marker ? name.slice(0, explicit.index).trim() : name)
      const base = explicit?.[1] ?? slugify(name)
      let value = base,
        index = nextSuffix.get(base) ?? 1
      while (page.anchors.has(value)) value = base + '-' + index++
      nextSuffix.set(base, index)
      page.anchors.add(value)
      if (framework === 'mkdocs')
        headings.push({
          name: attributes?.title ?? name,
          // Headings without an ASCII letter or digit have no help center anchor.
          alias: /[a-z0-9]/i.test(name) ? value : '',
          explicit: attributes?.id,
          emoji,
          // A unique MkDocs ID can still need a suffix in the draft.
          orderDependent: complex || value !== base,
        })
    } else if (node.type === 'code') {
      scan.count('codeBlocks')
      for (let n = line; n <= sourceLine(node.position!.end.line); n++) codeLines.add(n)
    } else if (node.type === 'html') {
      scan.count('htmlBlocks')
      // CommonMark can return separate opening and closing nodes, including
      // indentation. Keep one location per component name and raw HTML line.
      const component = /^[ \t]*<\/?([A-Z][\w.]*)\b/.exec(node.value)?.[1]
      if (component) reportComponent(component, line)
      else if (!htmlLines.has(line)) {
        page.unsupported.add('Raw HTML')
        htmlLines.add(line)
        scan.issue('warning', 'raw_html', 'Replace raw HTML with Markdown.', { file, line }, file)
      }
      for (const attr of node.value.matchAll(/\b(?:id|name)=["']([^"']+)["']/gi))
        page.anchors.add(attr[1]!)
      for (const attr of node.value.matchAll(/\b(href|src)=["']([^"']+)["']/gi))
        page.refs.push({ url: attr[2]!, image: attr[1]!.toLowerCase() === 'src', line })
    }
    if (page.refs.length > maxPageReferences) throw new TooManyReferences()
    if ('children' in node)
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!)
  }
  if (framework === 'mkdocs') page.mkdocs = mkdocsTargets(headings)
  if (normalized.length) page.text = normalized.join('') + page.text.slice(cursor)
  page.title ||= firstHeading
  const panels = new Set<number>()
  for (const [index, content] of lines.entries()) {
    const i = sourceLine(index + 1)
    // Snippets are expanded before Markdown parsing, even in code blocks.
    if (page.mkdocsOptions?.snippets && /^[ \t]*-+8<-+(?:[ \t]+["']|$)/.test(content))
      page.unsupportedHeading ??= {
        line: i,
        message:
          'A snippet can add headings to this page. Replace the snippet with its content or link to the page without a heading.',
      }
    if (codeLines.has(i)) continue
    // Keep single-line syntax checks linear, even for very long code fences.
    const value = content
      .split(/`+/)
      .filter((_, index) => index % 2 === 0)
      .join('')
    const fence = /^\s*:{3,}\w/.test(value)
    const admonition = framework === 'mkdocs' && /^\s*(?:!!!|\?\?\?\+?)\s+\w/.test(value)
    const tab = framework === 'mkdocs' && /^\s*===[!+]?\s+["']/.test(value)
    // A definition can contain indented SuperFences too.
    if (admonition || tab || (framework === 'mkdocs' && /^: +/.test(content))) panels.add(index)
    if (page.mkdocsOptions?.attributes) {
      const rest = headingIds.has(i) ? value.replace(/ \{[^{}]*\}\s*(?:#+\s*)?$/, '') : value
      for (const attr of rest.matchAll(/\{([^{}]*)\}/g))
        if (/(?:^|[\s:])(?:#[^\s]+|id\s*=)/.test(attr[1]!))
          page.unsupportedHeading ??= {
            line: i,
            message:
              'An ID outside a heading can change the heading links. Remove the ID or link to the page without a heading.',
          }
    }
    if (fence || admonition) scan.count('admonitions')
    if (tab) scan.count('contentTabs')
    if ((fence && framework === 'docusaurus') || admonition || tab) {
      const code = tab ? 'content_tab' : 'admonition'
      if (!visited.has('#' + code)) {
        visited.add('#' + code)
        scan.issue(
          'warning',
          code,
          tab
            ? 'Tab markers can appear as text. Convert tabs to headings before import.'
            : 'Callout markers can appear as text. Convert the callout to a paragraph or quote before import.',
          { file, line: i },
          file
        )
      }
    }
    if (value.includes('|') && value.includes('---') && /^[ \t:|-]+$/.test(value))
      scan.count('tables')
    // MDX expressions can also occur in nodes that are not parsed as HTML.
    const component = /<\/?([A-Z][\w.]*)\b/.exec(value)?.[1]
    if (component) reportComponent(component, i)
    const expression = headingIds.has(i) ? value.replace(staticHeadingId, '') : value
    if (
      /^\s*(?:import|export)\s+(?:['"{}*]|[\w$])|<\s*(?:script|iframe|object|embed)\b/i.test(
        value
      ) ||
      (framework === 'gitbook' && value.includes('{%')) ||
      (/\{[^{}]*\}/.test(expression) && /\.mdx$/i.test(file))
    ) {
      if (!visited.has('#dynamic')) {
        page.unsupported.add('Dynamic content')
        visited.add('#dynamic')
        scan.issue(
          'warning',
          'dynamic_content',
          'Code, templates and MDX expressions are never evaluated. Supply a static rendering.',
          { file, line: i },
          file
        )
      }
    }
  }
  if (panels.size) {
    const heading = panelHeading(lines, panels, fences, checked)
    if (heading !== undefined)
      page.unsupportedHeading ??= {
        line: sourceLine(heading + 1),
        message:
          'Move the heading out of the callout or tab. For a code comment, use a plain matching code fence with SuperFences.',
      }
  }
  if (framework === 'mkdocs' && !page.unsupportedHeading) {
    const index = unverifiedHeading(lines, checked)
    if (index !== -1)
      page.unsupportedHeading = {
        line: sourceLine(index + 1),
        message:
          'MkDocs may read this line as a heading. For a heading, use one to six # marks at the left margin followed by a space. For code, use a fenced block.',
      }
  }
}
function html(scan: Scan, page: Page) {
  page.unsupported.add('HTML page')
  type Node = DefaultTreeAdapterTypes.Node
  const doc = parseHtml(page.text, { sourceCodeLocationInfo: true })
  const nodes: { node: Node; heading: boolean }[] = [{ node: doc, heading: false }]
  let hasHeading = false
  const values: string[] = []
  while (nodes.length) {
    const { node, heading } = nodes.pop()!
    if ('value' in node) {
      if (heading) values.push(node.value)
      continue
    }
    let inTitle = heading
    if ('tagName' in node) {
      if (['style', 'script', 'template'].includes(node.tagName)) continue
      if (node.tagName === 'h1' && !hasHeading) {
        inTitle = true
        hasHeading = true
      }
      for (const { name, value } of node.attrs) {
        if (name === 'id') page.anchors.add(value)
        if ((name === 'href' && node.tagName === 'a') || (name === 'src' && node.tagName === 'img'))
          page.refs.push({
            url: value,
            image: name === 'src',
            line: node.sourceCodeLocation?.startLine ?? 1,
          })
      }
    }
    if ('childNodes' in node)
      for (let i = node.childNodes.length - 1; i >= 0; i--)
        nodes.push({ node: node.childNodes[i]!, heading: inTitle })
  }
  page.title = values.join('').trim()
  scan.issue(
    'warning',
    'html_conversion',
    'Inspect the article body and navigation before converting HTML to Markdown.',
    { file: page.name },
    page.name
  )
}

function rootFor(name: string, root: string) {
  const clean = name.replace(/^\/+|\/+$/g, '')
  return path.normalize(path.join(root, clean)).replace(/\/$/, '')
}

function checkRef(
  scan: Scan,
  page: Page,
  ref: Reference,
  pages: Map<string, Page>,
  routes: Map<string, Page | null>,
  root: string
) {
  const loc = { file: page.name, line: ref.line }
  const link = ref.url.trim()
  if (!link || link.length > 2048) {
    scan.issue(
      'error',
      'invalid_url',
      'Use a nonempty link of up to 2,048 characters.',
      loc,
      page.name
    )
    return
  }
  if (/^(?:https?:)?\/\//i.test(link) || /^(?:mailto|tel):/i.test(link)) {
    scan.count(ref.image ? 'remoteAssets' : 'externalLinks')
    if (ref.image)
      scan.issue(
        'warning',
        'remote_asset',
        'Remote assets were not fetched. Check access and copy the original.',
        loc,
        page.name
      )
    return
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(link)) {
    scan.issue(
      'error',
      'unsupported_url',
      'Remove an unsafe or unsupported link protocol.',
      loc,
      page.name
    )
    return
  }
  scan.count(ref.image ? 'imageReferences' : 'internalLinks')
  let target = '',
    fragment = ''
  try {
    const [before, after] = link.split('#')
    target = decodeURIComponent(before?.split('?')[0] ?? '')
    fragment = decodeURIComponent(after ?? '')
  } catch {
    scan.issue('error', 'invalid_url', 'Invalid encoded link.', loc, page.name)
    return
  }
  // Docusaurus resolves files and attachments against the physical source.
  // A relative URL such as ./setup may use a different rendered folder.
  const absolute = target.startsWith('/')
  let file = target ? rootFor(target, absolute ? root : path.dirname(page.name)) : page.name
  let localFile = !absolute && page.docusaurus && scan.input.files.has(file)
  if (page.docusaurus && target.startsWith('@site/')) {
    file = rootFor(target.slice(6), root)
    localFile = true
  } else if (target && !ref.image && page.docusaurus) {
    if (/\.(?:mdx?|markdown)$/i.test(target)) {
      const sources = docusaurusSources(target, page.name, page.docusaurus.docsRoot, root)
      file =
        sources.find((source) => pages.has(source)) ??
        sources.find((source) => scan.input.files.has(source)) ??
        sources[0]!
      localFile = true
    } else if (!absolute && !localFile && !docsPattern.test(target))
      file = rootFor(target, page.docusaurus.linkBase)
  }
  if (file === '..' || file.startsWith('../') || target.includes('\\')) {
    scan.issue('error', 'outside_source', 'The link leaves the selected directory.', loc, page.name)
    return
  }
  const dest = pages.get(file) ?? (localFile ? undefined : routes.get(file))
  if (dest === null) {
    scan.issue('warning', 'ambiguous_link', 'Several pages share this route.', loc, page.name)
    return
  }
  if (dest?.skipped && !ref.image) {
    scan.issue(
      'error',
      'skipped_page_link',
      `This link points to skipped page ${safeImportLabel(dest.name)}. Fix the page or replace the link.`,
      loc,
      page.name
    )
    return
  }
  const mapped =
    !ref.image && target && !target.includes('?') && !link.includes('?') ? dest?.article : undefined
  let url = link
  if (fragment && dest?.mkdocs && !ref.image && (!target || mapped)) {
    const issue =
      dest.unsupportedHeading ??
      dest.mkdocs.emojiConflict(fragment) ??
      (dest.mkdocs.needsOrder.has(fragment) ? dest.complexHeading : undefined)
    if (issue) {
      scan.issue(
        'error',
        'mkdocs_heading',
        issue.message,
        { file: dest.name, line: issue.line },
        dest.name
      )
      return
    }
    if (dest.mkdocsOptions?.customToc) {
      scan.issue(
        'error',
        'custom_anchor',
        'This project changes how heading IDs are created. Use the default MkDocs heading IDs or link to the page without a heading.',
        loc,
        page.name
      )
      return
    }
    if (dest.mkdocsOptions?.missingProject && !scan.counts.mkdocs_project_missing)
      scan.issue(
        'warning',
        'mkdocs_project_missing',
        'No MkDocs project file was found. Import the folder containing mkdocs.yml or mkdocs.yaml. Without the project settings, section links can open the wrong heading.',
        loc,
        page.name
      )
    const alternative = dest.mkdocs.alternatives.get(fragment)
    const alias =
      link.indexOf('#') === link.lastIndexOf('#') &&
      (dest.mkdocs.targets.get(fragment) ?? alternative)
    if (!alias) {
      scan.issue(
        'warning',
        'missing_anchor',
        'The target heading was not found. Check the heading ID in the built MkDocs page.',
        loc,
        page.name
      )
      return
    }
    if (alternative)
      scan.issue(
        'warning',
        'mkdocs_emoji',
        'This link matches the heading only if MkDocs replaces an emoji code. Check the section on the built site and in the draft.',
        loc,
        page.name
      )
    const extensions = dest.mkdocsOptions?.reviewExtensions
    if (extensions && dest.mkdocs.needsOrder.has(fragment))
      scan.issue(
        'warning',
        'mkdocs_heading_order',
        `This project uses ${safeImportLabel(extensions)}. Check this link on the built site and in the draft. The heading order can differ.`,
        loc,
        page.name
      )
    if (alias !== fragment) {
      url = link.slice(0, link.indexOf('#') + 1) + encodeURIComponent(alias)
      if (url.length > 2048 || link !== ref.url) {
        scan.issue(
          'error',
          'invalid_url',
          'Use a shorter link without leading or trailing spaces.',
          loc,
          page.name
        )
        return
      }
      page.redirects ??= new Map()
      page.redirects.set(link, url)
      scan.count('mappedHeadingLinks')
    }
    fragment = alias
  }
  if (mapped) {
    page.article?.links.push({ url, target: mapped.source_id })
  } else if (!ref.image && target) scan.count('unmappedLinks')
  if (
    !dest &&
    !scan.input.files.has(file) &&
    !scan.input.files.has(rootFor(target, path.join(root, 'static'))) &&
    !scan.input.files.has(rootFor(target, path.join(root, 'public')))
  ) {
    scan.issue(
      'error',
      ref.image ? 'missing_image' : 'broken_link',
      ref.image
        ? 'Add the image to the source folder or correct the image path.'
        : 'Correct the link path or add the missing page or file.',
      loc,
      page.name
    )
  } else if (ref.image)
    scan.issue(
      'warning',
      'local_image',
      'Transfer the image separately and remove its reference from the selected page.',
      loc,
      page.name
    )
  else if (!mapped && target)
    scan.issue(
      'warning',
      'unmapped_link',
      'Link to a selected article without a query string, or use a full public URL for a separate file.',
      loc,
      page.name
    )
  if (fragment && dest && !dest.anchors.has(fragment))
    scan.issue(
      'warning',
      'missing_anchor',
      'The target heading was not found. Review generated anchors.',
      loc,
      page.name
    )
}

export function documents(scan: Scan, opts: Options) {
  scan.unit = 'articles'
  inspectPages(scan, opts)
  if (opts.allowExcludedPages && scan.inventory.excludedPages)
    scan.coverage.excludedPages = 'Accepted with --allow-excluded-pages.'
  if (scan.inventory.skippedPages)
    scan.coverage.skippedPages = 'Accepted with --skip-unsupported-pages.'
  if (scan.inventory.snippets)
    scan.coverage.snippets = 'Shared snippets and partials are not standalone articles.'
  if (scan.inventory.indexPages || scan.inventory.generatedIndexes)
    scan.coverage.indexPages = 'Generated navigation indexes are not articles.'
  // Report skipped output after content issues so it cannot hide the files
  // that need repair in the first few examples.
  for (const file of scan.input.skippedOutputs)
    scan.issue(
      'warning',
      'skipped_output',
      'This output path was skipped. If it contains articles, unpack any ZIP and select the folder directly.',
      { file }
    )
}

function inspectPages(scan: Scan, opts: Options) {
  const names = [...scan.input.files.keys()]
  const detected = detectDocs(names)
  if (scan.type === 'markdown' && detected !== 'markdown') scan.coverage.framework = detected
  const framework = detected === 'markdown' ? scan.type : detected
  const configs = names.filter(configuration)
  const markers = configs.filter((name) => projectConfig.test(name))
  if (
    markers.length > 1 ||
    (markers.length && !['docusaurus', 'mintlify', 'fern'].includes(framework))
  ) {
    scan.issue(
      'incomplete',
      'ambiguous_documentation_project',
      'Several documentation configurations were found. Select one project directory at a time.'
    )
    return
  }
  const configFile =
    markers[0] ?? configs.sort((a, b) => a.split('/').length - b.split('/').length)[0]
  const project = docProject(scan, framework, configs)
  if (project === null) return
  // With --from mkdocs the caller can select just the pages directory.
  // Named references can change an ID even with all extensions off.
  const mkdocs =
    framework === 'mkdocs'
      ? (project?.mkdocs?.options ?? { ...mkdocsOptions(undefined), missingProject: true })
      : undefined
  let root = project?.projectRoot ?? path.dirname(configFile ?? '.')
  if (framework === 'readme') {
    // A partial export may have order files only in sibling categories.
    // Use their common parent for source IDs instead of whichever came first.
    for (const name of names) {
      if (!readmeFile.test(name)) continue
      while (root !== '.' && !name.startsWith(root + '/')) root = path.dirname(root)
    }
  }
  const prefix = root === '.' ? '' : root + '/'
  const contentRoot = project?.contentRoot ?? root
  const contentPrefix = contentRoot === '.' ? '' : contentRoot + '/'

  if (project && contentPrefix && !names.some((name) => name.startsWith(contentPrefix))) {
    scan.issue(
      'incomplete',
      'missing_documentation_root',
      'The configured content directory is empty or absent. Check its path relative to the project file.'
    )
    return
  }
  const pages = new Map<string, Page>(),
    routes = new Map<string, Page | null>()
  const sidebarIds = new Map<string, Page | null>()
  const folders = new Set<string>(),
    locales = new Set<string>(),
    versions = new Set<string>()
  const route = (key: string, p: Page, index = routes) => {
    if (!key) return
    const current = index.get(key)
    if (current === undefined || current?.skipped) index.set(key, p)
    else if (!p.skipped && current !== p) index.set(key, null)
  }
  const hasDocsRoot = names.some((n) => n.startsWith(prefix + 'docs/'))
  const docsPrefix = hasDocsRoot ? prefix + 'docs/' : prefix
  const excluded: string[] = []
  const selectedFolders = new Set<string>()
  const collections =
    framework === 'docusaurus' && markers[0]
      ? collectionPaths(textFile(scan.input, markers[0]), prefix)
      : new Set<string>()
  if (framework === 'docusaurus')
    scan.coverage.routes = 'Default /docs paths. Check custom paths separately.'
  for (const name of names) {
    if (name === project?.summary) continue
    const outside = !name.startsWith(contentPrefix) || project?.excluded?.(name)
    if (outside && !docsPattern.test(name)) continue
    if (mediaPattern.test(name)) {
      scan.count(/\.(?:mp4|wav|webm|mov|mp3|pdf)$/i.test(name) ? 'otherMedia' : 'images')
      continue
    }
    if (!docsPattern.test(name)) continue
    if (
      framework === 'notion' &&
      notionFolder.test(name) &&
      name.replace(notionFolder, '') === 'index.html'
    ) {
      // The Notion root index is the generated navigation for the export.
      scan.count('indexPages')
      continue
    }
    if (
      (framework === 'gitbook' && /(^|\/)\.gitbook\/includes\//i.test(name)) ||
      (framework === 'fern' && name.startsWith(prefix + 'snippets/')) ||
      (framework === 'mintlify' && /(^|\/)snippets\//i.test(name))
    ) {
      scan.count('snippets')
      continue
    }
    const relative = name.startsWith(prefix) ? name.slice(prefix.length) : name
    if (framework === 'docusaurus' && /(^|\/)_/.test(relative)) {
      scan.count('snippets')
      scan.issue(
        'warning',
        'docusaurus_partial',
        'Skipped a partial file. Check that no standalone article is missing.',
        { file: name }
      )
      continue
    }
    if (
      outside ||
      (framework === 'docusaurus' &&
        hasDocsRoot &&
        !/^(?:docs|versioned_docs|i18n)\//.test(relative))
    ) {
      scan.count('excludedPages')
      excluded.push(name)
      continue
    }
    for (let dir = path.dirname(name); !selectedFolders.has(dir); dir = path.dirname(dir))
      selectedFolders.add(dir)
    scan.item(name)
    const page: Page = {
      name,
      text: textFile(scan.input, name),
      title: '',
      id: '',
      slug: '',
      unsupported: new Set(),
      refs: [],
      anchors: new Set(),
      mkdocsOptions: mkdocs,
    }
    const isHtml = /\.html?$/i.test(name)
    const oversized = page.text.length > 265536
    if (oversized && !(isHtml && opts.skipUnsupportedPages)) {
      scan.issue(
        'error',
        'article_limit',
        'Article source exceeds the page and front matter limits.',
        { file: name },
        name
      )
      continue
    }
    try {
      if (oversized) page.unsupported.add('HTML page')
      else if (isHtml) html(scan, page)
      else markdown(scan, page, framework, !!opts.skipUnsupportedPages)
    } catch (error) {
      scan.issue(
        'error',
        'invalid_document',
        error instanceof TooManyReferences
          ? `A Markdown page can have up to ${maxPageReferences.toLocaleString('en-US')} links and images in total. Split the page or remove unused links and images. Then inspect the collection again.`
          : 'The page or its front matter could not be parsed safely.',
        { file: name },
        name
      )
      continue
    }
    if (page.refs.some((ref) => ref.image)) page.unsupported.add('Image')
    if (page.unsupported.size) {
      const reasons = [...page.unsupported]
      scan.omissions.push({ file: safeImportLabel(name), reasons })
      if (opts.skipUnsupportedPages) {
        page.skipped = true
        scan.count('skippedPages')
        scan.issue(
          'warning',
          'skipped_page',
          'Left out this page. ' + reasons.join(', '),
          { file: name },
          name
        )
      }
    }
    const stem = name.replace(docsPattern, '')
    page.title ||= path.basename(stem).replace(/[-_]+/g, ' ')
    const folder = path.dirname(stem)
    if (folder !== '.') folders.add(folder)
    const version = /(?:^|\/)version-([^/]+)\//.exec(name)?.[1]
    const locale = page.locale ?? /(?:^|\/)i18n\/([^/]+)\//.exec(name)?.[1]
    if (version && !page.skipped) {
      versions.add(version)
      scan.issue(
        'warning',
        'version_folder',
        'Select this version folder separately or choose the current documentation.',
        { file: name },
        name
      )
    }
    if (locale && !page.skipped) locales.add(locale)
    if (!page.skipped && !page.text.trim())
      scan.issue('error', 'empty_article', 'Supply article content.', { file: name }, name)
    if (!page.skipped && (page.text.length > 200000 || page.title.length > 200))
      scan.issue(
        'error',
        'article_limit',
        'Maximum title length is 200 and article length is 200,000 characters.',
        { file: name },
        name
      )
    if (folder.split('/').length > 3)
      scan.issue(
        'warning',
        'deep_category',
        'Map this folder to at most three category levels.',
        { file: name },
        name
      )
    pages.set(name, page)
    if (framework === 'docusaurus' && stem.startsWith(docsPrefix)) {
      const doc = docusaurusPage(stem.slice(docsPrefix.length), page)
      if (doc) {
        route(path.join(root, 'docs', doc.sidebar), page, sidebarIds)
        const url = path.join(root, 'docs', doc.route)
        route(url, page)
        page.docusaurus = {
          linkBase: doc.directory ? url : path.dirname(url),
          docsRoot: docsPrefix || '.',
        }
        if (!hasDocsRoot) route(stem, page)
      } else if (!page.skipped)
        scan.issue(
          'incomplete',
          'unsupported_document_route',
          'Check the Docusaurus ID and slug. Use a local page path within the documentation.',
          { file: name },
          name
        )
    } else {
      route(stem, page)
      if (
        path.basename(stem) === 'index' ||
        (framework === 'gitbook' && path.basename(stem).toLowerCase() === 'readme')
      )
        route(folder, page)
      if (page.slug) route(rootFor(page.slug, contentRoot), page)
    }
    if (name === project?.landing) route(contentRoot, page)
    // Export roots and page names can change on every download. The
    // 32-character page ID stays the same, including when a page moves.
    const stable = framework === 'notion' ? notionId.exec(stem)?.[1]?.toLowerCase() : undefined
    const key = stable
      ? JSON.stringify(['notion', stable])
      : page.id
        ? JSON.stringify([version, locale, page.id])
        : relative.replace(docsPattern, '')
    page.article = {
      source_id: digest(key),
      title: page.title,
      content: page.text,
      path: name,
      links: [],
      locale,
    }
    scan.articles.push(page.article)
  }
  const groups = new Map<string, number | 'file'>()
  for (const name of excluded) {
    let folder = path.dirname(name)
    if (selectedFolders.has(folder)) {
      groups.set(name, 'file')
      continue
    }
    while (folder !== '.' && !collections.has(folder)) {
      const parent = path.dirname(folder)
      if (
        parent === '.' ||
        parent === contentRoot ||
        selectedFolders.has(parent) ||
        contentRoot.startsWith(parent + '/')
      )
        break
      folder = parent
    }
    const count = groups.get(folder)
    groups.set(folder, typeof count === 'number' ? count + 1 : 1)
  }
  for (const [file, pages] of groups) {
    if (pages === 'file') {
      scan.omissions.push({ file: safeImportLabel(file), reasons: ['Outside the selection'] })
      scan.issue(
        'warning',
        'excluded_pages',
        'Include this file or use --allow-excluded-pages to leave it out.',
        { file }
      )
      continue
    }
    scan.omissions.push({ folder: safeImportLabel(file), pages })
    scan.issue(
      'warning',
      'excluded_pages',
      `${pages} ${pages === 1 ? 'page' : 'pages'} left out. Import this folder separately or use --allow-excluded-pages to leave it out.`,
      { file }
    )
  }
  scan.count('articles', scan.readiness.ready + scan.readiness.review + scan.readiness.blocked)
  scan.count('categories', folders.size)
  scan.count('explicitLocales', locales.size)
  scan.count('versionFolders', versions.size)

  for (const page of pages.values()) {
    if (page.skipped) continue
    for (const ref of page.refs) checkRef(scan, page, ref, pages, routes, contentRoot)
    if (page.redirects && page.article) {
      const content = rewriteMkdocsLinks(page.article.content, page.redirects)
      if (content === undefined)
        scan.issue(
          'error',
          'mkdocs_link',
          'Use a plain Markdown link to the heading. Remove escapes from the address.',
          { file: page.name },
          page.name
        )
      else if (content.length > 200000)
        scan.issue(
          'error',
          'article_limit',
          'Shorten the article to 200,000 characters including the converted heading links.',
          { file: page.name },
          page.name
        )
      else page.article.content = content
    }
  }
  scan.coverage.links = 'local references only'
  navigation(
    scan,
    framework,
    (key) =>
      (framework === 'docusaurus' ? sidebarIds.get(key) : (pages.get(key) ?? routes.get(key)))
        ?.name,
    project,
    prefix
  )
  // Resolve navigation against the full source before selecting drafts.
  if (scan.inventory.skippedPages) {
    const selected = scan.articles.filter((article) => !pages.get(article.path)?.skipped)
    scan.articles.length = 0
    scan.articles.push(...selected)
    scan.count('selectedArticles', selected.length)
  }
  const mixedRoots =
    framework === 'docusaurus' &&
    scan.articles.some((a) => a.path.startsWith(prefix + 'i18n/')) &&
    scan.articles.some((a) => !a.locale)
  if (locales.size > 1 || mixedRoots)
    for (const article of scan.articles)
      if (article.locale)
        scan.issue(
          'warning',
          'mixed_locales',
          'Select only articles in the main workspace language.',
          { file: article.path },
          article.path
        )
  if (new Set(scan.articles.map((a) => a.source_id)).size !== scan.articles.length)
    scan.issue('error', 'duplicate_article_id', 'Several articles share the same source identity.')
  if (!scan.articles.length)
    scan.issue('error', 'no_articles', 'No readable articles were selected.')
}
