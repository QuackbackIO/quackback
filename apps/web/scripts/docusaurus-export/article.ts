// Static Docusaurus reader for locally preparing a reviewed Markdown export.
// Never run page JS, read a style sheet or fetch a linked resource.
import { createHash } from 'node:crypto'
import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { createHeadingIds } from '../../src/lib/shared/heading-ids'

type Node = Tree.Node
type Element = Tree.Element
export type Options = { locale: string; linkMedia: boolean; describeEmbeddedImages?: boolean }
export type Reference = { url: URL; media: boolean }
export type Document = {
  path: string
  file: string
  title: string
  body: string
  references: Reference[]
  headings: Map<string, string>
  code: string[]
  segments: string[]
  cells: string[][]
  loweredHeadings: number
  tables: number
  disclosures: number
  descriptions: number
  flattenedCells: number
  unwrappedLists: number
}
export class Review extends Error {}
export const digest = (v: string) => createHash('sha256').update(v).digest('hex')
const attr = (e: Element, name: string) => e.attrs.find((a) => a.name === name)?.value
const classes = (e: Element) => (attr(e, 'class') ?? '').split(/\s+/)
const has = (e: Element, c: string) => classes(e).includes(c)
const isElement = (n: Node): n is Element => 'tagName' in n
const hidden = (e: Element) => attr(e, 'hidden') !== undefined || attr(e, 'aria-hidden') === 'true'
const ignored = (e: Element) =>
  hidden(e) || has(e, 'hash-link') || ['style', 'template', 'noscript'].includes(e.tagName)
