import { sql } from 'drizzle-orm'

// A writer can start its transaction before the previous writer gets to
// the insert. Take the time of the statement after locking the thread.
export const messageCreatedAt = sql`statement_timestamp()`
