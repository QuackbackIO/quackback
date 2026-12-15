/** Set-based replacements for existing posts matched by a CSV source ID. */
import { createId, toUuid, type PostId, type PrincipalId, type PostTagId } from '@quackback/ids'
import {
  db,
  eq,
  inArray,
  and,
  sql,
  postVotes,
  postTagAssignments,
  posts,
  type Transaction,
} from '@/lib/server/db'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { retryOnDeadlock } from '@/lib/server/utils/pg-error'
import type { ProcessedRow } from './import-row-resolver'

/** Source of votes created by the CSV pipeline, on insert and on re-import. */
export const VOTE_SOURCE_TYPE = 'import'

export interface ResolvedVoter {
  principalId: PrincipalId
  createdAt: Date | null
}

export interface PostReplacement {
  row: Pick<
    ProcessedRow,
    'title' | 'content' | 'statusGiven' | 'statusId' | 'voteCount' | 'createdAt'
  >
  tagIds: PostTagId[]
  voters?: ResolvedVoter[]
}

class BusyPosts extends Error {
  constructor(readonly ids: string[]) {
    super('Import targets are still in use')
  }
}

// A delete locks the canonical post first, an unmerge locks the source first,
// and user removal can update many posts in either order. Never wait for one
// of these writers while holding other posts it may still need.
async function lockTargets(tx: Transaction, ids: PostId[], action: 'vote' | 'update') {
  const lock = action === 'vote' ? sql`FOR KEY SHARE` : sql`FOR NO KEY UPDATE`
  const target = inArray(posts.id, ids)
  const result = await tx.execute(sql`
    WITH locked AS (
      SELECT id FROM ${posts} WHERE ${target}
      ORDER BY id ${lock} SKIP LOCKED
    )
    SELECT id FROM ${posts} WHERE ${target}
    EXCEPT SELECT id FROM locked
  `)
  const busy = getExecuteRows<{ id: string }>(result)
  // A missing row is absent from both sides. A locked row must be retried.
  if (busy.length) throw new BusyPosts(busy.map((row) => row.id))
}

async function replaceWhenReady(write: () => Promise<void>) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await retryOnDeadlock(write)
    } catch (err) {
      if (!(err instanceof BusyPosts) || attempt >= 3) throw err
      // The entire group has rolled back, including any vote changes. Each
      // wait is its own statement, releasing the row before the next wait.
      for (const id of err.ids) {
        await db.execute(sql`SELECT id FROM ${posts} WHERE id = ${id}::uuid FOR NO KEY UPDATE`)
      }
    }
  }
}

/** Replace one batch atomically. Each post ID may occur only once. */
export async function replaceImportedPosts(updates: Map<PostId, PostReplacement>) {
  const entries = [...updates]
  const postIds = [...updates.keys()]
  const values = sql.join(
    entries.map(
      ([postId, { row, voters }]) => sql`(
      ${toUuid(postId)}::uuid, ${row.title}::text, ${row.content}::text,
      ${row.statusGiven}::boolean, ${row.statusId ? toUuid(row.statusId) : null}::uuid,
      ${voters?.length ?? row.voteCount}::integer
    )`
    ),
    sql`, `
  )
  const tags = entries.flatMap(([postId, { tagIds }]) => tagIds.map((tagId) => ({ postId, tagId })))
  // A missing voter list keeps the prior votes. Only import-sourced votes
  // are replaced, so votes cast directly on the portal always survive.
  const replaceVotes = entries.flatMap(([postId, { voters }]) => (voters ? [postId] : []))
  const votes = entries.flatMap(([postId, { row, voters = [] }]) =>
    voters.map((voter) => ({
      id: createId('post_vote'),
      postId,
      principalId: voter.principalId,
      sourceType: VOTE_SOURCE_TYPE,
      createdAt: voter.createdAt ?? row.createdAt,
    }))
  )

  // Retry only the aborted group. New CSV rows were inserted before it began.
  await replaceWhenReady(() =>
    db.transaction(async (tx) => {
      // mergePost locks the TypeIDs in string order before changing either
      // post. Take the same locks, also serializing overlapping vote lists
      // before either DELETE takes its snapshot.
      if (postIds.length > 1 || replaceVotes.length) {
        const keys = sql.join(
          postIds.map((id) => sql`(${id}::text)`),
          sql`, `
        )
        await tx.execute(sql`
          SELECT pg_advisory_xact_lock(hashtext(post_key))
          FROM (VALUES ${keys}) AS targets(post_key)
          ORDER BY post_key COLLATE "C"
        `)
      }

      // Use the same lock order as voteOnPost and removeVote. Updating posts
      // first can deadlock when a voter removes an imported vote mid-replacement.
      if (replaceVotes.length) {
        await tx
          .delete(postVotes)
          .where(
            and(inArray(postVotes.postId, replaceVotes), eq(postVotes.sourceType, VOTE_SOURCE_TYPE))
          )
      }

      if (votes.length) {
        // A multi-row insert takes KEY SHARE on each referenced post in turn.
        // Check them together first, before it can wait halfway through.
        if (postIds.length > 1) await lockTargets(tx, postIds, 'vote')
        // A batch is limited to 100 posts, but each can have many voters.
        const chunkSize = 1000
        for (let i = 0; i < votes.length; i += chunkSize) {
          await tx
            .insert(postVotes)
            .values(votes.slice(i, i + chunkSize))
            .onConflictDoNothing()
        }
      }
      // Even one post can be contended if the vote insert took a foreign-key lock.
      if (postIds.length > 1 || replaceVotes.length) await lockTargets(tx, postIds, 'update')
      await tx.execute(sql`
        UPDATE ${posts} AS p
        SET title = v.title, content = v.content, content_language = NULL,
            status_id = CASE WHEN v.status_given THEN v.status_id ELSE p.status_id END,
            vote_count = COALESCE(v.vote_count, p.vote_count), updated_at = statement_timestamp()
        FROM (VALUES ${values}) AS v(id, title, content, status_given, status_id, vote_count)
        WHERE p.id = v.id
      `)
      await tx.delete(postTagAssignments).where(inArray(postTagAssignments.postId, postIds))
      if (tags.length) await tx.insert(postTagAssignments).values(tags).onConflictDoNothing()
    })
  )
}
