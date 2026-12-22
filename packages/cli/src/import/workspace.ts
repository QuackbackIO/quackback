import { parseFileJson } from '../files'
import { object, Problem } from '../result'
import { textFile, readTable, TableBudget, textLines, type Table } from './tables'
import type { Scan } from './report'

const entityFiles: Record<string, string> = {
  boards: 'boards.csv',
  statuses: 'statuses.csv',
  tags: 'tags.csv',
  posts: 'posts.csv',
  post_comments: 'post_comments.csv',
  post_votes: 'post_votes.csv',
  users: 'users.csv',
  companies: 'companies.csv',
  conversations: 'conversations.jsonl',
  changelog_entries: 'changelog.csv',
  changelog_entry_translations: 'changelog_translations.csv',
  kb_articles: 'kb_articles.csv',
}
type ParentRows = Partial<Record<'posts' | 'comments' | 'releases', Set<string>>>

// A manifest counts rows independently. A deleted parent or a change during
// export can leave a valid row pointing outside the ZIP. Retain each record
// and report only the location. Older exports may lack the linking columns.
function checkLinks(scan: Scan, key: string, table: Table, parents: ParentRows) {
  const { file, keys, rows } = table
  function ids() {
    if (!keys.includes('id')) return
    const values = new Set<string>()
    for (const { cells } of rows) {
      if (cells.id) values.add(cells.id)
    }
    return values
  }
  if (key === 'posts') parents.posts = ids()
  if (key === 'changelog_entries') parents.releases = ids()
  // Replies can precede their parents when timestamps tie.
  if (key === 'post_comments') parents.comments = ids()

  function check(field: string, targets: Set<string> | undefined, code: string, message: string) {
    if (!targets || !keys.includes(field)) return
    for (const { n, line, cells } of rows) {
      const value = cells[field]
      if (value && !targets.has(value)) {
        scan.issue('warning', code, message, { file, row: n, line, field }, file)
      }
    }
  }
  if (key === 'post_comments' || key === 'post_votes') {
    check(
      'post_id',
      parents.posts,
      'missing_post_reference',
      'The referenced post is missing from posts.csv. Check whether it was deleted.'
    )
  }
  if (key === 'post_comments') {
    check(
      'parent_id',
      parents.comments,
      'missing_comment_reference',
      'The parent comment is missing from post_comments.csv. Check whether it was deleted.'
    )
  }
  if (key === 'changelog_entry_translations') {
    check(
      'changelog_entry_id',
      parents.releases,
      'missing_changelog_reference',
      'The original entry is missing from changelog.csv. Check the source release.'
    )
  }
}

export function workspace(scan: Scan, file: string) {
  const base = file.slice(0, -'manifest.json'.length)
  let manifest: unknown
  try {
    manifest = parseFileJson(textFile(scan.input, file))
  } catch {
    throw new Problem('invalid_manifest', 'The workspace manifest is invalid.')
  }
  if (!object(manifest) || manifest.generator !== 'quackback' || !object(manifest.entities))
    throw new Problem('invalid_manifest', 'Expected a Quackback workspace export manifest.')
  if (manifest.format_version !== 1)
    throw new Problem('unsupported_version', 'Only version 1 workspace manifests can be inspected.')
  scan.unit = 'entity files'
  scan.coverage.formatVersion = 1
  scan.coverage.restore = 'inventory only'
  scan.coverage.consistency = 'point-in-time snapshot not guaranteed'
  for (const key of Object.keys(manifest.entities))
    if (!Object.hasOwn(entityFiles, key))
      scan.issue('incomplete', 'unknown_entity', 'The manifest declares an unsupported entity.', {
        file,
      })
  let remaining = 100000
  const budget = new TableBudget()
  const parents: ParentRows = {}
  for (const [key, rel] of Object.entries(entityFiles)) {
    const name = base + rel
    scan.item(name)
    const expected = manifest.entities[key]
    if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 0) {
      scan.issue(
        'incomplete',
        'missing_count',
        'The manifest omits a valid row count.',
        { file, field: key },
        name
      )
    }
    if (!scan.input.files.has(name)) {
      scan.issue(
        'incomplete',
        'missing_file',
        'An expected workspace file is missing.',
        { file: name },
        name
      )
      continue
    }
    let count = 0
    if (rel.endsWith('.jsonl')) {
      for (const line of textLines(textFile(scan.input, name))) {
        if (!line.trim()) continue
        if (++count > remaining)
          throw new Problem('incomplete_scan', 'The workspace exceeds the row limit.', 11)
        try {
          if (!object(parseFileJson(line))) throw Error()
        } catch {
          scan.issue(
            'error',
            'bad_record',
            'Invalid JSON Lines record.',
            { file: name, row: count },
            name
          )
        }
      }
    } else {
      const table = readTable(scan.input, name, remaining, budget)
      if (!table.headers.length || table.rows.some((r) => r.malformed)) {
        scan.issue(
          'error',
          'invalid_entity',
          'The export contains invalid headers or records.',
          { file: name },
          name
        )
      } else {
        checkLinks(scan, key, table, parents)
      }
      count = table.rows.length
      if (key === 'users' && table.keys.includes('lifecycle')) {
        let users = 0
        let leads = 0
        for (const { cells } of table.rows) {
          if (cells.lifecycle === 'user') users++
          if (cells.lifecycle === 'lead') leads++
        }
        scan.coverage.userRows = users
        scan.coverage.leadRows = leads
        if (users + leads < count) scan.coverage.unclassifiedPeople = count - users - leads
        // Older writers could skip leads after a mixed 5,000-row page.
        // The manifest counts exported rows, so it cannot detect this loss.
        if (count >= 5000 && users && leads)
          scan.coverage.peopleCheck = 'Check both totals at source. Old ZIPs may omit leads.'
      }
    }
    remaining -= count
    scan.count(key, count)
    if (count !== expected)
      scan.issue(
        'incomplete',
        'count_mismatch',
        'Record count does not match the manifest.',
        { file: name },
        name
      )
  }
}
