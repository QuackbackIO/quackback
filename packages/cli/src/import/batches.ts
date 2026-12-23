import { createHash } from 'node:crypto'
import { Problem } from '../result'

const postsPerPlan = 500
const planMiB = 4

// Leave space for the workspace ID. No workspace connection is needed to
// calculate the same boundaries for inspect and plan.
export const inputBytes = planMiB * 1024 * 1024 - 128
export type Batch = {
  id: string
  number: number
  total: number
  firstRecord: number
  lastRecord: number
  records: number
}

export function feedbackBatches(sourceType: string, input: { records: unknown[] }): Batch[] {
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
    if (index - start === postsPerPlan || (used + 1 + bytes > available && index > start)) {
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
  return `Each plan accepts up to ${postsPerPlan} posts and ${planMiB} MiB of JSON. This export needs ${batches.length} plans.`
}

export function batchLabel(batch: Batch) {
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
