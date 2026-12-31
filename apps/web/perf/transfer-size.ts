// Transfer budgets can fall between tenths of a KB after tolerance. Compare
// the exact measurement so rounding cannot hide or invent an overage.
export const kb = (bytes: number) => bytes / 1024

// Write the smallest tenth that covers the measurement. An identical run
// must fit its new ceiling even when the metric has no tolerance.
export const budgetValue = (metric: string, value: number) =>
  metric.endsWith('KB') ? Math.ceil(value * 10) / 10 : value

interface RepeatedMeasurement {
  peak: number
  tolerance: number | undefined
}

// The first sample is kept in the results file. Check and report the
// maximum so the order of the repeats cannot change a pass into a failure.
export const checkedValue = (first: number, varied?: RepeatedMeasurement) => varied?.peak ?? first

// Use the same rule for the lower-ceiling suggestion and --update. A
// fluctuating metric is updated at its peak, or skipped without a tolerance.
export function updateTarget(metric: string, value: number, varied?: RepeatedMeasurement) {
  if (varied && varied.tolerance === undefined) return null
  return budgetValue(metric, checkedValue(value, varied))
}

export function budgetVerdict(
  metric: string,
  value: number,
  ceiling: number,
  allowed: number,
  varied?: RepeatedMeasurement
) {
  if (checkedValue(value, varied) > allowed) return 'over'
  const target = updateTarget(metric, value, varied)
  return target !== null && target < ceiling ? 'under' : 'at'
}
