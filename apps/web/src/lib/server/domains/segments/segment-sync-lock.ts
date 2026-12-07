import { sql } from '@/lib/server/db'
import type { SegmentId } from '@quackback/ids'

/**
 * The advisory lock every producer of dynamic memberships for a segment takes.
 * Whoever rewrites the whole segment (a full evaluation, a delete) takes it
 * exclusively; a run for one person takes it shared (`segment-person.evaluation.ts`).
 */
export function segmentSyncLockKey(segmentId: SegmentId): ReturnType<typeof sql> {
  return sql`hashtextextended(${`segment-sync:${segmentId}`}, 0)`
}
