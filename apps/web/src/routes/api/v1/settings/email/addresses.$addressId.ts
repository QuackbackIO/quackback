import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { addressRename } from '@/lib/server/domains/api/email-delivery-contract'

export const Route = createFileRoute('/api/v1/settings/email/addresses/$addressId')({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, addressRename, 256 * 1024)
          const { renameAddress } = await import('@/lib/server/domains/api/email-delivery')
          return successResponse(
            await renameAddress(auth, params.addressId, input, request.headers)
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          assertApiScope(auth, 'write:access')
          const { deleteAddress } = await import('@/lib/server/domains/api/email-delivery')
          return successResponse(await deleteAddress(auth, params.addressId, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
