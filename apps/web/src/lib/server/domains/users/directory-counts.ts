import type { SQL } from 'drizzle-orm'
import type { PrincipalId } from '@quackback/ids'
import { db, inArray, posts, postComments, postVotes, principal, sql } from '@/lib/server/db'
import { notTestPrincipal } from '@/lib/server/test-data'
import type { PermissionKey } from '@/lib/shared/permissions'
import { directoryActivity } from './directory-activity'

/** Use the same visibility rules for filters, sorting, and every page size. */
export function directoryCounts(permissions: Iterable<PermissionKey>) {
  const visibility = directoryActivity(permissions, true)
  const realAuthor = notTestPrincipal(sql`activity_posts.principal_id`)
  const postActivity = sql`
    SELECT activity_posts.principal_id FROM ${posts} activity_posts
    WHERE ${visibility.post}`
  const commentActivity = sql`
    SELECT activity_comments.principal_id FROM ${postComments} activity_comments
    INNER JOIN ${posts} activity_posts ON activity_posts.id = activity_comments.post_id
    WHERE ${visibility.post} AND ${visibility.comment}
      AND ${realAuthor}`
  const voteActivity = sql`
    SELECT activity_votes.principal_id FROM ${postVotes} activity_votes
    INNER JOIN ${posts} activity_posts ON activity_posts.id = activity_votes.post_id
    WHERE ${visibility.post} AND ${realAuthor}`

  const countForPerson = (activity: SQL) => sql<number>`(
    SELECT count(*)::int FROM (${activity}) a WHERE a.principal_id = ${principal.id}
  )`

  // Immediately after an import, stale statistics can make a correlated
  // count scan every post for each person. Group just the IDs in this
  // export page. Preserve the principal column's TypeID codec in both directions.
  async function forPage(ids: PrincipalId[]) {
    const id = sql`a.principal_id`.mapWith(principal.id)
    // Preserve the activity as the left side of each join. Looking up a
    // post by ID after selecting the people on this page avoids rescanning
    // the moderation index for every post when statistics are stale.
    // A missing, hidden or test post contributes nothing to the counts.
    const showPost = sql`activity_posts.id IS NOT NULL AND ${visibility.post}`
    const comments = sql`
      SELECT activity_comments.principal_id, CASE WHEN ${showPost} THEN 'comment' END AS kind
      FROM ${postComments} activity_comments
      LEFT JOIN ${posts} activity_posts ON activity_posts.id = activity_comments.post_id
        AND ${realAuthor}
      WHERE ${visibility.comment}`
    const votes = sql`
      SELECT activity_votes.principal_id, CASE WHEN ${showPost} THEN 'vote' END AS kind
      FROM ${postVotes} activity_votes
      LEFT JOIN ${posts} activity_posts ON activity_posts.id = activity_votes.post_id
        AND ${realAuthor}`
    const totals = await db
      .select({
        id,
        postCount: sql<number>`count(*) FILTER (WHERE kind = 'post')::int`,
        commentCount: sql<number>`count(*) FILTER (WHERE kind = 'comment')::int`,
        voteCount: sql<number>`count(*) FILTER (WHERE kind = 'vote')::int`,
      })
      .from(
        sql`(
          SELECT principal_id, 'post' AS kind FROM (${postActivity}) p
          UNION ALL SELECT principal_id, kind FROM (${comments}) c
          UNION ALL SELECT principal_id, kind FROM (${votes}) v
        ) a`
      )
      .where(
        inArray(
          id,
          ids.map((value) => sql.param(value, principal.id))
        )
      )
      .groupBy(id)
    return new Map(totals.map((row) => [row.id, row]))
  }

  return {
    postActivity,
    commentActivity,
    voteActivity,
    postCountExpr: countForPerson(postActivity),
    commentCountExpr: countForPerson(commentActivity),
    voteCountExpr: countForPerson(voteActivity),
    forPage,
  }
}
