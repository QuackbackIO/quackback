import type { z } from 'zod'
import type { UserTagId, PrincipalId } from '@quackback/ids'
import {
  db,
  segments,
  userSegments,
  userTags,
  eq,
  and,
  isNull,
  gt,
  asc,
  principal,
} from '@/lib/server/db'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import { notTestPrincipal } from '@/lib/server/test-data'
import { isValidSegmentSlug } from '@/lib/shared/schemas/segments'
import { getAttributeValueSuggestions } from '../segments/segment-attribute-values'
import {
  listSegments,
  createSegment,
  updateSegment,
  deleteSegment,
  getUserSegments,
} from '../segments/segment.service'
import { syncSegmentSchedule } from '../segments/segment-schedule'
import { evaluateDynamicSegment } from '../segments/segment.evaluation'
import type { CreateSegmentInput, UpdateSegmentInput } from '../segments/segment.types'
import * as tags from '../users/user-tags.service'
import { mergeLeadIntoUser } from '../users/user.merge'
import { block, unblock, getBlockStatus } from '../principals/blocking'
import { apiKeyAuditActor, type ApiAuthContext } from './auth'
import { parseTypeId } from './validation'
import { parseCursor, parseLimit } from './request'
import { person } from './person'
import {
  valueQuery,
  type assignTag,
  type mergeLead,
  type segmentCreate,
  type segmentPatch,
} from './audience-contract'

export { listSegments } from '../segments/segment.service'
export { evaluateAllDynamicSegments } from '../segments/segment.evaluation'
export { listUserTags } from '../users/user-tags.service'

const missing = () => new NotFoundError('SEGMENT_NOT_FOUND', 'Segment not found')
function validateSlug(slug: string) {
  if (!isValidSegmentSlug(slug)) throw new ValidationError('INVALID_SLUG', 'Invalid segment slug')
}
async function segment(slug: string) {
  validateSlug(slug)
  const row = await db.query.segments.findFirst({
    where: and(eq(segments.slug, slug), isNull(segments.deletedAt)),
    columns: { id: true, type: true },
  })
  if (!row) throw missing()
  return row
}
export async function get(slug: string) {
  validateSlug(slug)
  const row = (await listSegments()).find((s) => s.slug === slug)
  if (!row) throw missing()
  return row
}

export async function create(
  auth: ApiAuthContext,
  input: z.infer<typeof segmentCreate>,
  headers: Headers
) {
  if (input.type === 'manual' && (input.rules || input.evaluationSchedule))
    throw new ValidationError('SEGMENT_TYPE_ERROR', 'Rules and schedules require a dynamic segment')
  const row = await createSegment(input as CreateSegmentInput, apiKeyAuditActor(auth), headers)
  const scheduleSynced = row.evaluationSchedule?.enabled ? await syncSegmentSchedule(row) : true
  return { ...row, scheduleSynced }
}
export async function update(
  auth: ApiAuthContext,
  slug: string,
  input: z.infer<typeof segmentPatch>,
  headers: Headers
) {
  const existing = await segment(slug)
  if (existing.type === 'manual' && (input.rules || input.evaluationSchedule))
    throw new ValidationError('SEGMENT_TYPE_ERROR', 'Rules and schedules require a dynamic segment')
  const row = await updateSegment(
    existing.id,
    input as UpdateSegmentInput,
    apiKeyAuditActor(auth),
    headers
  )
  const scheduleSynced =
    input.evaluationSchedule !== undefined ? await syncSegmentSchedule(row) : true
  return { ...row, scheduleSynced }
}
export async function remove(auth: ApiAuthContext, slug: string, headers: Headers) {
  const { id } = await segment(slug)
  await deleteSegment(id, apiKeyAuditActor(auth), headers)
  return { id, deleted: true }
}

export async function evaluate(slug: string) {
  return evaluateDynamicSegment((await segment(slug)).id)
}
export async function members(slug: string, url: URL) {
  const { id } = await segment(slug)
  const limit = parseLimit(url)
  const token = parseCursor(url)
  const cursor = token ? parseTypeId<PrincipalId>(token, 'principal', 'member cursor') : undefined
  const rows = await db
    .select({
      id: userSegments.principalId,
      source: userSegments.addedBy,
      addedAt: userSegments.addedAt,
    })
    .from(userSegments)
    .innerJoin(principal, eq(userSegments.principalId, principal.id))
    .where(
      and(
        eq(userSegments.segmentId, id),
        cursor ? gt(userSegments.principalId, cursor) : undefined,
        notTestPrincipal(principal.id)
      )
    )
    .orderBy(asc(userSegments.principalId))
    .limit(limit + 1)
  const hasMore = rows.length > limit
  const data = rows.slice(0, limit)
  return { data, pagination: { hasMore, cursor: hasMore ? data.at(-1)!.id : null } }
}
export async function values(url: URL) {
  const params = valueQuery.safeParse({
    attribute: url.searchParams.get('attribute'),
    prefix: url.searchParams.get('prefix') ?? '',
    limit: parseLimit(url, { fallback: 20, max: 50 }),
  })
  if (!params.success)
    throw new ValidationError(
      'INVALID_QUERY',
      'Choose a supported attribute and an optional search prefix.'
    )
  const { attribute, prefix: query, limit } = params.data
  return { values: await getAttributeValueSuggestions(attribute, query, limit) }
}
export const userSegmentsForPerson = async (value: string) => getUserSegments(await person(value))
export const userTagsForPerson = async (value: string) =>
  tags.listTagsForPrincipal(await person(value))

async function tag(value: string) {
  const id = parseTypeId<UserTagId>(value, 'user_tag', 'user tag ID')
  const row = await db.query.userTags.findFirst({
    columns: { id: true },
    where: and(eq(userTags.id, id), isNull(userTags.deletedAt)),
  })
  if (!row) throw new NotFoundError('TAG_NOT_FOUND', 'User tag not found')
  return row.id
}
export async function addTag(value: string, input: z.infer<typeof assignTag>) {
  const principalId = await person(value)
  const tagId = input.userTagId
    ? await tag(input.userTagId)
    : (await tags.getOrCreateUserTag(input.name!)).id
  await tags.assignUserTag(principalId, tagId)
  return { principalId, tagId }
}
export async function untag(value: string, tagValue: string) {
  const principalId = await person(value),
    tagId = await tag(tagValue)
  await tags.removeUserTag(principalId, tagId)
  return { principalId, tagId }
}
export async function merge(value: string, input: z.infer<typeof mergeLead>) {
  const lead = await person(value)
  const target = await person(input.targetPrincipalId)
  await mergeLeadIntoUser(lead, target)
  return { id: target, merged: lead }
}
export const blockStatus = async (value: string) => getBlockStatus(await person(value))
export async function blockUser(auth: ApiAuthContext, value: string) {
  const id = await person(value)
  await block(id, auth.principalId)
  return { id, blocked: true }
}
export async function unblockUser(value: string) {
  const id = await person(value)
  await unblock(id)
  return { id, blocked: false }
}
