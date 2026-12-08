import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import type { AttachmentLinksResult } from '@/lib/shared/files/attachment-links'
import {
  addReactionSchema,
  createCommentSchema,
  reactionSchema,
} from '@/lib/shared/schemas/comments'

export const widgetCreateCommentFn = createServerFn({ method: 'POST' })
  .validator(createCommentSchema)
  .handler(async ({ data }) => {
    const { requireWidgetAuth } = await import('../widget-auth')
    const { runCreateComment } = await import('../comments')
    return runCreateComment(await requireWidgetAuth(), data)
  })

export const widgetAddReactionFn = createServerFn({ method: 'POST' })
  .validator(addReactionSchema)
  .handler(async ({ data }) => {
    const { requireWidgetAuth } = await import('../widget-auth')
    const { runAddReaction } = await import('../comments')
    return runAddReaction(await requireWidgetAuth(), data)
  })

export const widgetRemoveReactionFn = createServerFn({ method: 'POST' })
  .validator(reactionSchema)
  .handler(async ({ data }) => {
    const { requireWidgetAuth } = await import('../widget-auth')
    const { runRemoveReaction } = await import('../comments')
    return runRemoveReaction(await requireWidgetAuth(), data)
  })

/** Links to a comment's files for the widget: its cards and its viewer. Refusals are values. */
export const widgetGetCommentAttachmentLinksFn = createServerFn({ method: 'GET' })
  .validator(z.object({ commentId: z.string() }))
  .handler(async ({ data }): Promise<AttachmentLinksResult> => {
    const { ownerAttachmentLinksForRequest } =
      await import('@/lib/server/domains/files/files.owner-route')
    return ownerAttachmentLinksForRequest({ commentId: data.commentId as never }, 'widget')
  })
