import { useRef } from 'react'

/**
 * Save a choice the moment it is picked, last pick wins. The control never
 * locks: a pick shows at once, saves run one at a time, and a pick made while
 * one runs waits for it, with only the newest waiting pick sent. If a save
 * fails while it is still the newest pick, the control goes back to the last
 * saved value (the mutation's own toast says what went wrong).
 *
 * `show` puts a value on screen; `persist` saves it and throws on failure.
 */
export function useLatestSave<T>(
  saved: T,
  show: (value: T) => void,
  persist: (value: T) => Promise<void>
): (next: T) => void {
  const savedRef = useRef(saved)
  const latestRef = useRef(0)
  const queueRef = useRef<Promise<void>>(Promise.resolve())
  // Read at run time, so a save waiting in the queue uses the latest props.
  const showRef = useRef(show)
  const persistRef = useRef(persist)
  showRef.current = show
  persistRef.current = persist

  return (next: T) => {
    const id = ++latestRef.current
    showRef.current(next)
    queueRef.current = queueRef.current.then(async () => {
      // A newer pick is queued behind this one: it alone is sent.
      if (id !== latestRef.current) return
      try {
        await persistRef.current(next)
        savedRef.current = next
      } catch {
        if (id === latestRef.current) showRef.current(savedRef.current)
      }
    })
  }
}
