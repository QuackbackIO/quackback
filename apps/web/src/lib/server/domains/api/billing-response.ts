import { DomainException } from '@/lib/shared/errors'
import { ControlPlaneUnavailableError } from '@/lib/server/control-plane/client'
import { errorResponse, handleDomainError } from './responses'

export function billingError(error: unknown) {
  if (error instanceof ControlPlaneUnavailableError)
    return errorResponse(
      'BILLING_UNAVAILABLE',
      'Billing is unavailable. Check the review before retrying.',
      503
    )
  if (
    error instanceof DomainException &&
    /^(BILLING_|OVER_PLAN_LIMITS|OVER_FREE_LIMITS)/.test(error.code)
  )
    return errorResponse(error.code, error.message, error.statusCode)
  return handleDomainError(error)
}
