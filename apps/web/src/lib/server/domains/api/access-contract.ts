import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'
import { ALL_PERMISSIONS } from '@/lib/shared/permissions'
import { TEAM_ASSIGNMENT_METHODS } from '@/lib/shared/db-types'

const roleId = z.string().refine((id) => isValidTypeId(id, 'role'))
const permissionKeys = z.array(z.enum(ALL_PERMISSIONS)).max(256).optional()
const role = z.strictObject({
  name: z.string().trim().min(1).max(64),
  description: z.string().max(280).nullable().optional(),
  permissionKeys,
})
export const createRoleBody = role
  .extend({ duplicateFromRoleId: roleId.optional() })
  .refine((data) => !data.duplicateFromRoleId || data.permissionKeys === undefined)
export const updateRoleBody = role.partial().refine((data) => Object.keys(data).length > 0)
export const deleteRoleBody = z.strictObject({ reassignToRoleId: roleId.optional() })

export const createTeamBody = z.strictObject({
  name: z.string().trim().min(1).max(120),
  icon: z.string().max(16).nullable().optional(),
  color: z.string().max(32).nullable().optional(),
  description: z.string().max(500).nullable().optional(),
  assignmentMethod: z.enum(TEAM_ASSIGNMENT_METHODS).optional(),
})
export const updateTeamBody = createTeamBody
  .partial()
  .refine((data) => Object.keys(data).length > 0)
export const teamMembersBody = z.strictObject({
  principalIds: z.array(z.string().refine((id) => isValidTypeId(id, 'principal'))).max(5000),
})

export const inviteTeamMemberBody = z.strictObject({
  email: z.string().trim().max(254).email(),
  role: z.enum(['member', 'admin']).default('member'),
  roleId: roleId.optional(),
})
