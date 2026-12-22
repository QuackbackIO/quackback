import { db, segments, and, inArray, isNull } from '@/lib/server/db'
import type { SegmentId, ChangelogCategoryId } from '@quackback/ids'
import { ValidationError } from '@/lib/shared/errors'
import { listChangelogCategories } from '../changelog/changelog-category.service'
import { parseTypeId, parseTypeIdArray } from './validation'
export const label = (id: string) =>
  parseTypeId<ChangelogCategoryId>(id, 'changelog_category', 'label ID')
export async function activeSegments(values?: string[]) {
  const ids = parseTypeIdArray<SegmentId>(values, 'segment', 'segment IDs')
  if (!ids?.length) return ids
  const rows = await db
    .select({ id: segments.id })
    .from(segments)
    .where(and(inArray(segments.id, ids), isNull(segments.deletedAt)))
  if (rows.length !== ids.length)
    throw new ValidationError(
      'VALIDATION_ERROR',
      'Choose distinct active segments from this workspace'
    )
  return ids
}
export async function labelIds(values?: string[]) {
  if (!values?.length) return values as ChangelogCategoryId[] | undefined
  const ids = values.map(label)
  const available = new Set((await listChangelogCategories()).map((row) => row.id))
  if (new Set(ids).size !== ids.length || ids.some((id) => !available.has(id)))
    throw new ValidationError('VALIDATION_ERROR', 'Choose distinct existing changelog labels')
  return ids
}

export async function releaseTargeting(input: {
  categoryIds?: string[]
  segmentIds?: string[]
  notify?: boolean
  featuredImageUrl?: string | null
}) {
  return {
    ...(input.categoryIds === undefined ? {} : { categoryIds: await labelIds(input.categoryIds) }),
    ...(input.segmentIds === undefined
      ? {}
      : { segmentIds: await activeSegments(input.segmentIds) }),
    ...(input.notify === undefined ? {} : { notify: input.notify }),
    ...(input.featuredImageUrl === undefined ? {} : { featuredImageUrl: input.featuredImageUrl }),
  }
}
