import { checkCursorAnchor, type CursorPolicy } from '@/lib/server/pagination'
import { decodeOffsetCursor, encodeCursor } from './responses'

/**
 * Start at zero or resume an old unanchored offset. On continuation,
 * include the last row from the previous page in the same query. If it moved
 * or disappeared, continuing by offset could miss or repeat an entry.
 * With strictCursor the client gets INVALID_CURSOR and restarts the list.
 * Without it the page continues at the same offset, as it always has.
 * This checks page boundaries only. The underlying collection remains live.
 */
export async function readOffsetPage<T>(
  { cursor, limit, strictCursor }: { cursor?: string; limit: number } & CursorPolicy,
  list: (page: { offset: number; limit: number }) => Promise<{
    items: T[]
    hasMore: boolean
    total?: number
  }>,
  key: (item: T) => string
) {
  const { offset, anchor } = decodeOffsetCursor(cursor)
  const overlap = anchor === undefined ? 0 : 1
  const result = await list({ offset: offset - overlap, limit: limit + overlap })
  if (anchor !== undefined) {
    const first = result.items[0]
    checkCursorAnchor(first !== undefined && key(first) === anchor, { strictCursor })
  }

  const items = result.items.slice(overlap)
  const last = items.at(-1)
  const nextCursor =
    result.hasMore && last !== undefined ? encodeCursor(offset + items.length, key(last)) : null
  if (result.hasMore) checkCursorAnchor(nextCursor, { strictCursor: true })

  return {
    items,
    pagination: { cursor: nextCursor, hasMore: result.hasMore, total: result.total },
  }
}
