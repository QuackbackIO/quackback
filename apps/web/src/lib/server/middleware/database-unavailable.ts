/**
 * Notes a request that failed because the database was briefly not there, so
 * the server entry can answer 503 with Retry-After in place of the framework's
 * 500 (see `lib/server/database-unavailable.ts`).
 *
 * It only watches: the error is rethrown unchanged and the response is never
 * touched, so the request boundary outside it logs the failure as before.
 *
 * The real module is behind a dynamic import, inside the server body, because `start.ts` is a client
 * entry as well as a server one, and the module reaches node:async_hooks.
 */
import { createMiddleware } from '@tanstack/react-start'

/** Framework-free so it can be unit tested. */
export async function noteDatabaseUnavailableOnFailure<T>(
  next: () => Promise<T>,
  note: (error: unknown) => unknown
): Promise<T> {
  try {
    return await next()
  } catch (error) {
    note(error)
    throw error
  }
}

export const databaseUnavailableMiddleware = createMiddleware().server(async ({ next }) => {
  const { noteIfDatabaseUnavailable } = await import('@/lib/server/database-unavailable')
  return noteDatabaseUnavailableOnFailure(() => Promise.resolve(next()), noteIfDatabaseUnavailable)
})
