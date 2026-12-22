import {
  upsertSegmentEvaluationSchedule,
  removeSegmentEvaluationSchedule,
} from '@/lib/server/events/segment-scheduler'
import type { Segment } from './segment.types'
import { logger } from '@/lib/server/logger'

// The change has already committed when the scheduler runs. Report
// failure separately so callers do not repeat the creation.
export async function syncSegmentSchedule(segment: Segment) {
  try {
    if (segment.type === 'dynamic' && segment.evaluationSchedule?.enabled)
      await upsertSegmentEvaluationSchedule(segment.id, segment.evaluationSchedule)
    else await removeSegmentEvaluationSchedule(segment.id)
    return true
  } catch (err) {
    logger.error({ err, segment_id: segment.id }, 'failed to update segment schedule')
    return false
  }
}
