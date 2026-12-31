/**
 * The API key's holder as the author of a comment it posts with a status
 * change, and as the actor its access checks see, the way
 * POST /posts/:id/comments builds them.
 */
import { InternalError } from '@/lib/shared/errors'
import type { Role } from '@/lib/server/policy/types'
import type { withApiKeyAuth } from './auth'

export async function apiCommentAuthor(auth: Awaited<ReturnType<typeof withApiKeyAuth>>) {
  const { db, principal, eq } = await import('@/lib/server/db')
  const { segmentIdsForPrincipal } =
    await import('@/lib/server/domains/segments/segment-membership.service')
  const [record, segmentIds] = await Promise.all([
    db.query.principal.findFirst({
      where: eq(principal.id, auth.principalId),
      columns: { id: true, displayName: true, role: true, type: true },
      with: { user: { columns: { id: true, name: true, email: true } } },
    }),
    segmentIdsForPrincipal(auth.principalId),
  ])
  if (!record) {
    throw new InternalError('PRINCIPAL_NOT_FOUND', 'Principal record missing for verified API key')
  }
  return {
    author: {
      principalId: auth.principalId,
      userId: record.user?.id,
      displayName: record.displayName ?? undefined,
      name: record.user?.name,
      email: record.user?.email ?? undefined,
      role: record.role as Role,
    },
    actor: {
      principalId: auth.principalId,
      role: auth.role as Role,
      principalType: record.type === 'service' ? ('service' as const) : ('user' as const),
      segmentIds,
      permissions: auth.permissions,
    },
  }
}
