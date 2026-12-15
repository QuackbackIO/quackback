/** Set-based replacements for existing posts matched by a CSV source ID. */
import { createId, toUuid, type PostId, type PrincipalId, type PostTagId } from '@quackback/ids'
import { db, eq, inArray, and, sql, postVotes, postTagAssignments, posts } from '@/lib/server/db'
import { retryOnDeadlock } from '@/lib/server/utils/pg-error'
import type { ProcessedRow } from './import-row-resolver'

/** Source of votes created by the CSV pipeline, on insert and on re-import. */
export const VOTE_SOURCE_TYPE = 'import'

export interface ResolvedVoter {
  principalId: PrincipalId
  createdAt: Date | null
}

export interface PostReplacement {
  row: ProcessedRow
  tagIds: PostTagId[]
  voters?: ResolvedVoter[]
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
  await retryOnDeadlock(() =>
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

      // Unmerging or commenting on a merged post locks the source before
      // the canonical. Do that before a vote insert can lock the canonical
      // through its foreign key, even if it comes first in the CSV.
      if (postIds.length > 1) {
        await tx.execute(sql`
          SELECT ${posts.id} FROM ${posts}
          WHERE ${inArray(posts.id, postIds)} AND ${posts.canonicalPostId} IS NOT NULL
          ORDER BY ${posts.id} FOR NO KEY UPDATE
        `)
      }

      if (votes.length) {
        // A batch is limited to 100 posts, but each can have many voters.
        const chunkSize = 1000
        for (let i = 0; i < votes.length; i += chunkSize) {
          await tx
            .insert(postVotes)
            .values(votes.slice(i, i + chunkSize))
            .onConflictDoNothing()
        }
      }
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
