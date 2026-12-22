import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { SaxesParser } from 'saxes'
import type { SitePage } from '../../api/website-contract'
import { inScope, type SiteOptions, type WebArticle } from './scope'

// Accept a single urlset only. Ignore XML extensions such as image:loc.
// A partial sitemap or an index must never look like a complete site.
export function sitemapLocations(xml: string) {
  const parser = new SaxesParser({ xmlns: true })
  const stack: string[] = [],
    urls: string[] = []
  let value = ''
  parser.on('doctype', () => {
    throw Error('doctype')
  })
  parser.on('opentag', (tag) => {
    if (!stack.length && tag.local !== 'urlset') throw Error('root')
    if (stack.length >= 32 || stack.join('/') === 'urlset/url/loc') throw Error('nesting')
    stack.push(tag.local)
    value = ''
  })
  parser.on('text', (s) => {
    value += s
  })
  parser.on('cdata', (s) => {
    value += s
  })
  parser.on('closetag', () => {
    if (stack.join('/') === 'urlset/url/loc') {
      const location = value.trim()
      if (!location || location.length > 2048 || urls.length >= 2000) throw Error('size')
      urls.push(location)
    }
    stack.pop()
    value = ''
  })
  parser.write(xml).close()
  if (!urls.length) throw Error('empty')
  return urls
}

type Node = Tree.Node
type Element = Tree.Element
type Page = { status: SitePage['status']; navigation: string[]; article?: WebArticle }
const attr = (el: Element, key: string) => el.attrs.find((a) => a.name === key)?.value
const hasClass = (el: Element, name: string) =>
  (attr(el, 'class') ?? '').split(/\s+/).includes(name)
const skip = (el: Element) =>
  attr(el, 'aria-hidden') === 'true' ||
  attr(el, 'hidden') !== undefined ||
  ['style', 'template', 'noscript', 'script'].includes(el.tagName) ||
  hasClass(el, 'hash-link') ||
  hasClass(el, 'header-anchor') ||
  (el.tagName === 'a' &&
    hasClass(el, 'headerlink') &&
    attr(el, 'href')?.startsWith('#') &&
    attr(el, 'title') === 'Permanent link')

function elements(root: Node) {
  const list: Element[] = []
  function walk(node: Node, depth: number) {
    if (depth > 100 || list.length > 30000) throw Error('size')
    if ('tagName' in node) {
      if (skip(node)) return
      list.push(node)
    }
    if ('childNodes' in node) for (const child of node.childNodes) walk(child, depth + 1)
  }
  walk(root, 0)
  return list
}

