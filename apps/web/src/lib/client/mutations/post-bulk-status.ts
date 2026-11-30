/**
 * The inbox bulk status change, in a module of its own so it loads with the
 * Change status dialog and the bulk bar, not with every page that edits posts.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { bulkChangePostStatusFn } from '@/lib/server/functions/post-status-bulk'
import { inboxKeys } from '@/lib/client/hooks/use-inbox-query'
import { ValidationError } from '@/lib/shared/errors'
import { STATUS_CHANGE_MAX_POSTS, STATUS_CHANGE_TOO_MANY } from '@/lib/shared/status-change-limit'
import type { PostId, PostStatusId } from '@quackback/ids'
import { invalidateRoadmapForStatus, statusChangeOptions, type StatusChangeOptions } from './posts'

/**
 * Per-item outcome of a bulk status change so the toolbar can toast partial
 * failures: a post that refuses the change (e.g. its status was archived
 * mid-batch) fails alone without aborting the rest of the selection.
 */
export interface BulkPostStatusSummary {
  succeeded: PostId[]
  failed: { id: PostId; reason: string }[]
}

/**
 * Apply one status to many posts in ONE request (bulkChangePostStatusFn). The
 * server takes each post down the exact path a single status change takes
 * (checks, comment, activity, follower notices), isolates a refused post
 * from the rest, and finishes the batch even if this tab closes meanwhile.
 */
export async function bulkChangePostStatuses(
  postIds: PostId[],
  statusId: PostStatusId,
  options: StatusChangeOptions = {}
): Promise<BulkPostStatusSummary> {
  if (postIds.length > STATUS_CHANGE_MAX_POSTS) {
    throw new ValidationError('TOO_MANY_POSTS', STATUS_CHANGE_TOO_MANY)
  }
  const result = await bulkChangePostStatusFn({
    data: { postIds, statusId, ...statusChangeOptions(options) },
  })
  return {
    succeeded: result.succeeded as PostId[],
    failed: result.failed.map((f) => ({ id: f.id as PostId, reason: f.reason })),
  }
}

/**
 * Bulk inbox status change behind the multi-select toolbar. No optimistic
 * writes (the selection can span pages and filters), so once it settles every inbox
 * list is invalidated along with the roadmap column the batch moved into.
 */
/** Key of the bulk change, so the bulk bar can tell a batch is running. */
export const BULK_POST_STATUS_MUTATION_KEY = ['posts', 'bulk-status'] as const

export function useBulkChangePostStatus() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: BULK_POST_STATUS_MUTATION_KEY,
    mutationFn: ({
      postIds,
      statusId,
      ...options
    }: { postIds: PostId[]; statusId: PostStatusId } & StatusChangeOptions) =>
      bulkChangePostStatuses(postIds, statusId, options),
    onSuccess: (summary) => {
      for (const postId of summary.succeeded) {
        queryClient.invalidateQueries({ queryKey: inboxKeys.detail(postId) })
      }
    },
    // Also on an error: the server may have finished the change even when the
    // answer never arrived, so the lists are read again either way.
    onSettled: (_summary, _error, { statusId }) => {
      queryClient.invalidateQueries({ queryKey: inboxKeys.lists() })
      invalidateRoadmapForStatus(queryClient, statusId)
    },
  })
}
