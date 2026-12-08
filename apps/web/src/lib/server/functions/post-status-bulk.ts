/**
 * The bulk status change behind the inbox bulk bar. In a file of its own so
 * pages that only read posts never load it: the bulk bar imports it when a
 * change is confirmed.
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import type { PostId, PostStatusId, UserId } from '@quackback/ids'
import { postIdSchema } from '@quackback/ids/zod'
import { tiptapContentSchema, type TiptapContent } from '@/lib/shared/schemas/posts'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { STATUS_CHANGE_MAX_POSTS, STATUS_CHANGE_TOO_MANY } from '@/lib/shared/status-change-limit'
import { sanitizeTiptapContent } from '@/lib/server/sanitize-tiptap'
import { changeStatuses } from '@/lib/server/domains/posts/post.status-bulk'
import { requireAuth, policyActorFromAuth } from './auth-helpers'

const bulkChangeStatusSchema = z.object({
  postIds: z.array(postIdSchema).min(1).max(STATUS_CHANGE_MAX_POSTS, STATUS_CHANGE_TOO_MANY),
  statusId: z.string(),
  /** A comment posted as the caller on each post; each status email carries it. */
  comment: z.string().trim().min(1).max(5000).optional(),
  commentJson: tiptapContentSchema.optional(),
  /** False: change the statuses (and post the comments) but tell no follower. Default true. */
  notifySubscribers: z.boolean().optional(),
})

/**
 * Change the status of many posts in one request. Each post is checked and
 * changed on its own; the answer lists the posts that changed and, with a
 * reason, those that did not.
 */
export const bulkChangePostStatusFn = createServerFn({ method: 'POST' })
  .validator(bulkChangeStatusSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.POST_SET_STATUS })
    const policyActor = await policyActorFromAuth(auth)
    const result = await changeStatuses(
      data.postIds as PostId[],
      data.statusId as PostStatusId,
      { principalId: auth.principal.id, userId: auth.user.id as UserId, email: auth.user.email },
      {
        policyActor,
        notifySubscribers: data.notifySubscribers,
        comment: data.comment
          ? {
              content: data.comment,
              contentJson: data.commentJson
                ? sanitizeTiptapContent(data.commentJson as TiptapContent, {
                    keepPipelineMedia: true,
                  })
                : undefined,
              author: {
                principalId: auth.principal.id,
                userId: auth.user.id as UserId,
                name: auth.user.name,
                email: auth.user.email,
                role: auth.principal.role,
              },
              actor: policyActor,
            }
          : undefined,
      }
    )
    return {
      succeeded: result.succeeded,
      failed: result.failed.map((f) => ({ id: f.id, reason: f.reason })),
    }
  })
