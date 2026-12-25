import { z } from 'zod'
import { resource } from './resource'
import {
  CustomRoleLimitErrorSchema,
  CustomRoleLockedErrorSchema,
  limitResponse,
  SeatLimitErrorSchema,
  TeamInviteLimitErrorSchema,
} from './errors'
import { TypeIdSchema as id } from '../openapi'
import {
  createRoleBody,
  updateRoleBody,
  deleteRoleBody,
  createTeamBody,
  updateTeamBody,
  teamMembersBody,
  inviteTeamMemberBody,
} from '../access-contract'

const role = z.object({
  id,
  key: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  isSystem: z.boolean(),
  permissionKeys: z.array(z.string()),
  newPermissionKeys: z.array(z.string()),
  memberCount: z.number(),
  updatedAt: z.string(),
})
const team = z.object({
  id,
  name: z.string(),
  icon: z.string().nullable(),
  color: z.string().nullable(),
  description: z.string().nullable(),
  isDefault: z.boolean(),
  assignmentMethod: z.string(),
  memberCount: z.number(),
})
const member = z.object({
  principalId: id,
  name: z.string().nullable(),
  email: z.string().nullable(),
})
const removed = z.object({ id, deleted: z.boolean() })
const read = 'Requires a personal key with read:access and the corresponding workspace permission.'
const write =
  'Requires a personal key with write:access and the corresponding workspace permission.'
resource('/me/permissions', 'Access', {
  get: {
    summary: 'Inspect effective permissions for this key',
    description:
      'Checks scopes and the current role. Individual records, plan restrictions and feature switches still apply.',
    data: z.array(
      z.object({
        permission: z.string(),
        category: z.string(),
        scope: z.string(),
        permissionHeld: z.boolean(),
        scopeHeld: z.boolean(),
        allowed: z.boolean(),
      })
    ),
  },
})
resource('/roles', 'Access', {
  get: {
    summary: 'List workspace roles, grants and holder counts',
    description: read,
    data: z.array(role),
  },
  post: {
    summary: 'Create or duplicate a custom role within your grant ceiling',
    description: write + ' The API returns 402 if the workspace has reached its custom role limit.',
    body: createRoleBody,
    errors: { 402: limitResponse(CustomRoleLimitErrorSchema) },
    data: role.extend({ droppedKeys: z.array(z.string()) }),
    created: true,
  },
})
resource('/roles/{roleId}', 'Access', {
  get: { summary: 'Read a role and its permissions', description: read, data: role },
  patch: {
    summary: 'Change a custom role or replace its permission list',
    description: write + ' The API returns 402 if the plan locks custom roles.',
    body: updateRoleBody,
    errors: { 402: limitResponse(CustomRoleLockedErrorSchema) },
    data: role,
  },
  delete: {
    summary: 'Delete a custom role and optionally reassign its holders',
    description:
      write +
      ' The API returns 402 if a member would gain a locked custom role. Choose a built-in role other than Owner.',
    body: deleteRoleBody,
    errors: { 402: limitResponse(CustomRoleLockedErrorSchema) },
    data: removed.extend({ reassignedCount: z.number() }),
  },
})
resource('/teams', 'Teams', {
  get: {
    summary: 'List teams with assignment methods and member counts',
    description: read,
    data: z.array(team),
  },
  post: {
    summary: 'Create a team',
    description: write,
    body: createTeamBody,
    data: team,
    created: true,
  },
})
resource('/teams/{teamId}', 'Teams', {
  get: { summary: 'Read a team and assignment settings', description: read, data: team },
  patch: { summary: 'Update a team', description: write, body: updateTeamBody, data: team },
  delete: { summary: 'Remove a team', description: write, data: removed },
})
resource('/teams/{teamId}/members', 'Teams', {
  get: { summary: 'List a team’s current members', description: read, data: z.array(member) },
  put: {
    summary: 'Replace the entire membership of a team',
    description: write,
    body: teamMembersBody,
    data: z.object({ id, principalIds: z.array(id) }),
  },
})
resource('/teams/{teamId}/default', 'Teams', {
  post: { summary: 'Make this the default team for new teammates', description: write, data: team },
})

const sent = z.object({
  invitationId: id,
  emailSent: z.boolean(),
  inviteLink: z.string().optional(),
})
resource('/invitations', 'Access', {
  get: {
    summary: 'List pending team invitations without sign-in links',
    description: read,
    data: z.array(
      z.object({
        id,
        email: z.string(),
        name: z.string().nullable(),
        role: z.string().nullable(),
        roleId: id.nullable(),
        createdAt: z.string(),
        expiresAt: z.string(),
        lastSentAt: z.string().nullable(),
      })
    ),
  },
  post: {
    summary: 'Invite a teammate by email and reserve a seat',
    description:
      write +
      ' A fallback invitation link is private. The API returns 402 if no seats are available, the workspace has reached its daily team invitation limit or the plan blocks the selected custom role.',
    body: inviteTeamMemberBody,
    errors: {
      402: limitResponse(
        z.union([SeatLimitErrorSchema, TeamInviteLimitErrorSchema, CustomRoleLockedErrorSchema])
      ),
    },
    data: sent.extend({ email: z.string() }),
    created: true,
  },
})
resource('/invitations/{invitationId}', 'Access', {
  delete: {
    summary: 'Cancel a pending team invitation and revoke its sign-in links',
    description: write,
    data: z.object({ invitationId: id }),
  },
})
resource('/invitations/{invitationId}/resend', 'Access', {
  post: {
    summary: 'Send another invitation email and extend a pending invitation',
    description:
      write +
      ' A fallback invitation link is private. The API returns 402 if the workspace has reached its daily team invitation limit or the plan blocks the custom role on this invitation.',
    errors: {
      402: limitResponse(z.union([TeamInviteLimitErrorSchema, CustomRoleLockedErrorSchema])),
    },
    data: sent,
  },
})
