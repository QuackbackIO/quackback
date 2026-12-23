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

/** Reapplying a handoff policy can keep the same unanswered question.
 * Its scheduled warnings belong to the original clock. */
export function warningAppliedAt(
  clock: string,
  stamp: { appliedAt: string; nextResponseWarningOrigin?: string | null }
) {
  return clock === 'next_response'
    ? (stamp.nextResponseWarningOrigin ?? stamp.appliedAt)
    : stamp.appliedAt
}
