import type { PrincipalId, PostId } from '@quackback/ids'
import { db, postVotes, eq, and, inArray } from '@/lib/server/db'
import { ValidationError } from '@/lib/shared/errors'
import { relatedPostIdsSubquery } from '../posts/post.merge-ids'
import {
  subscribeToPost,
  unsubscribeFromPost,
  updateSubscriptionLevel,
  type SubscriptionLevel,
} from './subscription.service'

/** A source-only voter is still a voter on the merged thread. Updating or
 * removing a level covers the whole thread, so no stale opt-in survives. */
export async function setVoterLevel(
  principalId: PrincipalId,
  postId: PostId,
  level: SubscriptionLevel
) {
  const [vote] = await db
    .select({ postId: postVotes.postId })
    .from(postVotes)
    .where(
      and(
        inArray(postVotes.postId, relatedPostIdsSubquery(postId)),
        eq(postVotes.principalId, principalId)
      )
    )
    .limit(1)
  if (!vote) throw new ValidationError('NOT_A_VOTER', 'Principal does not have a vote on this post')
  if (level === 'none') {
    await unsubscribeFromPost(principalId, vote.postId)
  } else {
    // Keep a row on the original vote too, in case a merge is later undone.
    // Set the requested level even on the very first insert.
    await subscribeToPost(principalId, vote.postId, 'manual', { level })
    await updateSubscriptionLevel(principalId, vote.postId, level)
  }
  return { postId, principalId, level }
}
