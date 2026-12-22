import { DomainException } from '@/lib/shared/errors'
import { errorResponse, handleDomainError } from './responses'

// The existing /me endpoint uses NOT_FOUND for a missing workspace.
// Only the workspace action endpoints expose these more specific codes.
export function workspaceErrorResponse(error: unknown) {
  if (
    error instanceof DomainException &&
    (error.code === 'WORKSPACE_NOT_FOUND' || error.code === 'ADMIN_REQUIRED')
  )
    return errorResponse(error.code, error.message, error.statusCode)
  return handleDomainError(error)
}
