import { createHash } from 'node:crypto'
import { Problem } from '../result'

export const perPlan = 500
export const planMiB = 4

// Leave space for the workspace ID and the optional updateDrafts flag.
// Inspection can calculate the same boundaries offline for both commands.
export const inputBytes = planMiB * 1024 * 1024 - 128
type BatchInfo = {
  id: string
  number: number
  total: number
  records: number
}
type FeedbackBatch = BatchInfo & { firstRecord: number; lastRecord: number }
export type ArticleBatch = BatchInfo & { recordRanges: [number, number][]; reordered: boolean }
export type Batch = FeedbackBatch | ArticleBatch

// Source ordinals are one-based. The server only sees the selected records.
export function sourceRecords(batch: Batch) {
  if ('firstRecord' in batch)
    return Array.from({ length: batch.records }, (_, i) => batch.firstRecord + i)
  return batch.recordRanges.flatMap(([from, to]) =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i)
  )
}

export function feedbackBatches(
  sourceType: string,
  input: { records: unknown[] }
): FeedbackBatch[] {
  // The full export's exclusion counts are upper bounds for each batch.
  const envelope = JSON.stringify({ ...input, records: [] })
  const available = inputBytes - Buffer.byteLength(envelope)
  const fingerprint = createHash('sha256')
    .update('feedback-batches-v1')
    .update(sourceType)
    .update(envelope)
  const ends: number[] = []
  let start = 0
  let used = 0
  for (const [index, record] of input.records.entries()) {
    const json = JSON.stringify(record)
    fingerprint.update(json)
    const bytes = Buffer.byteLength(json)
    if (bytes > available)
      throw new Problem(
        'unsupported_selection',
        `A single feedback record exceeds the ${planMiB} MiB plan limit.`
      )
    if (index - start === perPlan || (used + 1 + bytes > available && index > start)) {
      ends.push(index)
      start = index
      used = 0
    }
    used += bytes + (index === start ? 0 : 1)
  }
  if (!ends.length) return []
  ends.push(input.records.length)
  // Invalidate every selector when the source, mapping, order or grouping
  // changes. This is a local reference, never a server credential.
  const key = fingerprint.update(JSON.stringify(ends)).digest('hex').slice(0, 20)
  return ends.map((end, i) => ({
    id: i + 1 + '-' + key,
    number: i + 1,
    total: ends.length,
    firstRecord: (ends[i - 1] ?? 0) + 1,
    lastRecord: end,
    records: end - (ends[i - 1] ?? 0),
  }))
}

export function batchSummary(batches: readonly Batch[]) {
  const first = batches[0]!
  const unit = 'recordRanges' in first ? 'articles' : 'posts'
  return (
    `Each plan accepts up to ${perPlan} ${unit} and ${planMiB} MiB of JSON. This export needs ${batches.length} plans.` +
    ('reordered' in first && first.reordered
      ? ' Keeping linked articles together can change the order of new drafts. Check the article numbers in each batch.'
      : '')
  )
}

export function batchLabel(batch: Batch) {
  if ('recordRanges' in batch) {
    const ranges = batch.recordRanges
      .slice(0, 4)
      .map(([start, end]) => (start === end ? String(start) : start + '–' + end))
    const extra =
      batch.recordRanges.length > 4
        ? ' … (' + batch.records + ' total, see --json for all ranges)'
        : ''
    return `Batch ${batch.number} of ${batch.total} · articles ${ranges.join(', ')}${extra}`
  }
  return (
    'Batch ' +
    batch.number +
    ' of ' +
    batch.total +
    ' · posts ' +
    batch.firstRecord +
    '–' +
    batch.lastRecord
  )
}
