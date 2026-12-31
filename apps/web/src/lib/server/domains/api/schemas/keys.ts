import { z } from 'zod'
import { resource } from './resource'
import { TypeIdSchema as id } from '../openapi'
import { keyCreate, keyRole, keyRename } from '../key-contract'
import { CustomRoleLockedErrorSchema, limitResponse } from './errors'

const key = z.object({
  id,
  name: z.string(),
  kind: z.enum(['personal', 'workspace']),
  keyPrefix: z.string(),
  createdById: id.nullable(),
  principalId: id,
  scopes: z.array(z.string()).nullable(),
  expiresAt: z.string().nullable(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
})
const revoked = z.object({ id, revoked: z.boolean() })
const managed = key.extend({
  role: z.object({ id, name: z.string() }).nullable(),
  creatorName: z.string().nullable(),
  creatorIsTeammate: z.boolean(),
  manageable: z.boolean(),
})
const issued = key.extend({ secret: z.string() })
const read = 'Requires read:access on a personal key and api_key.manage.'
const write = 'Requires write:access on a personal key and api_key.manage.'
const roleLimit = ' The API returns 402 if the plan blocks the selected custom role.'
const mint =
  write +
  ' The caller must hold the delegated scopes and be allowed to grant the role. The new secret is returned once.'
resource('/me/key', 'API keys', {
  delete: {
    summary: 'Revoke the calling API key',
    description:
      'Revokes only the personal or workspace key used for this request. No scope or permission is required.',
    data: revoked,
  },
})
resource('/keys', 'API keys', {
  get: {
    summary: 'List live keys and their grants without showing secrets',
    description: read,
    data: z.array(managed),
  },
  post: {
    summary: 'Create a scoped workspace key',
    description: mint + roleLimit,
    body: keyCreate,
    errors: { 402: limitResponse(CustomRoleLockedErrorSchema) },
    data: issued,
    created: true,
  },
})
resource('/keys/roles', 'API keys', {
  get: {
    summary: 'Check which roles can be assigned to a workspace key',
    description: read,
    data: z.array(
      z.object({
        id,
        key: z.string(),
        name: z.string(),
        isSystem: z.boolean(),
        grantable: z.boolean(),
        highImpact: z.boolean(),
      })
    ),
  },
})
resource('/keys/{keyId}', 'API keys', {
  get: { summary: 'Read the metadata of a key', description: read, data: key },
  patch: { summary: 'Rename a workspace key', description: write, body: keyRename, data: key },
  delete: {
    summary: 'Revoke a workspace or personal key',
    description: write,
    data: revoked,
  },
})
resource('/keys/{keyId}/rotate', 'API keys', {
  post: {
    summary: 'Rotate a workspace key and invalidate its previous secret',
    description: mint,
    data: issued,
  },
})
resource('/keys/{keyId}/role', 'API keys', {
  put: {
    summary: 'Change a workspace key’s assigned role',
    description: write + roleLimit,
    body: keyRole,
    errors: { 402: limitResponse(CustomRoleLockedErrorSchema) },
    data: key,
  },
})
