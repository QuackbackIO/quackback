import { DomainException, ForbiddenError } from '@/lib/shared/errors'

export const ERROR_REASON_PATTERN = /^[A-Z0-9_]{1,64}$/

// A lookup can also mask a record the caller may not see. Name a missing record
// only when every caller who reaches the lookup may know whether it exists, so
// that a new code stays hidden until someone has checked it.
const PUBLIC_NOT_FOUND = new Set([
  'STATUS_NOT_FOUND',
  'TAG_NOT_FOUND',
  'TICKET_TYPE_NOT_FOUND',
  'ATTRIBUTE_NOT_FOUND',
  'SEGMENT_NOT_FOUND',
  'COMPANY_NOT_FOUND',
  'TEAM_NOT_FOUND',
  'ROLE_NOT_FOUND',
  'SLA_POLICY_NOT_FOUND',
  'WEBHOOK_NOT_FOUND',
  'WORKFLOW_NOT_FOUND',
  'INTEGRATION_NOT_FOUND',
  'STATUS_COMPONENT_NOT_FOUND',
  'STATUS_INCIDENT_NOT_FOUND',
])

// Refusals that say more about a hidden comment or identity than the message.
const PRIVATE_REFUSALS = new Set([
  'PRIVATE_COMMENT_FORBIDDEN',
  'SUPPORT_PRINCIPAL',
  'CANNOT_BLOCK_SERVICE',
])

function isPrivate({ statusCode, code }: DomainException) {
  return statusCode === 404 || code.endsWith('_NOT_FOUND')
    ? !PUBLIC_NOT_FOUND.has(code)
    : PRIVATE_REFUSALS.has(code)
}

export function refusalDetails(error: unknown, publishedCode: string) {
  // Driver and provider errors can also carry a code and a status.
  if (!(error instanceof DomainException) || error.statusCode >= 500) return
  const details: Record<string, string> = {}
  const { code } = error
  if (
    code !== publishedCode &&
    typeof code === 'string' &&
    ERROR_REASON_PATTERN.test(code) &&
    !isPrivate(error)
  ) {
    details.reason = code
  }
  if (error instanceof ForbiddenError) {
    if (error.requiredScope) details.requiredScope = error.requiredScope
    if (error.requiredPermission) details.requiredPermission = error.requiredPermission
  }
  return Object.keys(details).length ? details : undefined
}
