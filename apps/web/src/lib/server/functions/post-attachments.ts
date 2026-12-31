/**
 * Links to a post's or a comment's files for the file viewer, fetched when it
 * opens. Keep this file free of static imports from server modules: the client
 * graph loads these createServerFn exports.
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import type { AttachmentLinksResult } from '@/lib/shared/files/attachment-links'
import type { AttachmentOwner } from '@/lib/server/domains/files/files.links'

/**
 * The files of a post or a comment the caller may see (portal visitor,
 * signed-in user or teammate), with links the viewer can read from. Refusals
 * are values.
 */
async function attachmentLinks(owner: AttachmentOwner): Promise<AttachmentLinksResult> {
  const { ownerAttachmentLinksForRequest } =
    await import('@/lib/server/domains/files/files.owner-route')
  return ownerAttachmentLinksForRequest(owner, 'session')
}

export const getPostAttachmentLinksFn = createServerFn({ method: 'GET' })
  .validator(z.object({ postId: z.string() }))
  .handler(({ data }) => attachmentLinks({ postId: data.postId as never }))

export const getCommentAttachmentLinksFn = createServerFn({ method: 'GET' })
  .validator(z.object({ commentId: z.string() }))
  .handler(({ data }) => attachmentLinks({ commentId: data.commentId as never }))
