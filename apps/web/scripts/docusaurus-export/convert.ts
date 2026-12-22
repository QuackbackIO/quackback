import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { extract, Review, type Document, type Options } from './article'
import type { Snapshot } from './collect'
import { preflight } from './preflight'

const safeHref = (url: URL) => url.href.replace(/\(/g, '%28').replace(/\)/g, '%29')
export function convert(input: Snapshot, options: Options) {
  // Removing a page changes local references to it. Re-render once and
  // verify the final links. Fail closed if the second pass still differs.
  const excluded = new Map<string, string>()
  const missed = new Set<string>()
  let result = materialize(input, options, excluded, missed)
  if (excluded.size || missed.size) {
    const changes = excluded.size + missed.size
    result = materialize(input, options, excluded, missed)
    if (changes !== excluded.size + missed.size) throw new Review('unstable_conversion')
  }
  return result
}

function materialize(
  input: Snapshot,
  options: Options,
  excluded: Map<string, string>,
  missed: Set<string>
) {
  const articles = new Map<string, Document>()
  const skipped: { path: string; reason: string }[] = []
  const reasons: Record<string, number> = {}
  const stats = {
    listed: input.listed,
    outside: input.excluded,
    selected: input.pages.length,
    articles: 0,
    skipped: 0,
    reasons,
    links: 0,
    retained: 0,
    external: 0,
    media: 0,
    tables: 0,
    code: 0,
    disclosures: 0,
    descriptions: 0,
    flattenedCells: 0,
    unwrappedLists: 0,
    simplifiedInlineCode: 0,
    loweredHeadings: 0,
    textSegments: 0,
    tableCells: 0,
  }
  function skip(path: string, reason: string) {
    skipped.push({ path, reason })
    stats.skipped++
    reasons[reason] = (reasons[reason] ?? 0) + 1
  }
  for (const page of input.pages) {
    const previous = excluded.get(page.path)
    if (previous) {
      skip(page.path, previous)
      continue
    }
    if (!page.html) {
      skip(page.path, page.issue ?? 'empty')
      continue
    }
    try {
      const doc = extract(page.html, new URL(page.path, input.root), options)
      articles.set(page.path, doc)
    } catch (e) {
      if (!(e instanceof Review)) throw e
      skip(page.path, e.message)
    }
  }
  const filenames = new Set<string>()
  const ids = new Map<string, Set<string>>()
  const documents = [...articles.values()].map((doc) => {
    if (filenames.has(doc.file)) throw new Review('collision')
    filenames.add(doc.file)
    const retained: string[] = []
    const media: string[] = []
    const external: string[] = []
    const links: { file: string; anchor: string }[] = []
    const markdown = doc.body.replace(/\0(\d+)\0/g, (_, index: string) => {
      const { url, media: isMedia } = doc.references[Number(index)]!
      if (isMedia) {
        stats.media++
        media.push(url.href)
        return safeHref(url)
      }
      if (url.origin !== input.root.origin) {
        stats.external++
        external.push(url.href)
        return safeHref(url)
      }
      const path = url.pathname
      const target =
        articles.get(path) ?? articles.get(path.endsWith('/') ? path.slice(0, -1) : path + '/')
      if (target) {
        let anchor = ''
        if (url.hash) {
          let src = ''
          try {
            src = decodeURIComponent(url.hash.slice(1))
          } catch {
            /* preserve the original link below */
          }
          anchor = target.headings.get(src) ?? ''
          if (missed.has(target.file + '#' + anchor)) anchor = ''
        }
        if (!url.hash || anchor) {
          stats.links++
          links.push({ file: target.file, anchor })
          return target.file + (anchor ? '#' + anchor : '')
        }
      }
      // Never invent an anchor or a target. Keep the original absolute URL
      // for links that need review, including links to skipped articles.
      retained.push(url.href)
      stats.retained++
      return safeHref(url)
    })
    if (markdown.includes('\0') || markdown.length > 200000) throw new Review('length')
    const {
      anchors,
      issue,
      markdown: checked,
      simplifiedInlineCode,
    } = preflight(doc, markdown, [
      ...links.map(({ file, anchor }) => file + (anchor ? '#' + anchor : '')),
      ...[...external, ...media, ...retained].map((url) => safeHref(new URL(url))),
    ])
    ids.set(doc.file, anchors)
    if (issue) excluded.set(doc.path, issue)
    stats.articles++
    stats.tables += doc.tables
    stats.code += doc.code.length
    stats.disclosures += doc.disclosures
    stats.descriptions += doc.descriptions
    stats.flattenedCells += doc.flattenedCells
    stats.unwrappedLists += doc.unwrappedLists
    stats.simplifiedInlineCode += simplifiedInlineCode
    stats.loweredHeadings += doc.loweredHeadings
    stats.textSegments += doc.segments.length
    stats.tableCells += doc.cells.length
    return {
      markdown:
        '---\ntitle: ' +
        JSON.stringify(doc.title) +
        '\nlocale: ' +
        JSON.stringify(options.locale) +
        '\n---\n\n' +
        checked +
        '\n',
      record: {
        path: doc.path,
        file: doc.file,
        title: doc.title,
        code: doc.code,
        retained,
        media,
        external,
        links,
        tables: doc.tables,
        descriptions: doc.descriptions,
        flattenedCells: doc.flattenedCells,
        unwrappedLists: doc.unwrappedLists,
        simplifiedInlineCode,
        loweredHeadings: doc.loweredHeadings,
        disclosures: doc.disclosures,
      },
    }
  })
  for (const { record } of documents) {
    for (const { file, anchor } of record.links) {
      if (anchor && !ids.get(file)?.has(anchor)) missed.add(file + '#' + anchor)
    }
  }
  return {
    documents,
    stats,
    review: {
      root: input.root.href,
      locale: options.locale,
      stats,
      skipped,
      articles: documents.map((d) => d.record),
    },
  }
}
export async function save(folder: string, data: ReturnType<typeof convert>) {
  await mkdir(folder, { mode: 0o700 })
  const out = join(folder, 'articles')
  await mkdir(out, { mode: 0o700 })
  for (const { record, markdown } of data.documents)
    await writeFile(join(out, record.file), markdown, { flag: 'wx', mode: 0o600 })
  await writeFile(join(folder, 'review.json'), JSON.stringify(data.review, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  })
}
