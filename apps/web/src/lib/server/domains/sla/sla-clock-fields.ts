// The breach reporter, warning scan and final workflow check must agree
// on the current cycle, its deadline and the response that settles it.
export const SLA_CLOCKS = [
  {
    reportKind: 'first_response_breached',
    clock: 'first_response',
    dueField: 'firstResponseDueAt',
    settledField: 'firstResponseAt',
    breachedField: 'firstResponseBreachedAt',
    warningMarkerField: 'firstResponseWarningFiredAt',
    breachMarkerField: 'firstResponseBreachTriggerFiredAt',
  },
  {
    reportKind: 'next_response_breached',
    clock: 'next_response',
    dueField: 'nextResponseDueAt',
    settledField: 'nextResponseAt',
    breachedField: 'nextResponseBreachedAt',
    warningMarkerField: 'nextResponseWarningFiredAt',
    breachMarkerField: 'nextResponseBreachTriggerFiredAt',
  },
  {
    reportKind: 'resolution_breached',
    clock: 'resolution',
    dueField: 'timeToCloseDueAt',
    settledField: 'resolvedAt',
    breachedField: 'resolutionBreachedAt',
    warningMarkerField: 'resolutionWarningFiredAt',
    breachMarkerField: 'resolutionBreachTriggerFiredAt',
  },
] as const

// A continuing warning belongs to the original clock. Other SLA writes
// still use the latest application as their concurrency check.
export function warningAppliedAt(
  clock: string,
  stamp: {
    appliedAt: string
    firstResponseWarningOrigin?: string | null
    nextResponseWarningOrigin?: string | null
    resolutionWarningOrigin?: string | null
  }
) {
  if (clock === 'first_response') return stamp.firstResponseWarningOrigin ?? stamp.appliedAt
  if (clock === 'next_response') return stamp.nextResponseWarningOrigin ?? stamp.appliedAt
  if (clock === 'resolution') return stamp.resolutionWarningOrigin ?? stamp.appliedAt
  return stamp.appliedAt
}