function text(node: Node): string {
  if ('value' in node) return node.value
  if ('tagName' in node && skip(node)) return ''
  if ('tagName' in node && node.tagName === 'br') return '\n'
  if ('childNodes' in node) return node.childNodes.map(text).join('')
  return ''
}
const space = (s: string) => s.replace(/\s+/g, ' ')
const escape = (s: string) =>
  space(s)
    .replace(/[\\`*_{}\[\]<>#+|~!]/g, '\\$&')
    .replace(/^(\s*\d+)\./, '$1\\.')
    .replace(/^(\s*)-/, '$1\\-')
const error = (status: SitePage['status']): Page => ({ status, navigation: [] })

export function pageFromHtml(html: string, path: string, opts: SiteOptions): Page {
  let list: Element[]
  try {
    list = elements(parse(html))
  } catch {
    return error('too_large')
  }
  if (
    list.some(
      (el) =>
        el.tagName === 'base' ||
        (el.tagName === 'meta' && attr(el, 'http-equiv')?.toLowerCase() === 'refresh')
    )
  )
    return error('unsupported')
  if (list.some((el) => el.tagName === 'input' && attr(el, 'type')?.toLowerCase() === 'password'))
    return error('login')
  const lang = attr(
    list.find((el) => el.tagName === 'html')!,
    'lang'
  )
  if (lang && lang.toLowerCase() !== opts.locale.toLowerCase()) return error('version_or_language')
  const navigation: string[] = []
  for (const el of list) {
    if (el.tagName !== 'a' || !attr(el, 'href')) continue
    let parent = el.parentNode
    while (parent && 'tagName' in parent) {
      if (['nav', 'aside'].includes(parent.tagName) || attr(parent, 'role') === 'navigation') {
        navigation.push(attr(el, 'href')!)
        break
      }
      parent = parent.parentNode
    }
  }
  const articles = list.filter((el) => el.tagName === 'article')
  const main = list.filter((el) => el.tagName === 'main' || attr(el, 'role') === 'main')
  const branded =
    opts.adapter === 'docusaurus'
      ? list.filter((el) => hasClass(el, 'theme-doc-markdown'))
      : opts.adapter === 'mintlify'
        ? list.filter((el) => hasClass(el, 'mdx-content'))
        : []
  const roots = branded.length ? branded : articles.length ? articles : main
  if (!roots.length && path === new URL(opts.root).pathname && navigation.length)
    return { status: 'navigation', navigation }
  if (roots.length !== 1) return error('unsupported')
  const body = roots[0]!
  const headings = elements(body).filter((el) => el.tagName === 'h1')
  if (!headings.length && branded.length) headings.push(...list.filter((el) => el.tagName === 'h1'))
  const title = headings.length === 1 ? space(text(headings[0]!)).trim() : ''
  if (!title || title.length > 200) return error('missing_title')
  const root = new URL(opts.root)
  const links: WebArticle['links'] = []
  let failed: SitePage['status'] | undefined
  function reject(status: SitePage['status']) {
    failed ??= status
    return ''
  }
  function render(node: Node): string {
    if ('value' in node) return escape(node.value)
    if (
      'tagName' in node &&
      [
        'input',
        'form',
        'script',
        'button',
        'select',
        'textarea',
        'details',
        'dialog',
        'table',
      ].includes(node.tagName)
    )
      return reject('unsupported')
    if (!('tagName' in node) || skip(node) || node === headings[0]) return ''
    const tag = node.tagName
    if (tag === 'nav' || hasClass(node, 'theme-doc-footer') || hasClass(node, 'table-of-contents'))
      return ''
    // Static article bodies also contain theme controls. Drop only the
    // known action groups. A tab, form or interactive example still blocks.
    if (opts.adapter === 'mintlify' && tag === 'div') {
      const part = attr(node, 'data-component-item')
      const layout = attr(node, 'data-layout-item')
      if (
        part === 'code-block-actions' ||
        (layout === 'page-actions' && part === 'button-group') ||
        layout === 'eyebrow'
      )
        return ''
    }
    if (opts.adapter === 'docusaurus' && tag === 'svg' && !text(node).trim()) {
      const parent = node.parentNode
      if (
        parent &&
        'tagName' in parent &&
        parent.tagName === 'span' &&
        /(?:^|\s)admonitionIcon(?:_\w+)?(?:$|\s)/.test(attr(parent, 'class') ?? '')
      )
        return ''
    }
    if (
      [
        'img',
        'picture',
        'video',
        'audio',
        'object',
        'embed',
        'svg',
        'iframe',
        'canvas',
        'source',
      ].includes(tag)
    )
      return reject('asset')
    if (tag === 'pre') {
      const source = text(node).replace(/\n$/, '')
      let width = 3
      for (const match of source.matchAll(/`+/g)) {
        width = Math.max(width, match[0].length + 1)
        if (width > 100) return reject('unsupported')
      }
      const fence = '`'.repeat(width)
      return '\n\n' + fence + '\n' + source + '\n' + fence + '\n\n'
    }
    if (tag === 'code') {
      const source = text(node)
      if (!source || /[`\r\n]/.test(source)) return reject('unsupported')
      return '`' + source + '`'
    }
    if (tag === 'br') return '  \n'
    if (tag === 'hr') return '\n\n---\n\n'
    if (tag === 'ol' || tag === 'ul') {
      const lines = node.childNodes.filter((n) => 'tagName' in n)
      if (lines.some((n) => n.tagName !== 'li') || attr(node, 'start')) return reject('unsupported')
      return (
        '\n\n' +
        lines
          .map(
            (n, i) =>
              (tag === 'ol' ? i + 1 + '. ' : '- ') + render(n).trim().replace(/\n/g, '\n    ')
          )
          .join('\n') +
        '\n\n'
      )
    }
    const contents = node.childNodes.map(render).join('')
    const value = contents.trim()
    if (tag === 'a') {
      const href = attr(node, 'href')
      if (!href || !value || href.length > 2048 || /[\s\\()<>]/.test(href))
        return reject('invalid_link')
      // Mintlify wraps the heading text in its own permalink. Preserve
      // that text without creating a link to another draft.
      if (opts.adapter === 'mintlify' && attr(node, 'data-component-item') === 'heading-anchor') {
        const heading = node.parentNode
        if (heading && 'tagName' in heading && /^h[2-6]$/.test(heading.tagName)) {
          const id = attr(heading, 'id')
          if (id && href === '#' + id) return contents
        }
      }
      let url
      try {
        url = new URL(href, root.origin + path)
      } catch {
        return reject('invalid_link')
      }
      if (
        url.username ||
        url.password ||
        url.search ||
        !['https:', 'mailto:', 'tel:'].includes(url.protocol)
      )
        return reject('invalid_link')
      if (url.origin !== root.origin || !inScope(root, url.pathname)) {
        if (url.origin === root.origin && url.pathname.startsWith(root.pathname))
          return reject('invalid_link')
        return '[' + value + '](' + url.href + ')'
      }
      if (url.hash || links.length >= 2000) return reject('invalid_link')
      const marker = 'page-' + links.length + '.md'
      links.push({ url: marker, target: url.pathname })
      return '[' + value + '](' + marker + ')'
    }
    if (!value) return contents
    if (tag === 'b' || tag === 'strong') return '**' + value + '**'
    if (tag === 'em' || tag === 'i') return '*' + value + '*'
    if (tag === 's' || tag === 'del') return '~~' + value + '~~'
    if (/^h[2-6]$/.test(tag)) return '\n\n' + '#'.repeat(Number(tag[1])) + ' ' + value + '\n\n'
    if (tag === 'blockquote') return '\n\n> ' + value.replace(/\n/g, '\n> ') + '\n\n'
    if (['div', 'section', 'header', 'article', 'main', 'p', 'figure', 'figcaption'].includes(tag))
      return '\n\n' + value + '\n\n'
    if (['li', 'span', 'small', 'kbd', 'mark', 'abbr', 'time'].includes(tag)) return contents
    return reject('unsupported')
  }
  const content = render(body).trim()
  if (failed) return error(failed)
  if (!content) return error('empty')
  if (content.length > 200000) return error('too_large')
  return { status: 'draft', navigation, article: { title, content, path, links } }
}
