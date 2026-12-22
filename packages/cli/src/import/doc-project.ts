import { posix as path } from 'node:path'
import ignore from 'ignore'
import { parseDocument } from 'yaml'
import { object, type RecordData } from '../result'
import type { Scan } from './report'
import { textFile } from './tables'

export const gitbookSite = /(^|\/)gitbook-docs\.ya?ml$/i
const gitbookSpace = /(^|\/)\.gitbook\.ya?ml$/i
const mkdocs = /(^|\/)mkdocs\.ya?ml$/i

export interface DocProject {
  // Keep the project-relative source ID even when routing from a subfolder.
  projectRoot: string
  contentRoot: string
  summary?: string
  landing?: string
  mkdocs?: { file: string; nav: unknown }
  excluded?: (file: string) => boolean
}

function config(scan: Scan, file: string): RecordData {
  const text = textFile(scan.input, file)
  if (text.length > 2 * 1024 * 1024) throw Error()
  const doc = parseDocument(text, { schema: 'core', strict: true, uniqueKeys: true })
  if (doc.errors.length || doc.warnings.length) throw Error()
  const value: unknown = doc.toJS({ maxAliasCount: 0 })
  if (value == null && gitbookSpace.test(file)) return {}
  if (!object(value)) throw Error()
  return value
}

function local(base: string, value: unknown) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value !== value.trim() ||
    /^(?:\/|[a-z][\w+.-]*:)|[\\\x00-\x1f]/i.test(value) ||
    value.split('/').includes('..')
  )
    throw Error()
  return path.join(base, value).replace(/\/$/, '')
}

function patterns(value: unknown) {
  if (value === undefined) return ''
  if (typeof value !== 'string' || value.length > 65536) throw Error()
  return value
}

function mkdocsProject(scan: Scan, file: string): DocProject {
  const projectRoot = path.dirname(file)
  const settings = config(scan, file)
  // An inherited config can change both the directory and its exclusions.
  if ('INHERIT' in settings) throw Error()
  const contentRoot = local(
    projectRoot,
    settings.docs_dir === undefined ? 'docs' : settings.docs_dir
  )
  const excluded = ignore({ ignorecase: false })
    .add(['.*', '/templates/'])
    .add(patterns(settings.exclude_docs))
  const drafts = ignore({ ignorecase: false }).add(patterns(settings.draft_docs))
  return {
    projectRoot,
    contentRoot,
    mkdocs: { file, nav: settings.nav },
    excluded(file) {
      const name = path.relative(contentRoot, file)
      return excluded.ignores(name) || drafts.ignores(name)
    },
  }
}

// A destination category represents a single space. Never silently combine
// checked-out spaces, including translated, remote or draft spaces.
function mappedSpace(scan: Scan, file: string) {
  const { site, openapi } = config(scan, file)
  if (!object(site) || openapi !== undefined || !Array.isArray(site.structure)) throw Error()
  const nodes: unknown[] = [...site.structure]
  let root: string | undefined
  while (nodes.length) {
    const item = nodes.pop()
    if (!object(item)) throw Error()
    if (item.type === 'space') {
      if (root !== undefined || !object(item.content) || typeof item.content.directory !== 'string')
        throw Error()
      // GitBook interprets a leading slash relative to the site repository.
      const dir = item.content.directory
      if (dir.startsWith('//')) throw Error()
      root = local(path.dirname(file), dir === '/' ? '.' : dir.replace(/^\/+/, ''))
    } else if (
      (item.type === 'section' || item.type === 'section-group') &&
      Array.isArray(item.children)
    ) {
      for (const child of item.children) nodes.push(child)
    } else if (item.type !== 'external-link') throw Error()
    if (item.hidden || item.draft || item.condition)
      scan.issue(
        'warning',
        'restricted_section',
        'Review the space’s visibility and keep its articles in draft.',
        { file }
      )
  }
  if (root === undefined) throw Error()
  return root
}

function gitbookProject(scan: Scan, space?: string, site?: string): DocProject {
  const projectRoot = site ? mappedSpace(scan, site) : path.dirname(space!)
  if (space && path.dirname(space) !== projectRoot) throw Error()
  const settings = space ? config(scan, space) : {}
  const contentRoot = local(projectRoot, settings.root === undefined ? '.' : settings.root)
  const structure = settings.structure === undefined ? {} : settings.structure
  if (!object(structure)) throw Error()
  const page = (setting: unknown, fallback: string) => {
    const file = local(contentRoot, setting === undefined ? fallback : setting)
    if (!/\.(?:mdx?|markdown)$/i.test(file)) throw Error()
    if (scan.input.files.has(file)) return file
    if (setting !== undefined)
      scan.issue(
        'incomplete',
        'missing_navigation_page',
        'A configured GitBook page is missing. Resolve its path from the space content root.',
        { file: space }
      )
    return undefined
  }
  const summary = page(structure.summary, 'SUMMARY.md')
  const landing = page(structure.readme, 'README.md')
  if (summary && summary === landing) throw Error()
  return { projectRoot, contentRoot, summary, landing }
}

export function docProject(
  scan: Scan,
  framework: string,
  names: string[]
): DocProject | null | undefined {
  const sites = names.filter((n) => gitbookSite.test(n))
  const spaces = names.filter((n) => gitbookSpace.test(n))
  const configs = names.filter((n) => mkdocs.test(n))
  const summaries =
    framework === 'gitbook' && !sites.length && !spaces.length
      ? names.filter((n) => /(^|\/)SUMMARY\.md$/i.test(n))
      : []
  if (summaries.length === 1) {
    const projectRoot = path.dirname(summaries[0]!)
    const readme = path.join(projectRoot, 'README.md')
    return {
      projectRoot,
      contentRoot: projectRoot,
      summary: summaries[0],
      landing: scan.input.files.has(readme) ? readme : undefined,
    }
  }
  if (!sites.length && !spaces.length && !configs.length && !summaries.length) return
  const gitbook = sites.length || spaces.length || summaries.length
  try {
    if (configs.length === 1 && !gitbook && framework === 'mkdocs')
      return mkdocsProject(scan, configs[0]!)
    if (
      !configs.length &&
      !summaries.length &&
      sites.length <= 1 &&
      spaces.length <= 1 &&
      framework === 'gitbook'
    )
      return gitbookProject(scan, spaces[0], sites[0])
  } catch {
    // Never fall back to importing every Markdown file after a config error.
  }
  scan.issue(
    'incomplete',
    'invalid_documentation_project',
    gitbook
      ? 'Select one local GitBook space. Check the mapped directory, root and structure paths. Supply generated references separately.'
      : 'Select one MkDocs project. Resolve inherited settings and use a local docs_dir with static exclusion rules.'
  )
  return null
}
