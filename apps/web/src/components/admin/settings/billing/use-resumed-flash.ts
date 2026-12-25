import { useCallback, useEffect, useState } from 'react'

/**
 * The resumed notice after a return to Plan & billing. The search param is
 * cleared at once, so it never outlives the return: a later cancel shows
 * Resume again. The notice stays in state until it is dismissed; `returned`
 * stays set after a dismiss, so the page still waits for the new billing state.
 */
export function useResumedFlash(
  checkout: string | undefined,
  clearSearch: () => void
): { resumed: boolean; returned: boolean; dismiss: () => void } {
  const [resumed, setResumed] = useState(checkout === 'resumed')
  const [returned, setReturned] = useState(checkout === 'resumed')
  useEffect(() => {
    if (checkout !== 'resumed') return
    setResumed(true)
    setReturned(true)
    clearSearch()
  }, [checkout, clearSearch])
  const dismiss = useCallback(() => setResumed(false), [])
  return { resumed, returned, dismiss }
}
