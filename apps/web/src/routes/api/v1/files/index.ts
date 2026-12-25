import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiWriteAccess } from '@/lib/server/domains/api/auth'
import {
  createdResponse,
  errorResponse,
  handleDomainError,
  internalErrorResponse,
} from '@/lib/server/domains/api/responses'
import { FILE_UPLOAD_PERMISSIONS } from '@/lib/shared/files/upload-permissions'
import type { FileRejection } from '@/lib/server/domains/files/files.service'

/** A rejection reason from files.upload.ts, mapped to its v1 error code. */
const REJECTION_CODE: Record<FileRejection, string> = {
  empty: 'VALIDATION_ERROR',
  too_large: 'PAYLOAD_TOO_LARGE',
  blocked: 'UNSUPPORTED_MEDIA_TYPE',
}

export const Route = createFileRoute('/api/v1/files/')({
  server: {
    handlers: {
      /**
       * POST /api/v1/files?name=<file name>
       *
       * Upload a file (the raw body, not multipart) so it can be attached by
       * `fileId` to a conversation reply or note, a ticket, a post or a
       * comment. There is no attachment-specific scope: the key needs any one
       * of the permissions that write those (`FILE_UPLOAD_PERMISSIONS`).
       * Mirrors the agent/widget/portal upload routes
       * (`handleFileUploadRequest`) but answers in the v1 envelope, and says
       * when the file goes if nothing takes it (`expiresAt`).
       */
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiWriteAccess(auth, FILE_UPLOAD_PERMISSIONS)

          const { handleFileUploadRequest } =
            await import('@/lib/server/domains/files/files.upload')
          const { UNSENT_FILE_GRACE_MS } =
            await import('@/lib/server/domains/files/files.retention')
          // Read before the upload, so the promise is never later than the sweep's cutoff.
          const expiresAt = new Date(Date.now() + UNSENT_FILE_GRACE_MS).toISOString()
          const uploadResponse = await handleFileUploadRequest(request, {
            source: 'api',
            uploadedById: auth.principalId,
          })

          const body = (await uploadResponse.json().catch(() => null)) as
            | {
                fileId: string
                url: string
                name: string
                contentType: string
                size: number
                family: string
              }
            | { error: string; reason?: FileRejection }
            | null

          if (uploadResponse.status === 201) {
            return createdResponse({ ...body, expiresAt })
          }
          if (uploadResponse.status === 500) return internalErrorResponse('Upload failed')

          const message =
            body && typeof body === 'object' && 'error' in body ? body.error : 'Upload failed'
          const reason =
            body && typeof body === 'object' && 'reason' in body ? body.reason : undefined
          const code = reason
            ? REJECTION_CODE[reason]
            : uploadResponse.status === 503
              ? 'SERVICE_UNAVAILABLE'
              : 'BAD_REQUEST'
          return errorResponse(code, message, uploadResponse.status)
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
