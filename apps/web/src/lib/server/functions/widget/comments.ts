import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import type { AttachmentLinksResult } from '@/lib/shared/files/attachment-links'
import {
  addReactionSchema,
  createCommentSchema,
  reactionSchema,
} from '@/lib/shared/schemas/comments'
import { PORTAL_ACCESS_REFUSAL } from '@/lib/shared/widget/portal-access-refusal'

/**
 * The widget's portal gate, loaded on the server only: a private portal
 * refuses these writes, as a value, for a caller it turns away.
 */
async function widgetPortalOpen(): Promise<boolean> {
  const { isPortalOpenToWidgetRequest } = await import('@/lib/server/widget/portal-gate')
  return isPortalOpenToWidgetRequest()
}

export const widgetCreateCommentFn = createServerFn({ method: 'POST' })
  .validator(createCommentSchema)
  .handler(async ({ data }) => {
    if (!(await widgetPortalOpen())) return PORTAL_ACCESS_REFUSAL
    const { requireWidgetAuth } = await import('../widget-auth')
    const { runCreateComment } = await import('../comments')
    return runCreateComment(await requireWidgetAuth(), data)
  })

export const widgetAddReactionFn = createServerFn({ method: 'POST' })
  .validator(addReactionSchema)
  .handler(async ({ data }) => {
    if (!(await widgetPortalOpen())) return PORTAL_ACCESS_REFUSAL
    const { requireWidgetAuth } = await import('../widget-auth')
    const { runAddReaction } = await import('../comments')
    return runAddReaction(await requireWidgetAuth(), data)
  })

export const widgetRemoveReactionFn = createServerFn({ method: 'POST' })
  .validator(reactionSchema)
  .handler(async ({ data }) => {
    if (!(await widgetPortalOpen())) return PORTAL_ACCESS_REFUSAL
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
