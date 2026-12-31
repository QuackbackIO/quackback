/** Translation work running now in this process, so others can wait for it. */
import { workspaceScopedKey } from '@/lib/server/workspaces/workspace-keyed'

const inFlight = new Map<string, Promise<unknown>>()

/** The work running for `key`, if any. */
export function running<T>(key: string): Promise<T> | undefined {
  return inFlight.get(workspaceScopedKey(key)) as Promise<T> | undefined
}

/** Holds `promise` as the work for `key` until it settles. */
export function hold<T>(key: string, promise: Promise<T>): Promise<T> {
  const scoped = workspaceScopedKey(key)
  inFlight.set(scoped, promise)
  const release = () => {
    if (inFlight.get(scoped) === promise) inFlight.delete(scoped)
  }
  promise.then(release, release)
  return promise
}

/** Waits for the work running for `key`, or starts it. */
export async function once<T>(key: string, work: () => Promise<T>): Promise<T> {
  return running<T>(key) ?? hold(key, work())
}
