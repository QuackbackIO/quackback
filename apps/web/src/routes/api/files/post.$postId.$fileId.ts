import { createFileRoute } from '@tanstack/react-router'
import type { PostId } from '@quackback/ids'

/**
 * GET /api/files/post/<postId>/<fileId>: the stable link to a file on a post.
 * See `files.owner-route.ts` for who may follow it and what it answers.
 */
export const Route = createFileRoute('/api/files/post/$postId/$fileId')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const { serveOwnerFile } = await import('@/lib/server/domains/files/files.owner-route')
        return serveOwnerFile(request, { postId: params.postId as PostId }, params.fileId)
      },
    },
  },
})
