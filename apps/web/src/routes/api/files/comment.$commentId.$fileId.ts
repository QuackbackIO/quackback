import { createFileRoute } from '@tanstack/react-router'
import type { PostCommentId } from '@quackback/ids'

/**
 * GET /api/files/comment/<commentId>/<fileId>: the stable link to a file on a
 * comment. See `files.owner-route.ts` for who may follow it and what it answers.
 */
export const Route = createFileRoute('/api/files/comment/$commentId/$fileId')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const { serveOwnerFile } = await import('@/lib/server/domains/files/files.owner-route')
        return serveOwnerFile(
          request,
          { commentId: params.commentId as PostCommentId },
          params.fileId
        )
      },
    },
  },
})
