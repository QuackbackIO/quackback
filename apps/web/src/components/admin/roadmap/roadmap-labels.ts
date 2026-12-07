import type { IntlShape } from 'react-intl'
import type { RoadmapDateBucket } from '@/lib/shared/roadmap-config'

/**
 * A date roadmap column's name in the page language. The shared bucket
 * table names its columns in English for the server; the admin words them
 * from the bucket's id: a month ("2026-10"), a quarter ("2026-Q4"), a half
 * ("2026-H2") or the column with no ETA. An id of another shape keeps the
 * table's label.
 */
export function roadmapBucketLabel(
  bucket: Pick<RoadmapDateBucket, 'id' | 'label' | 'noEta'>,
  intl: IntlShape
): string {
  if (bucket.noEta) {
    return intl.formatMessage({ id: 'admin.roadmap.bucket.noEta', defaultMessage: 'No ETA' })
  }
  const month = /^(\d{4})-(\d{2})$/.exec(bucket.id)
  if (month) {
    return intl.formatDate(Date.UTC(Number(month[1]), Number(month[2]) - 1, 1), {
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    })
  }
  const period = /^(\d{4})-([QH])([1-4])$/.exec(bucket.id)
  if (period) {
    const values = { year: period[1], period: period[3] }
    return period[2] === 'Q'
      ? intl.formatMessage(
          { id: 'admin.roadmap.bucket.quarter', defaultMessage: 'Q{period} {year}' },
          values
        )
      : intl.formatMessage(
          { id: 'admin.roadmap.bucket.half', defaultMessage: 'H{period} {year}' },
          values
        )
  }
  return bucket.label
}
