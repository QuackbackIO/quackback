import { z } from 'zod'
import type { SegmentId, UserTagId } from '@quackback/ids'
import { ValidationError } from '@/lib/shared/errors'
import { parseDateParam } from './date-input'
import { parseTypeIdArray } from './validation'

const operators = z.enum(['gt', 'gte', 'lt', 'lte', 'eq'])
const attribute = z
  .strictObject({
    key: z.string().min(1).max(128),
    op: z.enum([
      'eq',
      'neq',
      'contains',
      'starts_with',
      'ends_with',
      'gt',
      'gte',
      'lt',
      'lte',
      'is_set',
      'is_not_set',
    ]),
    value: z.string().max(512).default(''),
  })
  .refine(
    ({ op, value }) =>
      !['gt', 'gte', 'lt', 'lte'].includes(op) || (!!value.trim() && Number.isFinite(Number(value)))
  )
const attributes = z.array(attribute).max(20)
const criteria = z.object({
  sort: z
    .enum([
      'newest',
      'oldest',
      'most_active',
      'last_active',
      'most_posts',
      'most_comments',
      'most_votes',
      'name',
    ])
    .default('newest'),
  lifecycle: z.enum(['users', 'leads']).default('users'),
  search: z.string().max(512).optional(),
  emailDomain: z
    .string()
    .regex(/^[a-zA-Z0-9.-]{1,253}$/)
    .optional(),
  verified: z.enum(['true', 'false']).optional(),
})
function invalid(name: string): never {
  throw new ValidationError('VALIDATION_ERROR', 'Invalid ' + name + ' filter')
}
function ids(value: string | null) {
  if (!value) return
  const list = value.split(',').filter(Boolean)
  if (list.length > 100) invalid('ID list (maximum 100)')
  return list
}
function count(url: URL, name: string) {
  const text = url.searchParams.get(name)
  if (text === null) return
  const [op, n, ...rest] = text.split(':')
  const parsed = operators.safeParse(op)
  if (!parsed.success || rest.length || !n || !/^\d{1,9}$/.test(n))
    invalid(name + ' (use e.g. gte:2)')
  return { op: parsed.data, value: Number(n) }
}
function custom(url: URL) {
  const json = url.searchParams.get('customAttrs')
  if (json === null) return
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    invalid('customAttrs')
  }
  const result = attributes.safeParse(raw)
  if (!result.success) invalid('customAttrs')
  return result.data
}
export function directoryFilters(url: URL) {
  const parsed = criteria.safeParse(Object.fromEntries(url.searchParams))
  if (!parsed.success) invalid(String(parsed.error.issues[0]?.path[0] ?? 'directory'))
  const { verified, ...rest } = parsed.data
  return {
    ...rest,
    verified: verified === undefined ? undefined : verified === 'true',
    dateFrom: parseDateParam(url, 'dateFrom'),
    dateTo: parseDateParam(url, 'dateTo'),
    postCount: count(url, 'postCount'),
    voteCount: count(url, 'voteCount'),
    commentCount: count(url, 'commentCount'),
    customAttrs: custom(url),
    segmentIds: parseTypeIdArray<SegmentId>(
      ids(url.searchParams.get('segmentIds')),
      'segment',
      'segment IDs'
    ),
    tagIds: parseTypeIdArray<UserTagId>(
      ids(url.searchParams.get('tagIds')),
      'user_tag',
      'user tag IDs'
    ),
  }
}
