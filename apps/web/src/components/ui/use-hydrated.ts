import { useSyncExternalStore } from 'react'

const subscribe = () => () => {}

/**
 * False on the server and in the render that hydrates, true afterwards and in
 * anything that mounts later. The router exports the same hook; this copy
 * keeps shared primitives free of the router, which many tests mock wholesale.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false
  )
}
