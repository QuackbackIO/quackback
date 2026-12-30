import { parseFileJson } from '../files'
import { posix as path } from 'node:path'
import { fromMarkdown } from 'mdast-util-from-markdown'
import type { Nodes } from 'mdast'
import { parseDocument } from 'yaml'
import { object } from '../result'
import type { Scan } from './report'
import { readmeOrder } from './readme'
import type { DocProject } from './doc-project'
import { textFile } from './tables'

// These readers inspect data files only. Framework JavaScript, plugins,
// includes, templates, remote specs and custom YAML tags are never evaluated.
const external = /^(?:[a-z][\w+.-]*:|\/\/|#)/i
const divisions = new Set([
  'navigation',
  'tabs',
  'groups',
  'menu',
  'dropdowns',
  'products',
  'anchors',
  'versions',
  'languages',
  'global',
])
const config =
  /(^|\/)(docs\.json|mint\.json|docs\.yml|SUMMARY\.md|mkdocs\.ya?ml|sidebars?\.json|versions\.json)$/i
type Resolve = (file: string) => string | undefined | null

function asPaths(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string')
  return []
}

export function navigation(
  scan: Scan,
  framework: string,
  resolve: Resolve,
  project: DocProject | undefined,
  prefix: string
) {
  const readme = framework === 'readme' ? readmeOrder(scan) : undefined
  const order = readme ?? new Map<string, number>()
  const names = readme
    ? []
    : [...scan.input.files.keys()].filter(
        (name) => name.startsWith(prefix) && !/(^|\/)\.github\/workflows\//i.test(name)
      )
  if (project?.landing && resolve(project.landing)) order.set(project.landing, 0)
  let staticNavigation = !!readme
  let budget = 50000
  const spend = () => {
    if (--budget < 0) throw Error()
  }
  for (const file of names) {
    if (project ? file !== project.summary && file !== project.mkdocs?.file : !config.test(file))
      continue
    const base = path.basename(file)
    const root = path.dirname(file)
    const loc = { file }
    const lookup = (url: string, dir = root) => {
      const input = url.trim()
      if (!input || external.test(input)) {
        scan.count('externalNavigationLinks')
        return
      }
      if (/^(?:GET|PUT|POST|PATCH|DELETE|HEAD|OPTIONS)\s+\//i.test(input)) {
        scan.count('generatedEndpoints')
        scan.issue(
          'incomplete',
          'generated_reference',
          'Generated endpoints need a static page export.',
          loc
        )
        return
      }
      const clean = decodeURIComponent(input.split(/[?#]/, 1)[0]!).replace(/^\/+|\/+$/g, '')
      scan.count('navigationEntries')
      const normalized = path.normalize(path.join(dir, clean))
      const found = resolve(normalized) ?? resolve(normalized.replace(/\.mdx?$/i, ''))
      if (normalized.startsWith('../') || !found) {
        scan.issue(
          'incomplete',
          'missing_navigation_page',
          'A navigation entry has no unique local page. Check the page path or export the missing page.',
          loc
        )
      } else if (order.has(found)) {
        if (found !== project?.landing) scan.count('reusedNavigationPages')
      } else order.set(found, order.size)
    }
    const spec = (value: unknown) => {
      for (const ref of asPaths(value)) {
        scan.count('apiSpecifications')
        if (external.test(ref)) {
          scan.issue(
            'incomplete',
            'remote_spec',
            'A referenced API specification is remote. Supply a local copy for inspection.',
            loc
          )
        } else {
          const name = path.join(root, ref.replace(/^\/+/, '').split('#')[0]!)
          if (!scan.input.files.has(name))
            scan.issue(
              'incomplete',
              'missing_spec',
              'A referenced OpenAPI or AsyncAPI file is missing.',
              loc
            )
        }
      }
      if (object(value) && value.source !== undefined) spec(value.source)
    }
    const mint = (node: unknown, pages = false, depth = 0) => {
      spend()
      if (depth > 48) throw Error()
      if (Array.isArray(node)) for (const child of node) mint(child, pages, depth + 1)
      else if (typeof node === 'string' && pages) lookup(node)
      else if (object(node)) {
        if (node.hidden === true) scan.count('hiddenNavigationGroups')
        if (node.version) scan.count('navigationVersions')
        if (node.language) scan.count('navigationLanguages')
        if (node.href) scan.count('navigationShortcuts')
        for (const [key, child] of Object.entries(node)) {
          if (key === 'pages' || divisions.has(key)) mint(child, key === 'pages', depth + 1)
          else if (key === 'openapi' || key === 'asyncapi') {
            spec(child)
            scan.issue(
              'incomplete',
              'generated_reference',
              'Navigation references API-generated pages. Supply a static rendering before migration.',
              loc
            )
          }
        }
      }
    }
    const sidebar = (node: unknown, depth = 0) => {
      spend()
      if (depth > 48) throw Error()
      if (typeof node === 'string') lookup(node, path.join(root, 'docs'))
      else if (Array.isArray(node)) for (const child of node) sidebar(child, depth + 1)
      else if (object(node)) {
        if (node.type === 'autogenerated') {
          scan.count('generatedGroups')
          return
        }
        if (node.type === 'generated-index') {
          scan.count('generatedIndexes')
          scan.issue(
            'warning',
            'generated_navigation_index',
            'The category index is generated. Only the listed source pages can be imported.',
            loc
          )
          return
        }
        if (node.type === 'link' || node.type === 'html') return
        if (typeof node.id === 'string' && (node.type === 'doc' || node.type === 'ref'))
          lookup(node.id, path.join(root, 'docs'))
        else if (node.type === 'category') {
          if (node.link) sidebar(node.link, depth + 1)
          sidebar(node.items, depth + 1)
        } else for (const child of Object.values(node)) sidebar(child, depth + 1)
      }
    }
    try {
      const text = textFile(scan.input, file)
      if (text.length > 2 * 1024 * 1024) throw Error()
      if (/^(?:docs|mint)\.json$/i.test(base) && framework === 'mintlify') {
        const value: unknown = parseFileJson(text)
        if (!object(value)) throw Error()
        if (value.openapi !== undefined) spec(value.openapi)
        if (value.asyncapi !== undefined) spec(value.asyncapi)
        if (Array.isArray(value.redirects)) scan.count('redirects', value.redirects.length)
        if (value.navigation === undefined)
          scan.issue(
            'warning',
            'missing_navigation',
            'This project has no static navigation. Check the file inventory.',
            loc
          )
        else {
          staticNavigation = true
          mint(value.navigation)
        }
      } else if (file === project?.summary) {
        const nodes: Nodes[] = [fromMarkdown(text)]
        staticNavigation = true
        while (nodes.length) {
          spend()
          const node = nodes.pop()!
          if (node.type === 'link') lookup(node.url)
          else if (node.type === 'linkReference')
            scan.issue(
              'incomplete',
              'indirect_navigation',
              'Resolve reference links in the GitBook navigation file to direct page paths.',
              loc
            )
          if ('children' in node)
            for (let i = node.children.length - 1; i >= 0; i--) nodes.push(node.children[i]!)
        }
      } else if (/^sidebars?\.json$/i.test(base) && framework === 'docusaurus') {
        staticNavigation = true
        sidebar(parseFileJson(text))
      } else if (base === 'versions.json' && framework === 'docusaurus') {
        const versions: unknown = parseFileJson(text)
        if (!Array.isArray(versions)) throw Error()
        const files = new Set(names.map((n) => n.split('versioned_docs/')[1]?.split('/')[0]))
        for (const name of versions) {
          spend()
          if (typeof name !== 'string' || !files.has('version-' + name))
            scan.issue(
              'incomplete',
              'missing_version',
              'A declared Docusaurus version is absent from versioned_docs.',
              loc
            )
        }
      } else if (framework === 'fern' && base === 'docs.yml') {
        const doc = parseDocument(text, { schema: 'core', strict: true, uniqueKeys: true })
        if (doc.errors.length || doc.warnings.length) throw Error()
        const value: unknown = doc.toJS({ maxAliasCount: 0 })
        if (!object(value)) throw Error()
        if (!value.navigation) continue
        staticNavigation = true
        const pending: unknown[] = [value.navigation]
        while (pending.length) {
          spend()
          const node = pending.pop()
          if (Array.isArray(node)) {
            pending.push(...node.slice().reverse())
            continue
          }
          if (!object(node)) throw Error()
          if (node.api || node.changelog || node.openapi || node.asyncapi) {
            scan.count('generatedGroups')
            scan.issue(
              'incomplete',
              'generated_reference',
              'Select static pages separately from generated API or changelog sections.',
              loc
            )
            continue
          }
          if (node.link) {
            scan.count('navigationShortcuts')
            continue
          }
          if (typeof node.path === 'string') lookup(node.path)
          if (node.contents) pending.push(node.contents)
          if (node.layout) pending.push(node.layout)
          if (!node.path && !node.contents && !node.layout) throw Error()
        }
      } else if (file === project?.mkdocs?.file) {
        const { nav } = project.mkdocs
        if (!nav) continue
        const dir = project.contentRoot
        staticNavigation = true
        const pending = [nav] as unknown[]
        while (pending.length) {
          spend()
          const node = pending.pop()
          if (typeof node === 'string') lookup(node, dir)
          else if (Array.isArray(node)) pending.push(...node.slice().reverse())
          else if (object(node)) pending.push(...Object.values(node).reverse())
        }
      }
    } catch {
      scan.issue(
        'incomplete',
        'invalid_navigation',
        'Navigation is invalid, too large or depends on unsupported configuration.',
        loc
      )
    }
  }
  if (framework === 'docusaurus' && names.some((f) => /(^|\/)sidebars?\.[cm]?[jt]s$/i.test(f))) {
    scan.coverage.sidebars = 'JavaScript not evaluated'
    scan.issue(
      'warning',
      'dynamic_sidebar',
      'Check the generated sidebar against the article inventory. JavaScript was not executed.'
    )
  }
  if (staticNavigation || project?.landing)
    scan.articles.sort((a, b) => (order.get(a.path) ?? Infinity) - (order.get(b.path) ?? Infinity))
  if (staticNavigation) {
    scan.count('listedPages', order.size)
    scan.count('unlistedPages', scan.articles.length - order.size)
    if (scan.inventory.unlistedPages)
      scan.issue(
        'warning',
        'unlisted_pages',
        'Additional local pages are included as drafts. Review them before transfer.'
      )
  }
  scan.coverage.navigation = staticNavigation ? 'static entries checked' : 'file inventory only'
}
