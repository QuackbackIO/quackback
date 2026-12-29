import { posix as path } from 'node:path'

// Docusaurus 3.10.2 resolves a Markdown filename separately from a rendered URL.
// A leading ./ or ../ requires the exact relative path.
export function docusaurusSources(target: string, page: string, docs: string, site: string) {
  const nearby = path.join(path.dirname(page), target)
  if (target.startsWith('./') || target.startsWith('../')) return [nearby]
  const roots = [path.join(docs, target), path.join(site, target)]
  return target.startsWith('/') ? roots : [nearby, ...roots]
}

// Docusaurus strips ordering prefixes on both files and directories by
// default. A version or date such as 3.10-reference keeps its first digits.
function withoutOrder(name: string) {
  if (/^\d+[-_.]\d/.test(name)) return name
  return name.replace(/^\d+\s*[-_.]+\s*(?=[^\s_.-])/, '')
}

// A JSON sidebar refers to the document ID, while a Markdown link may use
// the page's URL. Neither changes the identity of a previously imported row.
export function docusaurusPage(
  stem: string,
  { id, slug, keepNumbers }: { id: string; slug: string; keepNumbers?: boolean }
) {
  const segments = stem.split('/')
  const file = segments.pop()!
  const folder = (keepNumbers ? segments : segments.map(withoutOrder)).join('/')
  const base = id || (keepNumbers ? file : withoutOrder(file))
  if (base === '.' || base === '..' || /[/\\]/.test(base)) return
  const sidebar = path.join(folder, base)
  const index = ['index', 'readme', segments.at(-1)?.toLowerCase()].includes(file.toLowerCase())
  const target = slug || (index ? '.' : base)
  const route = path.join(
    target.startsWith('/') ? '' : folder,
    target.replace(/^\/+|\/+$/g, '') || '.'
  )
  if (route === '..' || route.startsWith('../') || /[\\?#]/.test(route)) return
  return { sidebar, route, directory: slug ? slug.endsWith('/') || route === '.' : index }
}

// Literal paths can distinguish sibling collections under the same folder.
// They are labels only. Never load the config or use a path to select files.
export function collectionPaths(source: string, prefix: string) {
  const paths = new Set<string>()
  for (const match of source.matchAll(/\bpath["']?\s*:\s*(["'`])([^"'`\r\n]+)\1/g)) {
    const value = match[2]!
    if (!value.includes('..') && !value.startsWith('/'))
      paths.add(path.join(prefix, value).replace(/\/$/, ''))
  }
  return paths
}
