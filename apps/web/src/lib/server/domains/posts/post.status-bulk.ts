/**
 * Change the status of many posts in one request (the inbox bulk bar, the
 * REST API and MCP). Each post goes through the same changeStatus a single
 * change takes, so it gets the same comment, activity, events and follower
 * notices: each follower gets one email per post they follow.
 *
 * Posts are changed one after another on the server, each in its own
 * transaction: a post is either fully changed (status, comment, notices) or
 * not at all, and a refused post never stops the rest. The work runs to the
 * end once the request arrives, so a browser tab closed half way through
 * leaves no half-applied selection behind.
 */
import type { PostId, PostStatusId } from '@quackback/ids'
import { db, eq, postStatuses } from '@/lib/server/db'
import { logger } from '@/lib/server/logger'
import { NotFoundError, ValidationError, DomainException } from '@/lib/shared/errors'
import { STATUS_CHANGE_MAX_POSTS, STATUS_CHANGE_TOO_MANY } from '@/lib/shared/status-change-limit'
import type { Actor } from '@/lib/server/policy/types'
import { assertPostViewable } from './post.access'
import { changeStatus, type ChangeStatusOptions } from './post.status'

const log = logger.child({ component: 'post-status-bulk' })

/** What a post that could not be changed is reported with when the cause is ours. */
export const BULK_STATUS_UNKNOWN_FAILURE = 'Could not change the status of this post'

export interface BulkStatusChangeResult {
  /** Posts now at the new status (also those that already were). */
  succeeded: PostId[]
  /** Posts left as they were, each with a code and a message people can read. */
  failed: { id: PostId; code: string; reason: string }[]
}

export interface BulkStatusChangeOptions extends Pick<
  ChangeStatusOptions,
  'notifySubscribers' | 'comment'
> {
  /** The caller, for the per-post access check. */
  policyActor: Actor
}

/**
 * Change every post in `postIds` to `statusId`. Refuses the whole request
 * (nothing written) when there are more than STATUS_CHANGE_MAX_POSTS posts or
 * the status does not exist; otherwise reports each post's outcome.
 */
export async function changeStatuses(
  postIds: readonly PostId[],
  statusId: PostStatusId,
  actor: Parameters<typeof changeStatus>[2],
  options: BulkStatusChangeOptions
): Promise<BulkStatusChangeResult> {
  const ids = [...new Set(postIds)]
  if (ids.length > STATUS_CHANGE_MAX_POSTS) {
    throw new ValidationError('TOO_MANY_POSTS', STATUS_CHANGE_TOO_MANY)
  }
  const status = await db.query.postStatuses.findFirst({ where: eq(postStatuses.id, statusId) })
  if (!status || status.deletedAt) {
    throw new NotFoundError('STATUS_NOT_FOUND', `Status with ID ${statusId} not found`)
  }

  const succeeded: PostId[] = []
  const failed: BulkStatusChangeResult['failed'] = []
  const started = Date.now()
  for (const postId of ids) {
    try {
      // Per post: a post the caller cannot see (deleted, or on a board they
      // cannot open) answers exactly like a missing one.
      await assertPostViewable(postId, options.policyActor)
      await changeStatus(postId, statusId, actor, {
        notifySubscribers: options.notifySubscribers,
        comment: options.comment,
      })
      succeeded.push(postId)
    } catch (error) {
      if (error instanceof DomainException && error.statusCode < 500) {
        failed.push({ id: postId, code: error.code, reason: error.message })
      } else {
        log.error({ err: error, post_id: postId }, 'bulk status change failed for a post')
        failed.push({ id: postId, code: 'INTERNAL_ERROR', reason: BULK_STATUS_UNKNOWN_FAILURE })
      }
    }
  }
  log.info(
    {
      status_id: statusId,
      posts: ids.length,
      changed: succeeded.length,
      refused: failed.length,
      with_comment: Boolean(options.comment),
      duration_ms: Date.now() - started,
    },
    'bulk status change'
  )
  return { succeeded, failed }
}
