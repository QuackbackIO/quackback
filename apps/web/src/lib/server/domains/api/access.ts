import { teamGrantPermissions } from '@/lib/server/domains/api/team-grants'
import type { RoleId, TeamId, PrincipalId } from '@quackback/ids'
import type { z } from 'zod'
import { ForbiddenError, NotFoundError, ValidationError } from '@/lib/shared/errors'
import {
  listRoles,
  createRole,
  updateRole,
  deleteRole,
} from '@/lib/server/domains/roles/role.service'
import {
  listTeams,
  getTeam,
  countTeamMembers,
  listTeamMembers,
  setTeamMembers,
  createTeam,
  updateTeam,
  deleteTeam,
  setDefaultTeam,
  type Team,
} from '@/lib/server/domains/teams'
import { apiKeyAuditActor, type ApiAuthContext } from './auth'
import { parseTypeId } from './validation'
import type {
  createRoleBody,
  updateRoleBody,
  deleteRoleBody,
  createTeamBody,
  updateTeamBody,
  teamMembersBody,
} from './access-contract'

export { effectivePermissions } from './identity'

// The actual teammate must be passed for the editor's held-role lock. The
// audit actor remains the API key, as on other REST routes.
function editor(auth: ApiAuthContext) {
  if (!auth.scopePrincipalId || auth.apiKey.kind !== 'personal')
    throw new ForbiddenError('FORBIDDEN', 'Personal access is required')
  return { principalId: auth.scopePrincipalId, permissions: teamGrantPermissions(auth) }
}
const asRole = (id: string) => parseTypeId<RoleId>(id, 'role', 'role ID')
const asTeam = (id: string) => parseTypeId<TeamId>(id, 'team', 'team ID')

export const rolesForApi = listRoles
export async function roleForApi(id: string) {
  const roleId = asRole(id)
  const role = (await listRoles()).find((row) => row.id === roleId)
  if (!role) throw new NotFoundError('ROLE_NOT_FOUND', 'Role not found')
  return role
}
export async function createApiRole(
  auth: ApiAuthContext,
  input: z.infer<typeof createRoleBody>,
  headers: Headers
) {
  const { role, droppedKeys } = await createRole(
    {
      ...input,
      duplicateFromRoleId: input.duplicateFromRoleId
        ? asRole(input.duplicateFromRoleId)
        : undefined,
    },
    editor(auth),
    { actor: apiKeyAuditActor(auth), headers }
  )
  return { ...role, droppedKeys }
}
export async function updateApiRole(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof updateRoleBody>,
  headers: Headers
) {
  return updateRole(asRole(id), input, editor(auth), { actor: apiKeyAuditActor(auth), headers })
}
export async function deleteApiRole(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof deleteRoleBody>,
  headers: Headers
) {
  const roleId = asRole(id)
  const reassignToRoleId = input.reassignToRoleId ? asRole(input.reassignToRoleId) : undefined
  if (roleId === reassignToRoleId)
    throw new ValidationError('VALIDATION_ERROR', 'Cannot reassign a role to itself')
  const result = await deleteRole(roleId, { reassignToRoleId }, editor(auth), {
    actor: apiKeyAuditActor(auth),
    headers,
  })
  return { id: roleId, deleted: true, ...result }
}

function teamRecord(team: Team, memberCount: number) {
  const { id, name, description, color, icon, isDefault, assignmentMethod } = team
  return { id, name, description, color, icon, isDefault, assignmentMethod, memberCount }
}
export async function teamsForApi() {
  return (await listTeams()).map((t) => teamRecord(t, t.memberCount))
}
export async function teamForApi(id: string) {
  const teamId = asTeam(id)
  const [team, count] = await Promise.all([getTeam(teamId), countTeamMembers(teamId)])
  return teamRecord(team, count)
}
export async function createApiTeam(input: z.infer<typeof createTeamBody>) {
  return teamRecord(await createTeam(input), 0)
}
export async function updateApiTeam(id: string, input: z.infer<typeof updateTeamBody>) {
  const teamId = asTeam(id)
  return teamRecord(await updateTeam(teamId, input), await countTeamMembers(teamId))
}
export async function defaultApiTeam(id: string) {
  const teamId = asTeam(id)
  return teamRecord(await setDefaultTeam(teamId), await countTeamMembers(teamId))
}
export async function deleteApiTeam(id: string) {
  const teamId = asTeam(id)
  await deleteTeam(teamId)
  return { id: teamId, deleted: true }
}
export async function teamMembersForApi(id: string) {
  const teamId = asTeam(id)
  await getTeam(teamId)
  return listTeamMembers(teamId)
}
export async function replaceApiMembers(id: string, input: z.infer<typeof teamMembersBody>) {
  const teamId = asTeam(id)
  const principalIds = [...new Set(input.principalIds)] as PrincipalId[]
  await setTeamMembers(teamId, principalIds)
  return { id: teamId, principalIds }
}
