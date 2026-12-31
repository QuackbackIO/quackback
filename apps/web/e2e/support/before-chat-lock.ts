// Bun preload for the isolated recovery server only. Stop a writer after BEGIN
// but before the parent lock, so another writer can still take the chat.
// The advisory lock is independent of all application tables.
import { db } from '@/lib/server/db'
import type { PreparedQueryConfig } from 'drizzle-orm/pg-core'

const url = process.env.DATABASE_URL
if (!url || process.env.E2E_HARNESS !== '1') throw new Error('Expected a support test database')
// Initialize the real lazy pool with this session implementation before
// the bundled server first resolves its database proxy.
const session: typeof import('drizzle-orm/postgres-js').PostgresJsSession.prototype =
  Object.getPrototypeOf(Reflect.get(db, 'session'))

const prepare = session.prepareQuery
session.prepareQuery = function <T extends PreparedQueryConfig>(
  ...args: Parameters<typeof prepare>
) {
  const prepared = (prepare<T>).apply(this, args)
  const [{ params }, fields, , , , operation] = args
  // Message writers load the whole chat. A rating reads just the score
  // and status. Identify the projection without depending on column order.
  const chat =
    operation?.type === 'select' &&
    operation.tables.includes('conversations') &&
    fields?.some(({ path }) => path.includes('lastMessagePreview'))
  if ('savepoint' in this.client && chat) {
    const id = params.find((value) => typeof value === 'string' && /^[a-f0-9-]{36}$/i.test(value))
    if (!id) return prepared
    const execute = prepared.execute.bind(prepared)
    prepared.execute = async (...values) => {
      // A handoff reads the full chat again after writing its involvement.
      // Only hold the first lock of the competing message transaction.
      await this.client`select pg_advisory_xact_lock_shared(2419, hashtext(${String(id)}))
        where pg_current_xact_id_if_assigned() is null`
      return execute(...values)
    }
  }
  return prepared
}

// Classification returns its note publisher. Stop after PostgreSQL commits
// and before the outer transaction wrapper can run the close callbacks.
const transaction = session.transaction
session.transaction = async function <T>(...args: Parameters<typeof transaction<T>>) {
  const result = await (transaction<T>).apply(this, args)
  if (typeof result === 'function') await this.client`select pg_advisory_xact_lock_shared(2420, 1)`
  return result
}
