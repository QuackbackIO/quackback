import { db, sql, eq, assistantNativePassages as passages } from '@/lib/server/db'
import type { JobHandler } from '@/lib/server/jobs/definitions'
import { getOpenAI } from '@/lib/server/domains/ai/config'
import { getEmbeddingModel } from '@/lib/server/domains/ai/models'
import { embedPassages } from './knowledge-chunks.service'
import { nativeTables, type NativeKind } from './native-passages'

export const embedNativePassages: JobHandler = async (job) => {
  const { kind, markerId } = job.payload as { kind: NativeKind; markerId: string }
  if (!Object.hasOwn(nativeTables, kind) || typeof markerId !== 'string')
    throw new Error('Invalid native passage job')
  const column = sql.identifier(kind + '_id')
  const table = sql.identifier(nativeTables[kind])
  // The first passage inherits the marker UUID. An obsolete job cannot
  // accidentally embed a later version, even when the body changes back.
  const rows = await db.execute<{
    title: string
    id: string
    heading: string | null
    content: string
  }>(sql`
 SELECT p.title,c.id,c.heading,c.content FROM assistant_native_passages first_chunk
 JOIN ${table} p ON p.id=first_chunk.${column}
 JOIN assistant_native_passages c ON c.${column}=p.id
 WHERE first_chunk.id=${markerId} AND first_chunk.ordinal=0 AND c.embedding IS NULL
 ORDER BY c.ordinal`)
  if (!rows.length) return
  const { missing } = await embedPassages(rows[0].title, Array.from(rows), async (id, values) => {
    await db.update(passages).set(values).where(eq(passages.id, id))
  })
  if (missing && getOpenAI() && getEmbeddingModel())
    throw new Error(`${missing} native passages remain unembedded`)
}
