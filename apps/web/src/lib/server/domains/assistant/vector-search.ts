/**
 * The semantic shortlist for document and web search: the nearest passages,
 * taken from an hnsw index instead of scoring cosine over every passage.
 *
 * An hnsw scan returns about `hnsw.ef_search` (40) index entries and stops.
 * Entries the query cannot use take those places too: passages deleted by
 * Replace file or a re-crawl and not yet vacuumed, rows another transaction
 * is still writing, a disabled page's passages. So a short shortlist does
 * not mean "nothing else is relevant", only that the index could not say.
 *
 * Two things follow:
 * - `withIterativeVectorScan` turns on pgvector 0.8's iterative scans, which
 *   keep walking the index past dead entries until the LIMIT is met. A
 *   self-hosted database may run an older pgvector; there it does nothing.
 * - `decideShortlist` restricts scoring to the shortlist only when it came
 *   back full of usable passages. Anything less scores every passage, as
 *   before the shortlist existed: slower, never wrong.
 */
import { db, sql, type Transaction } from '@/lib/server/db'
import type { SQL } from 'drizzle-orm'

/**
 * Run `work` in a transaction with hnsw iterative scans on, when the
 * installed pgvector has them. `work` must use only the transaction it is given.
 */
export async function withIterativeVectorScan<T>(
  work: (tx: Transaction) => Promise<T>
): Promise<T> {
  return db.transaction(async (tx) => {
    // The cast loads pgvector into this backend first, so its settings exist
    // by the time `current_setting` asks; an unknown setting reads as NULL
    // (missing_ok), and then nothing is set.
    await tx.execute(sql`
      SELECT set_config('hnsw.iterative_scan', 'relaxed_order', true)
      FROM (SELECT '[1]'::vector AS loaded) AS pgvector
      WHERE current_setting('hnsw.iterative_scan', true) IS NOT NULL
    `)
    return work(tx)
  })
}

/** One shortlisted passage, and whether its parent may be searched (ready, enabled). */
export type ShortlistRow = {
  id: string
  eligible: boolean
}

/**
 * The passage ids to restrict scoring to, or null to score every passage:
 * the shortlist counts only when all `size` places came back usable.
 */
export function decideShortlist(rows: readonly ShortlistRow[], size: number): string[] | null {
  const ids = rows.filter((r) => r.eligible).map((r) => r.id)
  return ids.length >= size ? ids : null
}

/** Run a shortlist query (rows of `id`, `eligible`) and decide what it restricts. */
export async function fetchShortlist(query: SQL, size: number): Promise<string[] | null> {
  const rows = await withIterativeVectorScan((tx) => tx.execute<ShortlistRow>(query))
  return decideShortlist([...rows], size)
}
