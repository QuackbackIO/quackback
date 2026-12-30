import { createHash } from 'node:crypto'
import { Problem } from '../result'
import { safeImportLabel, type Article, type Scan } from './report'
import { inputBytes, perPlan, planMiB, type ArticleBatch } from './batches'

// Every internal link needs its target in the same request. Join both ends,
// then collect the groups in the order we first saw their pages. Even a
// project with a long chain of links never needs recursion.
function groups(articles: Article[]) {
  const byId = new Map(articles.map((page, i) => [page.source_id, i]))
  const parents = articles.map((_, i) => i)
  function root(i: number) {
    while (parents[i] !== i) {
      parents[i] = parents[parents[i]!]!
      i = parents[i]!
    }
    return i
  }
  for (const [i, page] of articles.entries()) {
    for (const link of page.links) {
      const target = byId.get(link.target)
      if (target === undefined) return
      parents[root(target)] = root(i)
    }
  }
  const members = new Map<number, number[]>()
  for (const index of articles.keys()) {
    const id = root(index)
    const group = members.get(id)
    if (group) group.push(index)
    else members.set(id, [index])
  }
  return [...members.values()]
}

// Start with the page that links to the most targets. It is often an index.
function exampleFile(articles: Article[], group: number[]) {
  let example = articles[group[0]!]!
  let most = 0
  for (const index of group) {
    const page = articles[index]!
    const targets = new Set(page.links.map((link) => link.target))
    targets.delete(page.source_id)
    if (targets.size > most) {
      example = page
      most = targets.size
    }
  }
  return safeImportLabel(example.path)
}

const splitAdvice =
  'To split the group, remove optional links between sections in a copy of the source. Run quackback import inspect on that copy.'

export function articleGroupBlocker(articles: Article[]) {
  if (articles.length <= perPlan) return
  const large = groups(articles)?.find((group) => group.length > perPlan)
  if (!large) return
  return `A group of ${large.length} linked articles must fit in one plan. The limit is ${perPlan} articles. Check the links in ${exampleFile(articles, large)}. ${splitAdvice}`
}

function ranges(indices: number[]) {
  const result: [number, number][] = []
  for (const i of indices) {
    const last = result.at(-1)
    if (last?.[1] === i) last[1] = i + 1
    else result.push([i + 1, i + 1])
  }
  return result
}

export function articleBatches(scan: Scan, input: { records: unknown[] }): ArticleBatch[] {
  const linked = groups(scan.articles)
  if (!linked)
    throw new Problem(
      'unsupported_selection',
      'Resolve all internal links before planning the transfer.'
    )
  // Reserve space for workspaceId and updateDrafts. The same offline
  // selection must work both for an initial import and a later draft sync.
  const envelope = JSON.stringify({ ...input, records: [], updateDrafts: undefined })
  const available = inputBytes - Buffer.byteLength(envelope)
  const fingerprint = createHash('sha256')
    .update('article-batches-v1')
    .update(scan.type)
    .update(envelope)
  const sizes = input.records.map((record) => {
    const json = JSON.stringify(record)
    fingerprint.update(json)
    return Buffer.byteLength(json)
  })
  const parts: number[][] = []
  let current: number[] = []
  let used = 0
  for (const group of linked) {
    // Count one comma between consecutive records, including across groups.
    const bytes = group.reduce((n, i) => n + sizes[i]!, group.length - 1)
    if (bytes > available) {
      const example = exampleFile(scan.articles, group)
      throw new Problem(
        'unsupported_selection',
        group.length === 1
          ? `${example} exceeds the ${planMiB} MiB plan limit. Shorten the article or reduce the number of links.`
          : `This group of ${group.length} linked articles exceeds the ${planMiB} MiB plan limit. Shorten the content or check the links in ${example}. ${splitAdvice}`
      )
    }
    if (
      current.length &&
      (current.length + group.length > perPlan || used + 1 + bytes > available)
    ) {
      parts.push(current)
      current = []
      used = 0
    }
    used += bytes + (current.length ? 1 : 0)
    current.push(...group)
  }
  if (!parts.length) return []
  parts.push(current)
  for (const part of parts) part.sort((a, b) => a - b)
  const reordered = parts.some((part) => part.at(-1)! - part[0]! + 1 !== part.length)
  const key = fingerprint.update(JSON.stringify(parts)).digest('hex').slice(0, 20)
  return parts.map((part, i) => ({
    id: i + 1 + '-' + key,
    number: i + 1,
    total: parts.length,
    records: part.length,
    recordRanges: ranges(part),
    reordered,
  }))
}
