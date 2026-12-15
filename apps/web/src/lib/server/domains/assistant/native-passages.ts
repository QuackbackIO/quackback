import {
  db,
  sql,
  eq,
  and,
  assistantNativePassages as passages,
  type Transaction,
} from '@/lib/server/db'
import { enqueueJob } from '@/lib/server/jobs/job-queue'
import { chunkKnowledgeText } from './knowledge-chunker'

export const nativeTables = {
  article: 'kb_articles',
  post: 'posts',
  changelog: 'changelog_entries',
} as const
export type NativeKind = keyof typeof nativeTables

export async function hasPendingPassages() {
  const [row] = await db
    .select({ id: passages.id })
    .from(passages)
    .where(eq(passages.ordinal, -1))
    .limit(1)
  return !!row
}

// Lock the parent before consuming the marker, in the same order as the
// invalidation trigger. A competing edit either replaces this marker first
// (skip) or deletes the completed passages when it commits.
async function splitOne(tx: Transaction, marker: typeof passages.$inferSelect) {
  const kind = marker.articleId ? 'article' : marker.postId ? 'post' : 'changelog'
  const table = sql.identifier(nativeTables[kind])
  const column = sql.identifier(kind + '_id')
  // Drafts remain keyword-searchable for eligible teammates. Never send them
  // to an embedding provider. A publication change creates a new marker.
  const publishTime =
    kind === 'post'
      ? sql`CASE WHEN p.moderation_state='published' AND p.canonical_post_id IS NULL THEN now() END`
      : sql`p.published_at`
  const [parent] = await tx.execute<{ content: string; publish_at: string | Date | null }>(sql`
 SELECT p.content,${publishTime} AS publish_at FROM ${table} p JOIN assistant_native_passages c ON c.${column}=p.id
 WHERE c.id=${marker.id} AND c.ordinal=-1 FOR UPDATE OF p SKIP LOCKED`)
  if (!parent) return
  const removed = await tx
    .delete(passages)
    .where(and(eq(passages.id, marker.id), eq(passages.ordinal, -1)))
    .returning({ id: passages.id })
  if (!removed.length) return
  const { articleId, postId, changelogId } = marker
  const chunks = chunkKnowledgeText(parent.content)
  for (let i = 0; i < chunks.length; i += 500) {
    await tx.insert(passages).values(
      chunks.slice(i, i + 500).map((chunk) => ({
        ...chunk,
        id: chunk.ordinal === 0 ? marker.id : undefined,
        articleId,
        postId,
        changelogId,
      }))
    )
  }
  if (chunks.length && parent.publish_at)
    await enqueueJob({
      queue: 'assistant-native-embed',
      runAt: new Date(Math.max(Date.now(), new Date(parent.publish_at).getTime())),
      payload: { kind, markerId: marker.id },
      dedupeKey: marker.id,
      maxAttempts: 3,
      executor: tx,
    })
}

export async function splitPendingPassages() {
  const pending = await db
    .select()
    .from(passages)
    .where(eq(passages.ordinal, -1))
    .orderBy(passages.createdAt, passages.id)
    .limit(50)
  const failures: unknown[] = []
  for (const marker of pending) {
    try {
      await db.transaction((tx) => splitOne(tx, marker))
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Could not split some native passages')
}
