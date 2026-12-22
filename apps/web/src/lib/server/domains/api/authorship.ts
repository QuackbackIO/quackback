import type { PrincipalId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ForbiddenError } from '@/lib/shared/errors'
import { assertApiPermissions, type ApiAuthContext } from './auth'
import { parseOptionalTypeId } from './validation'

// Authorship and the original timestamp are migration metadata. Silently
// dropping either would credit a new record to the caller or the wrong date.
export function importAuthorship(
  auth: ApiAuthContext,
  input: { authorPrincipalId?: string; createdAt?: string }
) {
  if (input.authorPrincipalId !== undefined || input.createdAt !== undefined) {
    if (auth.role !== 'admin')
      throw new ForbiddenError(
        'FORBIDDEN',
        'Author and original date overrides require an admin key with post.set_author'
      )
    assertApiPermissions(auth, [PERMISSIONS.POST_SET_AUTHOR])
  }
  return {
    overridePrincipalId: parseOptionalTypeId<PrincipalId>(
      input.authorPrincipalId,
      'principal',
      'authorPrincipalId'
    ),
    createdAt: input.createdAt ? new Date(input.createdAt) : undefined,
  }
}
