import { usage } from '../result'
import type { Mapping, Scan } from './report'
import type { Table, Cells } from './tables'
import { family } from './relationships'
import { columnKey, normalize } from './mapping'

const aliases: Record<string, string[]> = {
  source_id: [
    'source_id',
    'id',
    'post_id',
    'request_id',
    'suggestion_id',
    'idea_id',
    'feature_id',
    'note_id',
    'uuid',
  ],
  title: [
    'title',
    'post_title',
    'idea_title',
    'suggestion_title',
    'request_title',
    'feature_name',
    'note_title',
  ],
  content: [
    'content',
    'body',
    'post_detail',
    'post_details',
    'idea_description',
    'details',
    'description',
    'suggestion_text',
    'text',
    'note_content',
    'note_text',
    'request_description',
  ],
  author_name: [
    'author_name',
    'post_author',
    'author',
    'creator_name',
    'idea_creator_name',
    'suggestion_creator_name',
    'created_by_name',
  ],
  author_email: [
    'author_email',
    'post_author_email',
    'creator_email',
    'idea_creator_email',
    'created_by_email',
  ],
  board: ['board', 'board_name', 'forum', 'forum_name'],
  status: ['status', 'post_status', 'status_name', 'idea_status', 'suggestion_status'],
  created_at: [
    'created_at',
    'date_created',
    'created',
    'created_date',
    'creation_date',
    'idea_created_at',
  ],
  vote_count: ['vote_count', 'votes_count', 'score_total_votes', 'votes', 'total_votes'],
  tags: ['tags', 'labels'],
}
function guess(t: Table) {
  const has = (...names: string[]) => names.every((n) => t.keys.includes(n))
  if (has('post_title') && (has('post_detail') || has('score_total_votes'))) return 'canny'
  if (has('note_title') || has('feature_id', 'feature_name')) return 'productboard'
  if (
    has('idea_id', 'user_id') ||
    has('idea_id', 'idea_creator_email_address') ||
    has('idea_id', 'portal_url') ||
    has('suggestion_id') ||
    has('suggestion_title')
  )
    return 'uservoice'
  if (has('idea_title') && (has('insight_count') || has('company_count'))) return 'canny-ideas'
  if (has('requester_count') || has('board_name', 'upvote_count')) return 'featurebase'
  if (has('id', 'title', 'body') && (has('author_email') || has('author_name')))
    return 'intermediate'
  return null
}
export function detectFeedback(tables: Table[]) {
  const kinds = new Set(
    tables
      .filter((t) => family(t) === 'posts')
      .map(guess)
      .filter(Boolean)
  )
  if (kinds.size > 1)
    usage('The selection contains different export formats. Select one provider at a time.')
  return [...kinds][0] ?? (tables.some((t) => /\.jsonl?$|\.ndjson$/i.test(t.file)) ? 'json' : 'csv')
}

// These labels have different meanings across vendors. Keep them scoped
// to the originating export, and always honor a user's explicit choices.
function labels(type: string, table: Table, field: string, keys: string[]) {
  if (type === 'featurebase') {
    if (field === 'content') return [...keys, 'post_content']
    if (field === 'author_email') return [...keys, 'author_s_email']
  }
  if (type === 'uservoice') {
    if (field === 'status') return [...keys, 'public_status_name']
    if (field === 'created_at') return [...keys, 'created_timestamp']
    if (field === 'author_email') return [...keys, 'idea_creator_email_address']
  }
  if (type === 'productboard' && table.keys.includes('note_title')) {
    // A source_id identifies a third-party source. Several notes can share
    // one. The creator and owner can be employees recording a user's feedback.
    if (field === 'source_id') return table.keys.includes('uuid') ? ['uuid'] : ['id', 'note_id']
    if (field === 'author_name') return ['user_name', 'author_name']
    if (field === 'author_email') return ['user_email', 'author_email']
  }
  return keys
}

