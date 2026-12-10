/**
 * Widget BFF for posts. Keep this file free of static imports from server
 * modules — the client graph loads these createServerFn exports.
 *
 * A private portal serves these reads nothing, and refuses these writes, for
 * a caller the widget's portal gate turns away (see `isPortalOpenToWidgetRequest`).
 * Reads answer with the portal's empty answers; writes return the refusal
 * as a value.
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import type { AttachmentLinksResult } from '@/lib/shared/files/attachment-links'
import type { BoardPermission } from '@/lib/shared/types/boards'
import {
  PORTAL_ACCESS_REFUSAL,
  type PortalAccessRefusal,
} from '@/lib/shared/widget/portal-access-refusal'
import {
  listPublicPostsSchema,
  createPublicPostSchema,
  toggleVoteSchema,
  fetchPublicPostDetailSchema,
} from '@/lib/shared/schemas/posts'

/** The widget's portal gate, loaded on the server only. */
async function widgetPortalOpen(): Promise<boolean> {
  const { isPortalOpenToWidgetRequest } = await import('@/lib/server/widget/portal-gate')
  return isPortalOpenToWidgetRequest()
}

export const widgetListPublicPostsFn = createServerFn({ method: 'GET' })
  .validator(listPublicPostsSchema)
  .handler(async ({ data }) => {
    if (!(await widgetPortalOpen())) return { items: [], hasMore: false, total: 0 }
    const { getOptionalWidgetAuth } = await import('../widget-auth')
    const { runListPublicPosts } = await import('../public-posts')
    return runListPublicPosts(await getOptionalWidgetAuth(), data)
  })

export const widgetCreatePublicPostFn = createServerFn({ method: 'POST' })
  .validator(createPublicPostSchema)
  .handler(async ({ data }) => {
    if (!(await widgetPortalOpen())) return PORTAL_ACCESS_REFUSAL
    const { requireWidgetAuth } = await import('../widget-auth')
    const { runCreatePublicPost } = await import('../public-posts')
    return runCreatePublicPost(await requireWidgetAuth(), data)
  })

export const widgetToggleVoteFn = createServerFn({ method: 'POST' })
  .validator(toggleVoteSchema)
  .handler(
    async ({ data }): Promise<{ voted: boolean; voteCount: number } | PortalAccessRefusal> => {
      if (!(await widgetPortalOpen())) return PORTAL_ACCESS_REFUSAL
      const { requireWidgetAuth } = await import('../widget-auth')
      const { runToggleVote } = await import('../public-posts')
      return runToggleVote(await requireWidgetAuth(), data)
    }
  )

export const widgetGetVotedPostsFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<{ votedPostIds: string[] }> => {
    if (!(await widgetPortalOpen())) return { votedPostIds: [] }
    const { getOptionalWidgetAuth } = await import('../widget-auth')
    const { runGetVotedPosts } = await import('../public-posts')
    return runGetVotedPosts(await getOptionalWidgetAuth())
  }
)

export const widgetFetchPublicPostDetailFn = createServerFn({ method: 'GET' })
  .validator(fetchPublicPostDetailSchema)
  .handler(async ({ data }) => {
    if (!(await widgetPortalOpen())) return null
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
    if (!(await widgetPortalOpen())) {
      return { permissions: {} as Record<string, BoardPermission>, boards: [] }
    }
    const { getOptionalWidgetAuth } = await import('../widget-auth')
    const { runFetchBoardCapabilities } = await import('../portal')
    return runFetchBoardCapabilities(await getOptionalWidgetAuth())
  }
)
