import { posix as path } from 'node:path'
import { parseDocument } from 'yaml'
import type { Scan } from './report'
import { textFile } from './tables'

export const readmeFile = /(^|\/)_order\.ya?ml$/i
const markdown = /\.(?:mdx?|markdown)$/i

// Each ReadMe sidebar orders the entries in one folder. A category need
// not be an article. A folder's own page, if present, is its implied index.
export function readmeOrder(scan: Scan): Map<string, number> | undefined {
  const files = new Map<string, string>()
  const order = new Map<string, number>()
  const invalid = (file: string) =>
    scan.issue(
      'incomplete',
      'invalid_navigation',
      'Use one _order.yaml per folder with a flat list of distinct local slugs. Omit the implied index.',
      { file }
    )
  for (const file of scan.input.files.keys()) {
    if (!readmeFile.test(file)) continue
    const folder = path.dirname(file)
    if (files.has(folder)) invalid(file)
    else files.set(folder, file)
  }
  if (!files.size) return

  // Resolve against physical files only. A slug in front matter elsewhere
  // cannot stand in for a missing page or a folder with its own children.
  const pages = new Map<string, string | null>()
  for (const article of scan.articles) {
    if (!markdown.test(article.path)) continue
    const stem = article.path.replace(markdown, '')
    pages.set(stem, pages.has(stem) ? null : article.path)
  }
  const missing = (file: string, row?: number) =>
    scan.issue(
      'incomplete',
      'missing_navigation_page',
      'A ReadMe entry has no unique page or category. Check the slug, sibling files and child folder.',
      { file, row }
    )

  let budget = 50000
  function visit(dir: string, file: string) {
    const index = pages.get(path.join(dir, 'index'))
    if (index === null) missing(file)
    else if (index) order.set(index, order.size)
    try {
      const raw = textFile(scan.input, file)
      if (raw.length > 2 * 1024 * 1024 || budget < 0) throw Error()
      // Slugs like 001 and yes are file names. Do not cast to numbers or booleans.
      const doc = parseDocument(raw, { schema: 'failsafe', strict: true, uniqueKeys: true })
      if (doc.errors.length || doc.warnings.length) throw Error()
      const entries: unknown = doc.toJS({ maxAliasCount: 0 })
      if (!Array.isArray(entries)) throw Error()
      const seen = new Set<string>()
      for (const [i, value] of entries.entries()) {
        if (--budget < 0 || typeof value !== 'string') throw Error()
        const slug = value.trim().replace(markdown, '')
        if (!slug || ['.', '..', 'index'].includes(slug) || /[\\/]/.test(slug) || seen.has(slug))
          throw Error()
        seen.add(slug)
        scan.count('navigationEntries')
        const key = path.join(dir, slug)
        const page = pages.get(key)
        const nested = files.get(key)
        const landing = pages.get(path.join(key, 'index'))
        if (page === null || landing === null || (page && (nested || landing))) {
          missing(file, i + 1)
        } else if (nested) {
          const before = order.size
          visit(key, nested)
          if (order.size === before) missing(file, i + 1)
        } else if (page || landing) {
          order.set((page || landing)!, order.size)
        } else missing(file, i + 1)
      }
    } catch {
      invalid(file)
    }
  }
  // Start with outer sidebars so a child's filename cannot change its
  // position. Unreferenced subtrees stay visible in the unlisted page count.
  for (const [dir, file] of files) {
    if (dir === '.' || !files.has(path.dirname(dir))) visit(dir, file)
  }
  return order
}
