import { isValidTypeId, type SegmentId, type UserId } from '@quackback/ids'
import { claimPathIsUnsafe, getClaimByPath } from '@/lib/shared/oidc-claim-mapping'
import type { ClaimRead } from './read-sso-claims'

export function oidcSegmentAdmissionFor(providerId: string) {
  const provider = process.env.OIDC_SEGMENT_ADMISSION_PROVIDER_ID
  const claimPath = process.env.OIDC_SEGMENT_ADMISSION_CLAIM
  const segmentId = process.env.OIDC_SEGMENT_ADMISSION_SEGMENT_ID
  if (!provider && !claimPath && !segmentId) return undefined
  if (
    (process.env.QUACKBACK_TENANCY ?? 'single') !== 'single' ||
    !provider ||
    !claimPath ||
    claimPathIsUnsafe(claimPath) ||
    !segmentId ||
    !isValidTypeId(segmentId, 'segment')
  ) {
    throw new Error('Invalid OIDC segment admission configuration')
  }
  return providerId === provider ? { claimPath, segmentId: segmentId as SegmentId } : undefined
}

export function readSegmentAdmission(claims: ClaimRead, claimPath: string) {
  if (!claims.fresh) throw new Error('OIDC segment admission requires fresh claims')
  const verified = claims.profile?.emailVerified === true
  return { verified, allowed: verified && getClaimByPath(claims.claims, claimPath) === true }
}

export async function reconcileSegmentAdmission(
  userId: UserId,
  segmentId: SegmentId,
  allowed: boolean
): Promise<void> {
  const { db, eq, principal } = await import('@/lib/server/db')
  const row = await db.query.principal.findFirst({
    where: eq(principal.userId, userId),
    columns: { id: true },
  })
  if (!row) throw new Error('No principal for OIDC segment admission')
  const { reconcileSsoMemberships } =
    await import('@/lib/server/domains/segments/segment-membership.service')
  await reconcileSsoMemberships({
    principalId: row.id,
    desiredSegmentIds: allowed ? [segmentId] : [],
  })
}
