/**
 * One source's confirmation of one monitor, held in the prober's memory.
 *
 * A failed check is retried immediately up to `CHECK_RETRIES` times on a
 * fresh connection before it counts. Down needs `DOWN_AFTER_FAILURES` failed
 * checks in a row and Up needs `UP_AFTER_PASSES` passes in a row. The
 * verdict starts unknown on every claim, so the first confirmed Up or Down
 * after a claim is written, which re-asserts the source's verdict.
 *
 * `applyCheck` only counts. The verdict moves through `commitVerdict`, which
 * the caller runs once `recordSourceVerdict` has committed the flip, so a
 * failed write asks for the same flip again on the next check.
 */

export const CHECK_RETRIES = 2
export const DOWN_AFTER_FAILURES = 2
export const UP_AFTER_PASSES = 2

export interface SourceThresholdState {
  /** The verdict this source last wrote; null until its first write after a claim. */
  verdict: 'up' | 'down' | null
  failures: number
  passes: number
  /** When the current failing run's first check started (epoch ms). */
  firstFailedAt: number | null
}

export function initialThresholdState(): SourceThresholdState {
  return { verdict: null, failures: 0, passes: 0, firstFailedAt: null }
}

/**
 * Count one check (after its retries) and say whether the source's verdict
 * should flip. Never mutates `state`.
 */
export function applyCheck(
  state: SourceThresholdState,
  passed: boolean,
  startedAt: number
): { state: SourceThresholdState; flip: 'up' | 'down' | null } {
  if (passed) {
    const next = { ...state, passes: state.passes + 1, failures: 0, firstFailedAt: null }
    const flip = next.passes >= UP_AFTER_PASSES && state.verdict !== 'up' ? 'up' : null
    return { state: next, flip }
  }
  const next = {
    ...state,
    failures: state.failures + 1,
    passes: 0,
    firstFailedAt: state.firstFailedAt ?? startedAt,
  }
  const flip = next.failures >= DOWN_AFTER_FAILURES && state.verdict !== 'down' ? 'down' : null
  return { state: next, flip }
}

/**
 * One check: the first attempt, then up to `CHECK_RETRIES` immediate retries
 * while it fails. Null when `keepGoing` turns false before an attempt.
 */
export async function probeWithRetries<R extends { outcome: string }>(
  attempt: () => Promise<R>,
  keepGoing: () => boolean = () => true
): Promise<R | null> {
  let result: R | null = null
  for (let i = 0; i <= CHECK_RETRIES; i++) {
    if (!keepGoing()) return null
    result = await attempt()
    if (result.outcome !== 'down') break
  }
  return result
}

/** The flip committed: the source's verdict is now `verdict`. */
export function commitVerdict(
  state: SourceThresholdState,
  verdict: 'up' | 'down'
): SourceThresholdState {
  return { ...state, verdict }
}
