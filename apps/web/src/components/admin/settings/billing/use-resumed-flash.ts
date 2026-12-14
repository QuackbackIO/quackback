import { useEffect, useState } from 'react'

/**
 * The resumed notice after a return to Plan & billing. The search param is
 * cleared at once, so it never outlives the return: a later cancel shows
 * Resume again. The notice itself stays in state until it is dismissed.
 */
export function useResumedFlash(
  checkout: string | undefined,
  clearSearch: () => void
): { resumed: boolean; dismiss: () => void } {
  const [resumed, setResumed] = useState(checkout === 'resumed')
  useEffect(() => {
    if (checkout !== 'resumed') return
    setResumed(true)
    clearSearch()
  }, [checkout, clearSearch])
  return { resumed, dismiss: () => setResumed(false) }
}
