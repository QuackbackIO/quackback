/** Set-based replacements for existing posts matched by a CSV source ID. */
import { createId, toUuid, type PostId, type PrincipalId, type PostTagId } from '@quackback/ids'
import {
  db,
  inArray,
  sql,
  postVotes,
  postTagAssignments,
  posts,
  principal,
  type Transaction,
} from '@/lib/server/db'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { hasPgErrorCode, retryOnDeadlock } from '@/lib/server/utils/pg-error'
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
  // The passage splitter can move to another post between attempts. Allow
  // a minute for contention to clear instead of counting busy rows as failures.
  const deadline = performance.now() + 60_000
  for (;;) {
    try {
      return await retryOnDeadlock(write)
    } catch (err) {
      if (performance.now() >= deadline) throw err
      if (err instanceof BusyPosts) {
        // The group has rolled back, including vote changes. Wait for one
        // row per statement, releasing it before waiting for another.
        for (const id of err.ids) {
          await db.execute(sql`SELECT id FROM ${posts} WHERE id = ${id}::uuid FOR NO KEY UPDATE`)
        }
      } else if (!hasPgErrorCode(err, '55P03')) {
        throw err
      }
      // A NOWAIT conflict releases the whole group immediately. Avoid
      // spinning or repeatedly colliding with the same background writer.
      await new Promise((resolve) => setTimeout(resolve, 20 + Math.random() * 80))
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
        // A concurrent user removal can be deleting the same votes in
        // another order. Releasing this group lets the cascade finish.
        await tx.delete(postVotes).where(sql`
          id IN (
            SELECT id FROM ${postVotes}
            WHERE ${inArray(postVotes.postId, replaceVotes)} AND source_type = ${VOTE_SOURCE_TYPE}
            FOR UPDATE NOWAIT
          )
        `)
      }

      if (votes.length) {
        // A multi-row insert takes KEY SHARE on each referenced post in turn.
        // Check them together first, before it can wait halfway through.
        if (postIds.length > 1) await lockTargets(tx, postIds, 'vote')
        // A batch is limited to 100 posts, but each can have many voters.
        const chunkSize = 1000
        for (let i = 0; i < votes.length; i += chunkSize) {
          const chunk = votes.slice(i, i + chunkSize)
          // Take the FK locks without waiting on a principal being removed.
          await tx.execute(sql`
            SELECT id FROM ${principal}
            WHERE ${inArray(
              principal.id,
              chunk.map((vote) => vote.principalId)
            )}
            FOR KEY SHARE NOWAIT
          `)
          await tx.insert(postVotes).values(chunk).onConflictDoNothing()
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
      // Removing a tag scans by tag, whereas a replacement scans by post.
      // Do not wait partway through the set while holding the other rows.
      await tx.delete(postTagAssignments).where(sql`
        (post_id, tag_id) IN (
          SELECT post_id, tag_id FROM ${postTagAssignments}
          WHERE ${inArray(postTagAssignments.postId, postIds)}
          FOR UPDATE NOWAIT
        )
      `)
      if (tags.length) await tx.insert(postTagAssignments).values(tags).onConflictDoNothing()
    })
  )
}
