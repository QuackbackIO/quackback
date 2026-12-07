/**
 * Links to a post's files for the file viewer, fetched when it opens. Keep
 * this file free of static imports from server modules: the client graph
 * loads this createServerFn export.
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import type { AttachmentLinksResult } from '@/lib/shared/files/attachment-links'

/**
 * The files of a post the caller may see (portal visitor, signed-in user or
 * teammate), with links the viewer can read from. Refusals are values.
 */
export const getPostAttachmentLinksFn = createServerFn({ method: 'GET' })
  .validator(z.object({ postId: z.string() }))
  .handler(async ({ data }): Promise<AttachmentLinksResult> => {
    const { resolvePortalAccessForRequest } = await import('./portal-access')
    if (!(await resolvePortalAccessForRequest()).granted) return { ok: false, code: 'NOT_FOUND' }
    const { hasAuthCredentials, getOptionalAuth, policyActorFromAuth } =
      await import('./auth-helpers')
    const actor = await policyActorFromAuth(hasAuthCredentials() ? await getOptionalAuth() : null)
    const { ownerAttachmentLinks } = await import('@/lib/server/domains/files/files.owner-route')
    return ownerAttachmentLinks({ postId: data.postId as never }, actor)
  })
