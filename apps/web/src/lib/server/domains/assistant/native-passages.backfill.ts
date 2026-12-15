import { sql } from 'drizzle-orm'
import { createId, toUuid } from '@quackback/ids'
import {
  principal,
  helpCenterCategories,
  helpCenterArticles,
  boards,
  posts,
  changelogEntries,
  eq,
} from '@/lib/server/db'
import type { BackfillDb, BatchedBackfill } from '@/lib/server/backfills/batched'
import { nativeTables, type NativeKind } from './native-passages'

async function fixture(db: BackfillDb, kind: NativeKind) {
  const author = createId('principal')
  const category = createId('kb_category')
  const board = createId('board')
  await db.insert(principal).values({ id: author, createdAt: new Date() })
  const body = {
    title: crypto.randomUUID(),
    content: 'Long article. '.repeat(150),
    principalId: author,
  }
  if (kind === 'article')
    await db
      .insert(helpCenterCategories)
      .values({ id: category, name: category, slug: category, isPublic: false })
  if (kind === 'post') await db.insert(boards).values({ id: board, name: board, slug: board })
  const [parent] =
    kind === 'article'
      ? await db
          .insert(helpCenterArticles)
          .values({ ...body, slug: body.title, categoryId: category })
          .returning({ id: helpCenterArticles.id })
      : kind === 'post'
        ? await db
            .insert(posts)
            .values({ ...body, boardId: board })
            .returning({ id: posts.id })
        : await db.insert(changelogEntries).values(body).returning({ id: changelogEntries.id })
  const column = sql.identifier(kind + '_id')
  const uuid = toUuid(parent.id)
  await db.execute(sql`DELETE FROM assistant_native_passages WHERE ${column}=${uuid}`)
  return async (check: BackfillDb) => {
    const rows = await check.execute(
      sql`SELECT 1 FROM assistant_native_passages WHERE ${column}=${uuid} AND ordinal=-1`
    )
    await check.execute(sql`DELETE FROM ${sql.identifier(nativeTables[kind])} WHERE id=${uuid}`)
    if (kind === 'article')
      await check.delete(helpCenterCategories).where(eq(helpCenterCategories.id, category))
    if (kind === 'post') await check.delete(boards).where(eq(boards.id, board))
    await check.delete(principal).where(eq(principal.id, author))
    return rows.length === 1
  }
}

function nativeWalk(kind: NativeKind): BatchedBackfill {
  const table = nativeTables[kind]
  const column = sql.identifier(kind + '_id')
  return {
    name: 'native-passages-' + kind,
    table,
    requiresMigration: '0367_native_knowledge_passages',
    batchSize: 100,
    pauseMs: 50,
    fixture: (db) => fixture(db, kind),
    async step(tx, { fromId, toId }) {
      // The trigger handles every write since the migration, including restores.
      // Serialize with updates so an edit cannot leave a superseded pending row.
      await tx.execute(sql`INSERT INTO assistant_native_passages (${column}, ordinal)
 SELECT p.id, -1 FROM ${sql.identifier(table)} p
 WHERE (${fromId}::uuid IS NULL OR p.id>${fromId}::uuid) AND p.id<=${toId}::uuid
 AND p.deleted_at IS NULL AND length(p.content)>1200
 AND NOT EXISTS (SELECT 1 FROM assistant_native_passages c WHERE c.${column}=p.id)
 ORDER BY p.id FOR UPDATE OF p ON CONFLICT DO NOTHING`)
    },
  }
}

export const nativePassageBackfills = [
  nativeWalk('article'),
  nativeWalk('post'),
  nativeWalk('changelog'),
]
