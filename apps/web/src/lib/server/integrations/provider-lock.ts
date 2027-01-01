import { db, sql, type Transaction } from '@/lib/server/db'

export function withProviderLock<T>(type: string, run: (tx: Transaction) => Promise<T>) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`integration:${type}`}))`)
    return run(tx)
  })
}