export function columns(scan: Scan, t: Table, map: Mapping | undefined, used: Set<string>) {
  const byName = new Map<string, string>()
  const names = t.headers.map(columnKey)
  // Older maps can select a hidden heading by its normalized name (e.g.
  // a line break replaced by a space). An exact reference takes priority.
  const keys = new Map<string, string>()
  names.forEach((name, i) => {
    const exact = name.startsWith('@') && map && Object.hasOwn(map.columns, name)
    keys.set(exact ? name : t.keys[i]!, t.keys[i]!)
  })
  for (const [original, field] of Object.entries(map?.columns ?? {})) {
    const key = keys.get(original.startsWith('@') ? original : normalize(original))
    if (!key) continue
    used.add(original)
    // Two source files can spell the same heading differently.
    if (byName.get(key) === field) continue
    if (byName.has(key)) usage('Conflicting mappings select the same column.')
    if (field !== 'ignore' && Array.from(byName.values()).includes(field))
      usage('Several columns map to one field. Mark the unwanted columns as ignore.')
    byName.set(key, field)
  }
  const targets = new Map<string, string>()
  for (const [key, field] of byName) if (field !== 'ignore') targets.set(field, key)
  for (const [field, keys] of Object.entries(aliases)) {
    if (targets.has(field)) continue
    const candidates = labels(scan.type, t, field, keys).filter(
      (k) => t.keys.includes(k) && !byName.has(k)
    )
    if (
      scan.type === 'canny' &&
      field === 'vote_count' &&
      t.keys.includes('score') &&
      !byName.has('score')
    )
      candidates.push('score')
    if (
      scan.type === 'productboard' &&
      field === 'title' &&
      t.keys.includes('name') &&
      !byName.has('name')
    )
      candidates.push('name')
    if (field === 'source_id' && !candidates.length && scan.type !== 'productboard') {
      for (const name of ['post_url', 'idea_url', 'request_url', 'suggestion_url']) {
        if (t.keys.includes(name) && !byName.has(name)) candidates.push(name)
      }
      if (scan.type === 'uservoice' && t.keys.includes('portal_url') && !byName.has('portal_url'))
        candidates.push('portal_url')
    }
    if (
      candidates.length > 1 &&
      field === 'source_id' &&
      candidates.includes('idea_id') &&
      scan.type === 'uservoice'
    ) {
      targets.set(field, 'idea_id')
      continue
    }
    if (candidates.length > 1)
      scan.issue(
        'error',
        'ambiguous_column',
        'Several columns could supply this field. Choose one explicitly in the map.',
        { file: t.file, field }
      )
    if (candidates.length) targets.set(field, candidates[0]!)
  }
  if (!targets.has('title'))
    scan.issue('error', 'missing_title_column', 'Map a title column before continuing.', {
      file: t.file,
    })
  for (const [field, key] of targets) scan.mappings[names[t.keys.indexOf(key)]!] = field
  for (const [key, field] of byName)
    if (field === 'ignore') scan.mappings[names[t.keys.indexOf(key)]!] = 'ignore'
  const selected = new Set(targets.values())
  let unknown = 0
  let hidden = false
  t.keys.forEach((key, i) => {
    if (!selected.has(key) && !byName.has(key)) {
      unknown++
      if (names[i]!.startsWith('@')) hidden = true
      scan.mappings[names[i]!] = 'ignore'
    }
  })
  if (unknown) {
    scan.count('unmappedColumns', unknown)
    scan.issue(
      'warning',
      'unmapped_columns',
      hidden
        ? 'Review the mapping. Each @column key shows the column number and a fingerprint of its hidden heading. Check the original export before choosing a field or ignore.'
        : 'Some source fields have no post destination. Review the mapping before transfer.',
      { file: t.file }
    )
  }
  return (row: Cells, field: string) => {
    const key = targets.get(field)
    return key ? row[key] || '' : ''
  }
}
