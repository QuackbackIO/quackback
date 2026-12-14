import { useEffect, useRef, useState } from 'react'

/** How long the page waits for a resume to reach the billing state before offering Resume again. */
export const RESUME_SETTLE_MS = 30_000
/** How long the last read may take; a read that never answers counts as unconfirmed. */
export const RESUME_CONFIRM_GRACE_MS = 10_000

/** What the billing overview says about the plan's end: still set, cleared, or not readable. */
export type ResumeState = 'ending' | 'cleared' | 'unknown'

export function resumeState(
  overview: { cancellationAt: string | null } | null | undefined
): ResumeState {
  if (!overview) return 'unknown'
  return overview.cancellationAt ? 'ending' : 'cleared'
}

/**
 * Whether a resume that just returned is still settling. Resume stays hidden
 * until the overview shows the end date cleared, so it is never offered for a
 * plan that is already kept. While that is outstanding, {@link RESUME_SETTLE_MS}
 * later `confirm` reads the billing state once more, for at most
 * {@link RESUME_CONFIRM_GRACE_MS}. If the end date is still set, or the state
 * cannot be read, the resume is `unconfirmed` and Resume shows again. Once
 * the end date has cleared, the resume is confirmed for good: a later cancel
 * is a new end, so Resume shows for it straight away.
 */
export function useResumeSettling(
  returned: boolean,
  state: ResumeState,
  confirm: () => Promise<unknown>
): { settling: boolean; unconfirmed: boolean } {
  const [timedOut, setTimedOut] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  if (returned && state === 'cleared' && !confirmed) setConfirmed(true)
  const confirmRef = useRef(confirm)
  confirmRef.current = confirm
  const outstanding = returned && !confirmed && state !== 'cleared'
  useEffect(() => {
    if (!outstanding || timedOut) return
    let live = true
    let grace: ReturnType<typeof setTimeout> | undefined
    const timer = setTimeout(() => {
      const bounded = new Promise<void>((resolve) => {
        grace = setTimeout(resolve, RESUME_CONFIRM_GRACE_MS)
      })
      void Promise.race([confirmRef.current().catch(() => undefined), bounded]).then(() => {
        if (live) setTimedOut(true)
      })
    }, RESUME_SETTLE_MS)
    return () => {
      live = false
      clearTimeout(timer)
      if (grace) clearTimeout(grace)
    }
  }, [outstanding, timedOut])
  return { settling: outstanding && !timedOut, unconfirmed: outstanding && timedOut }
}
