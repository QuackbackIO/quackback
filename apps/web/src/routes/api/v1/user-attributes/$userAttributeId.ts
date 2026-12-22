import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { editAttribute } from '@/lib/server/domains/api/company-actions-contract'

export const Route = createFileRoute('/api/v1/user-attributes/$userAttributeId')({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.USER_ATTRIBUTE_MANAGE })
          const input = await readBoundedJson(request, editAttribute, 256 * 1024)
          const { editUserAttribute } = await import('@/lib/server/domains/api/company-actions')
          return successResponse(await editUserAttribute(params.userAttributeId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.USER_ATTRIBUTE_MANAGE })
          const { removeUserAttribute } = await import('@/lib/server/domains/api/company-actions')
          return successResponse(await removeUserAttribute(params.userAttributeId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
