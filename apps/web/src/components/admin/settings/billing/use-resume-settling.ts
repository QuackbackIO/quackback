import { useEffect, useState } from 'react'

/** How long the page waits for a resume to reach the billing state before offering Resume again. */
export const RESUME_SETTLE_MS = 30_000

/**
 * Whether a resume that just returned is still settling: the plan's end date
 * has not cleared yet. Resume stays hidden meanwhile, so it is never offered
 * for a plan that is already kept. After {@link RESUME_SETTLE_MS} with the end
 * still set, the plan really is still ending and Resume shows again.
 */
export function useResumeSettling(returned: boolean, cancellationAt: string | null): boolean {
  const [timedOut, setTimedOut] = useState(false)
  useEffect(() => {
    if (!returned) return
    const timer = setTimeout(() => setTimedOut(true), RESUME_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [returned])
  return returned && !timedOut && cancellationAt != null
}
