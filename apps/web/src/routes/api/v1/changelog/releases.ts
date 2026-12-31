import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  errorResponse,
  handleDomainError,
  successResponse,
} from '@/lib/server/domains/api/responses'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { releaseSchema } from '@/lib/server/domains/api/release-contract'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ConflictError, ValidationError } from '@/lib/shared/errors'

export const Route = createFileRoute('/api/v1/changelog/releases')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CHANGELOG_MANAGE })
          const input = await readBoundedJson(request, releaseSchema, 1024 * 1024)
          const { publishRelease } = await import('@/lib/server/domains/changelog/release-publish')
          return successResponse(await publishRelease(auth, input))
        } catch (error) {
          if (error instanceof ConflictError && error.code === 'RELEASE_KEY_CONFLICT')
            return errorResponse(error.code, error.message, 409)
          if (error instanceof ValidationError && error.code === 'BODY_TOO_LARGE')
            return errorResponse(error.code, error.message, 413)
          return handleDomainError(error)
        }
      },
    },
  },
})
