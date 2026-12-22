import type { PrincipalId, UserId } from '@quackback/ids'
import { db, principal, eq } from '@/lib/server/db'
import {
  fetchWorkspaceOwnerEmail,
  fetchOwnerWorkspaces,
  openOwnerWorkspace,
} from '@/lib/server/control-plane/client'
import { isTeamMember } from '@/lib/shared/roles'
import { readSeatPause } from '@/lib/server/domains/plan-limits/plan-limits.service'
import { ForbiddenError } from '@/lib/shared/errors'
import { getCloudConfig } from './cloud.service'

export interface OwnerIdentity {
  user: { id: UserId; email: string | null }
  principal: { id: PrincipalId }
}

/** The control plane authenticates the installation. Only this application
 * knows which teammate is asking to act as its owner. Never rely on the
 * session email alone, an Owner preset or a settings grant for this check. */
// Leaving uses the current verified identity even if the seat is paused.
// Owner operations also require an active seat in verifiedOwner below.
export async function verifiedTeamEmail(actor: OwnerIdentity) {
  const person = await db.query.principal.findFirst({
    where: eq(principal.id, actor.principal.id),
    with: { user: true },
  })
  if (
    !actor.user.email ||
    person?.type !== 'user' ||
    !isTeamMember(person.role) ||
    person.blockedAt !== null ||
    person.userId !== actor.user.id ||
    !person.user?.emailVerified ||
    !person.user.email
  )
    return null
  const email = person.user.email.trim().toLowerCase()
  return email && actor.user.email.trim().toLowerCase() === email ? email : null
}
export async function verifiedOwner(actor: OwnerIdentity) {
  const email = await verifiedTeamEmail(actor)
  if (!email || (await readSeatPause(actor.principal.id))) return false
  const cloud = await getCloudConfig()
  if (!cloud.enabled || !(cloud.canUpgrade || cloud.canManageBilling)) return false
  const owner = await fetchWorkspaceOwnerEmail()
  return owner?.trim().toLowerCase() === email
}
export async function requireVerifiedOwner(actor: OwnerIdentity) {
  if (!(await verifiedOwner(actor)))
    throw new ForbiddenError(
      'OWNER_REQUIRED',
      'Only the verified workspace owner can perform this action.'
    )
}
export async function ownedWorkspaces(actor: OwnerIdentity) {
  if (!(await verifiedOwner(actor))) return []
  const list = await fetchOwnerWorkspaces()
  // Re-check after the round trip in case the control-plane owner changed.
  return list.length && !(await verifiedOwner(actor)) ? [] : list
}
export async function ownerHandoff(actor: OwnerIdentity, instanceId: string) {
  await requireVerifiedOwner(actor)
  const url = await openOwnerWorkspace(instanceId)
  await requireVerifiedOwner(actor)
  return { url }
}
