/**
 * CLI: clear the magic-link and password sign-in rate-limit buckets.
 *
 * Repeated e2e runs from one machine hit the per-IP magic-link limiter
 * (keys `signin:magiclink:*`) and the per-address password limiter (keys
 * `signin:credential:*`), which then refuse the sign-in and fail every spec
 * that authenticates a portal user. Run this before specs that sign in.
 *
 * The buckets are rows in `rate_bucket`, keyed by the same logical name the
 * limiter uses (`auth/signin-rate-limit.ts`), so the prefix match below is the
 * direct successor of the key scan this used to do over the wire.
 *
 * Usage: bun clear-signin-rate-limit.ts
 */
import { openDb } from './_lib'

const sql = openDb()

try {
  const rows = await sql`
    DELETE FROM rate_bucket
    WHERE key LIKE 'signin:magiclink:%' OR key LIKE 'signin:credential:%'
    RETURNING key`
  console.log(JSON.stringify({ deleted: rows.length }))
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
} finally {
  await sql.end()
}
