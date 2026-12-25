import { DomainException } from '@/lib/shared/errors'
import { errorResponse, handleDomainError } from '@/lib/server/domains/api/responses'

// Clients can repair a mapping from a stable code and a one-based record
// number. Never return a schema failure or arbitrary error cause with source data.
export function reviewErrorResponse(error: unknown) {
  if (
    error instanceof DomainException &&
    /^(?:INVALID_IMPORT(?:_ROW)?|IMPORT_[A-Z_]+|BOARD_READ_ONLY)$/.test(error.code) &&
    error.statusCode >= 400 &&
    error.statusCode < 500
  ) {
    const cause = error.cause
    const n = cause && typeof cause === 'object' && 'record' in cause ? cause.record : undefined
    const details =
      typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? { record: n } : undefined
    return errorResponse(
      error.code,
      error.message,
      error.code === 'IMPORT_TOO_LARGE' ? 413 : error.statusCode,
      details
    )
  }
  return handleDomainError(error)
}
