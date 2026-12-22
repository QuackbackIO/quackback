import { teamGrantPermissions } from '@/lib/server/domains/api/team-grants'
import type { InviteId, RoleId } from '@quackback/ids'
import type { z } from 'zod'
import { and, db, desc, eq, gt, invitation, principal } from '@/lib/server/db'
import { ForbiddenError, NotFoundError } from '@/lib/shared/errors'
import { addTeamMembers } from '@/lib/server/domains/principals/team-additions'
import {
  cancelTeamInvitation,
  resendTeamInvitation,
} from '@/lib/server/domains/principals/team-invitation-lifecycle'
import type { TeamGranter } from '@/lib/server/domains/principals/team-invitation'
import { invitationCopyInMainLanguage } from '@/lib/server/domains/onboarding/onboarding-email-copy'
import { apiKeyAuditActor, type ApiAuthContext } from './auth'
import type { inviteTeamMemberBody } from './access-contract'
import { parseTypeId } from './validation'

export async function pendingInvitations() {
  const { id, email, name, role, roleId, createdAt, expiresAt, lastSentAt } = invitation
  return db
    .select({ id, email, name, role, roleId, createdAt, expiresAt, lastSentAt })
    .from(invitation)
    .where(
      and(eq(invitation.kind, 'team'), eq(invitation.status, 'pending'), gt(expiresAt, new Date()))
    )
    .orderBy(desc(createdAt), desc(id))
}

async function context(auth: ApiAuthContext) {
  if (!auth.scopePrincipalId || auth.apiKey.kind !== 'personal')
    throw new ForbiddenError('FORBIDDEN', 'A personal key is required')
  const [member, workspace] = await Promise.all([
    db.query.principal.findFirst({
      where: eq(principal.id, auth.scopePrincipalId),
      with: { user: true },
    }),
    db.query.settings.findFirst({ columns: { name: true } }),
  ])
  if (!member?.user || member.type !== 'user')
    throw new ForbiddenError('FORBIDDEN', 'A current teammate is required')
  if (!workspace) throw new NotFoundError('SETTINGS_NOT_FOUND', 'Workspace not found')
  const granter: TeamGranter = {
    principalId: member.id,
    userId: member.user.id,
    name: member.user.name,
    role: auth.role,
    permissions: teamGrantPermissions(auth),
  }
  return { workspace, granter }
}

export async function inviteTeamMember(
  auth: ApiAuthContext,
  input: z.infer<typeof inviteTeamMemberBody>,
  headers: Headers
) {
  const { workspace, granter } = await context(auth)
  const { invited } = await addTeamMembers(
    {
      principalIds: [],
      emails: [input.email],
      role: input.role,
      roleId: input.roleId as RoleId | undefined,
    },
    granter,
    {
      workspace,
      actor: apiKeyAuditActor(auth),
      headers,
      invitationCopy: await invitationCopyInMainLanguage(granter.name, null, workspace.name),
    }
  )
  return invited[0]
}
export async function cancelInvitation(id: string) {
  return cancelTeamInvitation(parseTypeId<InviteId>(id, 'invite', 'invitation ID'))
}
export async function resendInvitation(auth: ApiAuthContext, id: string) {
  const invitationId = parseTypeId<InviteId>(id, 'invite', 'invitation ID')
  const { workspace, granter } = await context(auth)
  return resendTeamInvitation(invitationId, granter, workspace.name)
}
