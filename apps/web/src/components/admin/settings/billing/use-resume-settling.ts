import { useEffect, useRef, useState } from 'react'

/** How long the page waits for a resume to reach the billing state before offering Resume again. */
export const RESUME_SETTLE_MS = 30_000

/**
 * Whether a resume that just returned is still settling: the plan's end date
 * has not cleared yet. Resume stays hidden meanwhile, so it is never offered
 * for a plan that is already kept. When {@link RESUME_SETTLE_MS} runs out,
 * `confirm` reads the billing state once more; if the end date is still set
 * after that, the resume is `unconfirmed` and Resume shows again.
 */
export function useResumeSettling(
  returned: boolean,
  cancellationAt: string | null,
  confirm: () => Promise<unknown>
): { settling: boolean; unconfirmed: boolean } {
  const [timedOut, setTimedOut] = useState(false)
  const confirmRef = useRef(confirm)
  confirmRef.current = confirm
  useEffect(() => {
    if (!returned) return
    let live = true
    const timer = setTimeout(() => {
      void confirmRef
        .current()
        .catch(() => undefined)
        .then(() => {
          if (live) setTimedOut(true)
        })
    }, RESUME_SETTLE_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [returned])
  const ending = returned && cancellationAt != null
  return { settling: ending && !timedOut, unconfirmed: ending && timedOut }
}
