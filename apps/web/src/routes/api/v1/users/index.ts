import { createFileRoute } from '@tanstack/react-router'
import { directoryPermissionsForKey } from '@/lib/server/domains/api/people-access'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { readOffsetPage } from '@/lib/server/domains/api/offset-page'
import {
  successResponse,
  handleDomainError,
  parsePaginationParams,
} from '@/lib/server/domains/api/responses'
import { parseStrictCursor } from '@/lib/server/domains/api/request'
import { directoryFilters } from '@/lib/server/domains/api/directory'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/users/')({
  server: {
    handlers: {
      /**
       * GET /api/v1/users
       * List all portal users (role='user')
       */
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.PEOPLE_VIEW })

          // Parse query params
          const url = new URL(request.url)
          const filters = directoryFilters(url)
          // Import service functions
          const { listPortalUsers } = await import('@/lib/server/domains/users/user.service')
          const { parseUserAttributes } = await import('@/lib/server/domains/users/user.attributes')

          const { items, pagination } = await readOffsetPage(
            { ...parsePaginationParams(url), strictCursor: parseStrictCursor(url) },
            (page) => listPortalUsers({ ...filters, ...page }, directoryPermissionsForKey(auth)),
            (row) => row.principalId
          )

          return successResponse(
            items.map((u) => ({
              principalId: u.principalId,
              userId: u.userId,
              name: u.name,
              email: u.email,
              isLead: u.isLead,
              lastSeenAt: u.lastSeenAt?.toISOString() ?? null,
              image: u.image,
              emailVerified: u.emailVerified,
              attributes: parseUserAttributes(u.metadata),
              joinedAt: u.joinedAt.toISOString(),
              postCount: u.postCount,
              commentCount: u.commentCount,
              voteCount: u.voteCount,
              language: u.language,
            })),
            { pagination }
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
