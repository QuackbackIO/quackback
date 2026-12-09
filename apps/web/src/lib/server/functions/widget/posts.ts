/**
 * Widget BFF for posts. Keep this file free of static imports from server
 * modules — the client graph loads these createServerFn exports.
 *
 * The reads answer as the portal's own reads do: a private portal serves
 * nothing to a caller it turns away, whatever surface asks.
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import type { AttachmentLinksResult } from '@/lib/shared/files/attachment-links'
import type { BoardPermission } from '@/lib/shared/types/boards'
import {
  listPublicPostsSchema,
  createPublicPostSchema,
  toggleVoteSchema,
  fetchPublicPostDetailSchema,
} from '@/lib/shared/schemas/posts'

export const widgetListPublicPostsFn = createServerFn({ method: 'GET' })
  .validator(listPublicPostsSchema)
  .handler(async ({ data }) => {
    const { isPortalOpenToRequest } = await import('@/lib/server/widget/portal-gate')
    if (!(await isPortalOpenToRequest())) return { items: [], hasMore: false, total: 0 }
    const { getOptionalWidgetAuth } = await import('../widget-auth')
    const { runListPublicPosts } = await import('../public-posts')
    return runListPublicPosts(await getOptionalWidgetAuth(), data)
  })

export const widgetCreatePublicPostFn = createServerFn({ method: 'POST' })
  .validator(createPublicPostSchema)
  .handler(async ({ data }) => {
    const { requireWidgetAuth } = await import('../widget-auth')
    const { runCreatePublicPost } = await import('../public-posts')
    return runCreatePublicPost(await requireWidgetAuth(), data)
  })

export const widgetToggleVoteFn = createServerFn({ method: 'POST' })
  .validator(toggleVoteSchema)
  .handler(async ({ data }): Promise<{ voted: boolean; voteCount: number }> => {
    const { requireWidgetAuth } = await import('../widget-auth')
    const { runToggleVote } = await import('../public-posts')
    return runToggleVote(await requireWidgetAuth(), data)
  })

export const widgetGetVotedPostsFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<{ votedPostIds: string[] }> => {
    const { getOptionalWidgetAuth } = await import('../widget-auth')
    const { runGetVotedPosts } = await import('../public-posts')
    return runGetVotedPosts(await getOptionalWidgetAuth())
  }
)

export const widgetFetchPublicPostDetailFn = createServerFn({ method: 'GET' })
  .validator(fetchPublicPostDetailSchema)
  .handler(async ({ data }) => {
    const { isPortalOpenToRequest } = await import('@/lib/server/widget/portal-gate')
    if (!(await isPortalOpenToRequest())) return null
    const { getOptionalWidgetAuth } = await import('../widget-auth')
    const { runFetchPublicPostDetail } = await import('../portal')
    return runFetchPublicPostDetail(await getOptionalWidgetAuth(), data)
  })

/** Links to a post's files for the widget: its cards and its viewer. Refusals are values. */
export const widgetGetPostAttachmentLinksFn = createServerFn({ method: 'GET' })
  .validator(z.object({ postId: z.string() }))
  .handler(async ({ data }): Promise<AttachmentLinksResult> => {
    const { ownerAttachmentLinksForRequest } =
      await import('@/lib/server/domains/files/files.owner-route')
    return ownerAttachmentLinksForRequest({ postId: data.postId as never }, 'widget')
  })

export const widgetFetchBoardCapabilitiesFn = createServerFn({ method: 'GET' }).handler(
  async () => {
    const { isPortalOpenToRequest } = await import('@/lib/server/widget/portal-gate')
    if (!(await isPortalOpenToRequest())) {
      return { permissions: {} as Record<string, BoardPermission>, boards: [] }
    }
    const { getOptionalWidgetAuth } = await import('../widget-auth')
    const { runFetchBoardCapabilities } = await import('../portal')
    return runFetchBoardCapabilities(await getOptionalWidgetAuth())
  }
)
