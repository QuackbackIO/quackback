import { digest, readJson } from '../files'
import { isId } from '../api/types'
import { object, usage } from '../result'
import type { Mapping, Scan } from './report'

const destinations = {
  targetBoardId: ['board', 'boards'],
  targetCategoryId: ['kb_category', 'categories'],
  authorId: ['principal', 'members'],
} as const

export function destinationId(map: Mapping, field: keyof typeof destinations) {
  const [prefix, resource] = destinations[field]
  const id = map[field]
  if (!isId(id, prefix))
    usage(
      (flag) =>
        `Run quackback ${resource} list${flag} and set ${field} to a full ${prefix}_… ID in the mapping.`
    )
  return id
}

export const fields = [
  'source_id',
  'title',
  'content',
  'status',
  'board',
  'tags',
  'author_name',
  'author_email',
  'vote_count',
  'created_at',
  'ignore',
]
export const normalize = (s: string) =>
  s
    .trim()
    .replace(/([a-z\d])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '')
const badKey = (s: string) =>
  ['__proto__', 'constructor', 'prototype'].includes(s) || /[\0-\x1f]/.test(s)
function safeHeader(value: string) {
  return (
    value.length <= 100 &&
    !badKey(value) &&
    !/@|(?:password|secret|api.key|access.token)|\bqb_[\w-]{8}/i.test(value)
  )
}
// Existing mapping names cannot contain @. Bind a hidden column to both
// its position and its exact header, even in a folder of similar tables.
export function columnKey(header: string, index: number) {
  return safeHeader(header) ? header : `@column:${index + 1}:${digest(header).slice(0, 16)}`
}

export function labelKey(kind: 'status' | 'board', label: string) {
  return safeHeader(label) ? label : `@${kind}:${digest(label).slice(0, 16)}`
}

const references: Record<string, RegExp> = {
  columns: /^@column:[1-9]\d{0,2}:[0-9a-f]{16}$/,
  statuses: /^@status:[0-9a-f]{16}$/,
  boards: /^@board:[0-9a-f]{16}$/,
}
export async function readMapping(file?: string): Promise<Mapping | undefined> {
  if (!file) return
  const value = await readJson(file)
  if (
    !object(value) ||
    value.version !== 1 ||
    !object(value.columns) ||
    typeof value.source !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,127}$/.test(value.source)
  )
    usage('Expected a version 1 mapping with source and columns. Generate one using --write-map.')
  const known = [
    'source',
    'version',
    'columns',
    'statuses',
    'boards',
    'targetBoardId',
    'targetCategoryId',
    'authorId',
    'votes',
    'visibility',
  ]
  if (Object.keys(value).some((k) => !known.includes(k)))
    usage('The mapping contains unknown options.')
  for (const key of ['columns', 'statuses', 'boards']) {
    const record = value[key]
    if (record === undefined) continue
    if (
      !object(record) ||
      Object.entries(record).some(
        ([k, v]) =>
          (!safeHeader(k) && !references[key]!.test(k)) ||
          !k.trim() ||
          typeof v !== 'string' ||
          v.length > 200 ||
          badKey(v)
      )
    )
      usage('Expected a mapping of source labels to text values.')
  }
  for (const field of Object.values(value.columns)) {
    if (typeof field !== 'string' || !fields.includes(field))
      usage('Unknown destination field. Use one of ' + fields.join(', ') + '.')
  }
  for (const key of ['targetBoardId', 'targetCategoryId', 'authorId'])
    if (value[key] != null && typeof value[key] !== 'string')
      usage('Mapping target IDs must be strings.')
  if (
    value.votes !== undefined &&
    (typeof value.votes !== 'string' ||
      !['none', 'counts_only', 'individual'].includes(value.votes))
  )
    usage('Invalid vote mapping.')
  if (
    value.visibility !== undefined &&
    value.visibility !== 'private' &&
    value.visibility !== 'public'
  )
    usage('Invalid visibility. Choose private or public.')
  return value as unknown as Mapping
}
export function template(scan: Scan, map?: Mapping, includeLabels = false): Mapping {
  const result: Mapping = {
    version: 1,
    source: map?.source ?? scan.type + ':replace-me',
    columns: scan.mappings,
  }
  if (scan.unit === 'articles') {
    result.targetCategoryId = map?.targetCategoryId ?? null
    result.authorId = map?.authorId ?? null
  } else {
    result.targetBoardId = map?.targetBoardId ?? null
    result.visibility = map?.visibility ?? 'private'
    result.statuses = { ...map?.statuses }
    result.boards = { ...map?.boards }
    if (includeLabels) {
      for (const status of scan.statuses) {
        const key = labelKey('status', status)
        if (!Object.hasOwn(result.statuses, key))
          result.statuses[key] = key === status ? status : ''
      }
      if (scan.boards.size > 1 || Object.keys(result.boards).length) {
        for (const board of scan.boards) {
          const key = labelKey('board', board)
          if (!Object.hasOwn(result.boards, key)) result.boards[key] = ''
        }
      }
    }
    // Preserve zero and keep the same choice after the user repairs invalid totals.
    // Voter rows never supply a post total.
    result.votes =
      map?.votes ??
      (scan.inventory.historicalVotes !== undefined || scan.counts.invalid_votes
        ? 'counts_only'
        : 'none')
  }
  if (map?.visibility) result.visibility = map.visibility
  return result
}
