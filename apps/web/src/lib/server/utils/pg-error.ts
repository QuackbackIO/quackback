/**
 * True when `err` carries the given Postgres SQLSTATE. Drizzle wraps the
 * driver error and exposes the pg fields on `cause`, so both the bare driver
 * error and a wrapped one resolve true.
 */
export function hasPgErrorCode(err: unknown, code: string): boolean {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null | undefined
  return e?.code === code || e?.cause?.code === code
}

/** Predicate for a Postgres unique-violation (SQLSTATE 23505). */
export function isUniqueViolation(err: unknown): boolean {
  return hasPgErrorCode(err, '23505')
}

/** Predicate for a transaction Postgres aborted to break a deadlock (SQLSTATE 40P01). */
export function isDeadlock(err: unknown): boolean {
  return hasPgErrorCode(err, '40P01')
}

/**
 * Run a write, and run it again when Postgres aborts it to break a deadlock.
 * Pass the whole transaction (`() => db.transaction(...)`), never a step
 * inside one: an aborted transaction has rolled back, so only a fresh one can
 * retry. Everything in `write` must be safe to run again, so work that
 * reaches outside the database (jobs, caches) stays after it.
 */
export async function retryOnDeadlock<T>(write: () => Promise<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await write()
    } catch (err) {
      if (!isDeadlock(err) || attempt >= attempts) throw err
      // A short random pause, so the two writes don't collide again in step.
      await new Promise((resolve) => setTimeout(resolve, 10 + Math.random() * 40))
    }
  }
}
