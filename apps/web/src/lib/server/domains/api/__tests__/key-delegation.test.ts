import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { handleDomainError } from '../responses'
import { personalContext } from './personal-context'
import { teamGrantPermissions } from '../team-grants'
import { keyCreate } from '../key-contract'
import { issue, changeRole, managedKeys, rotate } from '../keys'

const service = vi.hoisted(() => ({
  createApiKey: vi.fn(),
  getApiKeyById: vi.fn(),
  rotateApiKey: vi.fn(),
  setWorkspaceKeyRole: vi.fn(),
  listManagedApiKeys: vi.fn(),
  recordAuditEvent: vi.fn(),
}))
vi.mock('@/lib/server/domains/api-keys/api-key.service', () => service)
vi.mock('@/lib/server/domains/api-keys/api-key-management', () => service)
vi.mock('@/lib/server/audit/log', () => service)

const auth = personalContext(['write:access', 'write:article'], PERMISSIONS.API_KEY_MANAGE)
const roleId = createId('role')
const headers = new Headers()
const base = {
  id: createId('api_key'),
  name: 'Reader',
  kind: 'workspace',
  keyPrefix: 'test',
  scopes: ['read:article'],
  expiresAt: null,
}
beforeEach(() => {
  vi.resetAllMocks()
})

describe('delegation from the API key management routes', () => {
  it('issues a narrower grant to the workspace and keeps the one-time value out of the audit', async () => {
    const input = keyCreate.parse({ roleId, name: base.name, scopes: base.scopes })
    service.createApiKey.mockResolvedValue({ apiKey: base, plainTextKey: 'example-once' })
    const result = await issue(auth, input, headers)
    expect(service.createApiKey).toHaveBeenCalledWith(
      { ...input, kind: 'workspace', expiresAt: null },
      auth.scopePrincipalId,
      { role: auth.role, permissions: teamGrantPermissions(auth) }
    )
    expect(result.secret).toBe('example-once')
    expect(service.recordAuditEvent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        event: 'api_key.created',
        target: { type: 'api_key', id: base.id },
        after: expect.objectContaining({ scopes: base.scopes }),
      })
    )
    expect(JSON.stringify(service.recordAuditEvent.mock.calls)).not.toContain('example-once')
  })

  it('rejects personal grants and a past expiry before creating a workspace key', async () => {
    for (const scope of ['write:access', 'write:billing', 'read:account', 'read:exports']) {
      expect(keyCreate.safeParse({ roleId, name: base.name, scopes: [scope] }).success).toBe(false)
    }
    await expect(
      issue(
        auth,
        {
          name: base.name,
          roleId,
          scopes: ['read:article'],
          expiresAt: '2000-01-01T00:00:00.000Z',
        },
        headers
      )
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(service.createApiKey).not.toHaveBeenCalled()
  })

  it('checks all requested domains on issuance', async () => {
    const response = await issue(
      auth,
      { name: base.name, roleId, scopes: ['read:article', 'read:chat'] },
      headers
    ).catch(handleDomainError)
    if (!(response instanceof Response)) throw new Error('Expected a refusal')
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({
      error: {
        code: 'GRANT_CEILING',
        message: 'A delegated scope exceeds this key’s access',
        details: { requiredScope: 'read:chat' },
      },
    })
    expect(service.createApiKey).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'broader domain', scopes: ['read:article', 'read:chat'] },
    { name: 'legacy', scopes: null },
    { name: 'empty', scopes: [] },
  ])('marks a $name key unmanageable and refuses rotation and role changes', async ({ scopes }) => {
    const row = { ...base, scopes, manageable: true }
    service.listManagedApiKeys.mockResolvedValue([row])
    service.getApiKeyById.mockResolvedValue(row)
    expect(await managedKeys(auth)).toEqual([{ ...row, manageable: false }])
    const denied = await rotate(auth, base.id, headers).catch(handleDomainError)
    if (!(denied instanceof Response)) throw new Error('Expected a refusal')
    // A refused rotation must not disclose the target key's stored grants.
    expect((await denied.json()).error).toEqual({
      code: 'GRANT_CEILING',
      message: 'A delegated scope exceeds this key’s access',
    })
    await expect(changeRole(auth, base.id, { roleId }, headers)).rejects.toMatchObject({
      code: 'GRANT_CEILING',
    })
    expect(service.rotateApiKey).not.toHaveBeenCalled()
    expect(service.setWorkspaceKeyRole).not.toHaveBeenCalled()
    expect(service.recordAuditEvent).not.toHaveBeenCalled()
  })
})
