import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  successResponse,
  createdResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { createPostView } from '@/lib/server/domains/api/inbox-contract'

export const Route = createFileRoute('/api/v1/post-views/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.POST_VIEW_PRIVATE })
          const { postViews } = await import('@/lib/server/domains/api/inbox')
          return successResponse(await postViews(auth))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.POST_EDIT })
          const input = await readBoundedJson(request, createPostView, 256 * 1024)
          const { newPostView } = await import('@/lib/server/domains/api/inbox')
          return createdResponse(await newPostView(auth, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