const clean = (s: string) => s.replace(/\s+/g, ' ').trim()
const escape = (s: string) =>
  s
    .replace(/\s+/g, ' ')
    .replace(/[\\`*_{}\[\]<>#+|~!]/g, '\\$&')
    .replace(/^(\s*\d+)\./, '$1\\.')
    .replace(/^(\s*)-/, '$1\\-')
const block = (v: string) => (v.trim() ? '\n\n' + v.trim() + '\n\n' : '')
const text = (n: Node): string => {
  if ('value' in n) return n.value
  if (isElement(n) && ignored(n)) return ''
  if (isElement(n) && n.tagName === 'br') return '\n'
  return 'childNodes' in n ? n.childNodes.map(text).join('') : ''
}
// Independent source text for the editor round trip. Never serialize
// these strings into the review file or print them in diagnostics.
function segmentsOf(n: Node, out: string[] = []): string[] {
  if ('value' in n) {
    const value = compact(n.value)
    if (value) out.push(value)
  } else if (
    isElement(n) &&
    !ignored(n) &&
    !['h1', 'pre', 'button', 'svg', 'video', 'audio', 'iframe'].includes(n.tagName)
  ) {
    for (const child of n.childNodes) segmentsOf(child, out)
  }
  return out
}
export const compact = (s: string) => s.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '')

function elements(n: Node) {
  const list: Element[] = []
  function visit(node: Node, depth: number) {
    if (depth > 100 || list.length > 30000) throw new Review('large_dom')
    if (isElement(node)) list.push(node)
    if ('childNodes' in node) for (const child of node.childNodes) visit(child, depth + 1)
  }
  visit(n, 0)
  return list
}
function codeSpan(value: string) {
  if (!value || /[\r\n]/.test(value)) throw new Review('inline_code')
  let longest = 0
  for (const m of value.matchAll(/`+/g)) longest = Math.max(longest, m[0].length)
  if (longest > 100) throw new Review('inline_code')
  const pad = /^[` ]|[` ]$/.test(value) ? ' ' : ''
  const ticks = '`'.repeat(longest + 1)
  return ticks + pad + value + pad + ticks
}
function codeBlock(e: Element, source: string) {
  let width = 3
  for (const m of source.matchAll(/`+/g)) width = Math.max(width, m[0].length + 1)
  if (width > 100) throw new Review('code_fence')
  const target = [e, ...e.childNodes.filter(isElement)]
  if (e.parentNode && isElement(e.parentNode)) target.push(e.parentNode)
  const lang =
    target
      .flatMap(classes)
      .find((s) => /^language-[a-z0-9_+#.-]{1,32}$/i.test(s))
      ?.slice(9) ?? ''
  const fence = '`'.repeat(width)
  return '\n\n' + fence + lang + '\n' + source + '\n' + fence + '\n\n'
}
function table(e: Element, render: (node: Node) => string, flattened: () => void) {
  const rows = elements(e).filter((n) => n.tagName === 'tr')
  if (!rows.length || rows.length > 500) throw new Review('complex_table')
  let width = 0
  const values = rows.map((r, i) => {
    const cells = r.childNodes.filter(isElement)
    if (!i) width = cells.length
    if (!width || width > 50 || cells.length !== width) throw new Review('complex_table')
    return cells.map((c) => {
      if (c.tagName !== (i ? 'td' : 'th') || attr(c, 'rowspan') || attr(c, 'colspan'))
        throw new Review('complex_table')
      if (
        elements(c).some((n) =>
          [
            'pre',
            'table',
            'ul',
            'ol',
            'hr',
            'blockquote',
            'h1',
            'h2',
            'h3',
            'h4',
            'h5',
            'h6',
          ].includes(n.tagName)
        )
      )
        throw new Review('complex_table')
      const v = c.childNodes.map(render).join('').trim()
      // GFM has one line per row. Preserve breaks as visible separators.
      if (/[\r\n]/.test(v)) flattened()
      return v
        .split(/[\r\n]+/)
        .map((line) => line.trim())
        .filter(Boolean)
        .join(' · ')
        .replace(/(?<!\\)\|/g, '\\|')
    })
  })
  if (elements(e).some((n) => n.tagName === 'caption' && text(n).trim()))
    throw new Review('complex_table')
  values.splice(1, 0, Array(width).fill('---'))
  return block(values.map((row) => '| ' + row.join(' | ') + ' |').join('\n'))
}
export function extract(raw: string, url: URL, options: Options): Document {
  const list = elements(parse(raw))
  if (
    list.some(
      (el) =>
        el.tagName === 'base' ||
        (el.tagName === 'meta' && attr(el, 'http-equiv')?.toLowerCase() === 'refresh') ||
        (el.tagName === 'input' && attr(el, 'type')?.toLowerCase() === 'password')
    )
  )
    throw new Review('redirect_or_login')
  const html = list.find((n) => n.tagName === 'html')
  if (!html || attr(html, 'lang')?.toLowerCase() !== options.locale.toLowerCase())
    throw new Review('locale')
  const roots = list.filter((n) => has(n, 'theme-doc-markdown'))
  if (!roots.length) throw new Review('not_documentation')
  const body = roots[0]!
  if (roots.length !== 1 || ignored(body)) throw new Review('ambiguous_article')
  const inner = elements(body)
  if (
    inner.some(
      (n) =>
        ['tab', 'tablist', 'tabpanel'].includes(attr(n, 'role') ?? '') ||
        ['script', 'form', 'input', 'textarea', 'select', 'dialog'].includes(n.tagName)
    )
  )
    throw new Review('interactive')
  const titles = inner.filter((n) => n.tagName === 'h1' && !ignored(n))
  if (!titles.length) titles.push(...list.filter((n) => n.tagName === 'h1' && !ignored(n)))
  const title = titles.length === 1 ? clean(text(titles[0]!)) : ''
  if (!title || title.length > 200) throw new Review('title')
  const references: Reference[] = []
  const headings: Array<{ source: string; type: string; text: string }> = []
  const code: string[] = []
  let tables = 0,
    disclosures = 0,
    descriptions = 0,
    flattenedCells = 0,
    unwrappedLists = 0

  function link(value: string, href: string | undefined, media = false) {
    if (
      !href ||
      !value ||
      /[\x00-\x1f\\]/.test(href) ||
      href.length > 2048 ||
      references.length >= 2000
    )
      throw new Review('link')
    let target: URL
    try {
      target = new URL(href, url)
    } catch {
      throw new Review('link')
    }
    if (
      target.username ||
      target.password ||
      !['https:', 'mailto:', 'tel:'].includes(target.protocol) ||
      target.search ||
      target.href.length > 2048 ||
      (media && target.protocol !== 'https:')
    )
      throw new Review('link')
    // parse5 never emits a raw NUL in source text. Only these markers can
    // be replaced later, even if examples in code contain Markdown links.
    references.push({ url: target, media })
    return '[' + value + '](\0' + (references.length - 1) + '\0)'
  }

  function render(node: Node): string {
    if ('value' in node) return escape(node.value)
    if (!isElement(node) || node === titles[0] || ignored(node)) return ''
    const tag = node.tagName
    if (tag === 'svg') {
      const p = node.parentNode
      if (
        p &&
        isElement(p) &&
        !text(node).trim() &&
        (p.tagName === 'a' || classes(p).some((c) => /^admonitionIcon(?:_|$)/.test(c)))
      )
        return ''
      throw new Review('graphic')
    }
    if (tag === 'button') {
      const label = attr(node, 'aria-label') ?? attr(node, 'title') ?? ''
      if (
        /^(?:copy\b|word wrap$|toggle word wrap$)/i.test(label) &&
        node.childNodes.every((n) =>
          isElement(n)
            ? n.tagName === 'svg' ||
              (n.tagName === 'span' &&
                (!text(n).trim() || /^(?:copy|copied[!]?|word wrap)$/i.test(text(n).trim())))
            : !text(n).trim()
        )
      )
        return ''
      throw new Review('control')
    }
    if (tag === 'pre') {
      const source = text(node).replace(/\n$/, '')
      code.push(digest(source))
      return codeBlock(node, source)
    }
    if (tag === 'code') {
      // Multiple lines of inline code cannot be represented by one span.
      const value = text(node)
      if (!value) throw new Review('inline_code')
      return value
        .split(/\r?\n/)
        .map((part) => (part ? codeSpan(part) : ''))
        .join('  \n')
    }
    if (tag === 'table') {
      tables++
      return table(node, render, () => {
        flattenedCells++
      })
    }
    if (tag === 'img' || tag === 'video' || tag === 'iframe' || tag === 'audio') {
      const label = escape(clean(attr(node, 'alt') || attr(node, 'title') || ''))
      const source =
        attr(node, 'src') ??
        attr(node.childNodes.filter(isElement).find((n) => n.tagName === 'source') ?? node, 'src')
      if (tag === 'img' && /^data:image\//i.test(source ?? '')) {
        if (!options.describeEmbeddedImages || !label) throw new Review('embedded_image')
        descriptions++
        return '**Embedded image omitted** · ' + label
      }
      if (!options.linkMedia) throw new Review('media')
      return link(
        (tag === 'img' ? 'Image' : tag === 'iframe' ? 'Embed' : tag) + (label ? ' · ' + label : ''),
        source,
        true
      )
    }
    if (tag === 'picture') {
      const imgs = node.childNodes.filter(isElement).filter((n) => n.tagName === 'img')
      if (imgs.length !== 1) throw new Review('media')
      return render(imgs[0]!)
    }
    if (tag === 'br') return '  \n'
    if (tag === 'hr') return '\n\n---\n\n'
    if (tag === 'ul' || tag === 'ol') {
      const items = node.childNodes.filter(isElement)
      if (items.some((c) => c.tagName !== 'li') || attr(node, 'reversed') !== undefined)
        throw new Review('list')
      const first = Number(attr(node, 'start') ?? 1)
      if (!Number.isSafeInteger(first) || first < 1 || first > 99999999) throw new Review('list')
      // The destination parser indents or expands tabs in a fenced code
      // block inside a list. Keep the visible markers and lift all the
      // items in this list to top-level blocks so code stays byte-exact.
      if (elements(node).some((n) => n.tagName === 'pre')) {
        unwrappedLists++
        return block(
          items
            .map((item, i) => {
              const prefix = tag === 'ol' ? first + i + '\\. ' : '• '
              const rendered = render(item).trim()
              return prefix + (/^`{3,}/.test(rendered) ? '\n\n' : '') + rendered
            })
            .join('\n\n')
        )
      }
      return block(
        items
          .map((item, i) => {
            const prefix = tag === 'ol' ? first + i + '. ' : '- '
            return (
              prefix +
              render(item)
                .trim()
                .replace(/\n/g, '\n' + ' '.repeat(prefix.length))
            )
          })
          .join('\n')
      )
    }
    // Coalesce only the boundaries introduced by block(), never the
    // whitespace inside an existing text span or fenced code block.
    const chunks: string[] = []
    for (const child of node.childNodes) {
      const part = render(child)
      if (!part) continue
      if (chunks.at(-1)?.endsWith('\n\n')) {
        if (!part.trim()) continue
        chunks.push(part.startsWith('\n\n') ? part.slice(2) : part)
      } else chunks.push(part)
    }
    const contents = chunks.join('')
    const value = contents.trim()
    if (tag === 'a') {
      const href = attr(node, 'href')
      if (!href && (attr(node, 'id') || attr(node, 'name'))) return contents
      if (value.includes('\0')) throw new Review('nested_link')
      return link(value, href)
    }
    if (!value) return ''
    if (/^h[2-6]$/.test(tag)) {
      headings.push({ source: attr(node, 'id') ?? '', type: 'text', text: clean(text(node)) })
      // The help center's Markdown extension supports headings through H3.
      return block('#'.repeat(Math.min(3, Number(tag[1]))) + ' ' + value)
    }
    if (tag === 'b' || tag === 'strong' || tag === 'summary')
      return '**' + value + '**' + (tag === 'summary' ? '\n\n' : '')
    if (tag === 'i' || tag === 'em') return '*' + value + '*'
    if (tag === 's' || tag === 'del') return '~~' + value + '~~'
    if (tag === 'blockquote') return block('> ' + value.replace(/\n/g, '\n> '))
    if (tag === 'details') {
      disclosures++
      return block(value)
    }
    if (tag === 'p') {
      // Docusaurus wraps the disclosure body in one or more divs.
      let parent = node.parentNode
      while (parent && isElement(parent) && parent.tagName === 'div') parent = parent.parentNode
      if (parent && isElement(parent) && parent.tagName === 'details') return block('• ' + value)
    }
    if (
      [
        'p',
        'div',
        'section',
        'article',
        'header',
        'main',
        'figure',
        'figcaption',
        'aside',
        'dd',
        'dt',
        'dl',
      ].includes(tag)
    )
      return block(value)
    if (
      ['span', 'li', 'mark', 'small', 'time', 'kbd', 'abbr', 'var', 'cite', 'samp', 'wbr'].includes(
        tag
      )
    )
      return contents
    throw new Review('unknown_element')
  }
  const markdown = render(body).trim()
  if (!markdown) throw new Review('empty_article')
  if (markdown.length > 200000) throw new Review('length')
  const ids = createHeadingIds(headings)
  const anchors = new Map<string, string>()
  for (const h of headings) {
    const anchor = ids.get(h)
    // The CLI checks a GitHub-style slug. Preserve the original URL if
    // this heading would have a different slug after migration.
    const slug = h.text
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-')
    if (h.source && anchor && anchor === slug) anchors.set(h.source, anchor)
  }
  return {
    path: url.pathname,
    file: digest(url.href).slice(0, 24) + '.md',
    title,
    body: markdown,
    references,
    headings: anchors,
    segments: segmentsOf(body),
    cells: inner
      .filter((n) => ['th', 'td'].includes(n.tagName) && !ignored(n))
      .map((n) => segmentsOf(n)),
    loweredHeadings: inner.filter((n) => /^h[4-6]$/.test(n.tagName) && !ignored(n)).length,
    code,
    tables,
    disclosures,
    descriptions,
    flattenedCells,
    unwrappedLists,
  }
}
