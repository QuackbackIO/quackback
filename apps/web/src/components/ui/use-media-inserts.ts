import { useCallback, useEffect, useRef } from 'react'

// A paste can start several uploads. The draft is complete only when the
// last one has either inserted its node or failed, including image sizing.
export function useMediaInserts(onPendingChange?: (pending: boolean) => void) {
  const count = useRef(0)
  const notify = useRef(onPendingChange)
  useEffect(() => {
    notify.current = onPendingChange
    if (count.current) onPendingChange?.(true)
    return () => {
      notify.current = undefined
      if (count.current) onPendingChange?.(false)
    }
  }, [onPendingChange])

  return useCallback(() => {
    if (++count.current === 1) notify.current?.(true)
    return () => {
      if (--count.current === 0) notify.current?.(false)
    }
  }, [])
}
