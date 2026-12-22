import { beforeEach, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS as P, type PermissionKey } from '@/lib/shared/permissions'
import type { ApiKeyScope } from '@/lib/shared/api-key-scopes'
import { personalContext } from './personal-context'
import { Route } from '@/routes/api/v1/imports/websites'

const m = vi.hoisted(() => ({ key: vi.fn(), authority: vi.fn(), stageWebsite: vi.fn() }))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}))
vi.mock('@/lib/server/domains/api-keys/api-key.service', () => ({ verifyApiKey: m.key }))
vi.mock('@/lib/server/domains/api-keys/api-key-authority', () => ({
  resolveApiKeyAuthority: m.authority,
}))
vi.mock('../rate-limit', () => ({
  getClientIp: () => '127.0.0.1',
  checkRateLimit: async () => ({ allowed: true }),
}))
vi.mock('../../import/website/stage', () => ({ stageWebsite: m.stageWebsite }))

const scopes: ApiKeyScope[] = ['write:settings', 'write:article']
const permissions: PermissionKey[] = [P.SETTINGS_MANAGE, P.HELP_CENTER_MANAGE]
const plan = {
  version: 1,
  workspaceId: createId('workspace'),
  root: 'https://docs.example.org/guides/',
  adapter: 'docusaurus',
  account: 'a'.repeat(64),
  mappingDigest: 'b'.repeat(64),
  categoryId: createId('kb_category'),
  authorId: createId('principal'),
}
type Handler = (event: { request: Request }) => Promise<Response>
const handler = (Route as unknown as { options: { server: { handlers: { POST: Handler } } } })
  .options.server.handlers.POST
async function call(grants: ApiKeyScope[], held: PermissionKey[], data: unknown = plan) {
  const auth = personalContext(grants, ...held)
  m.key.mockResolvedValueOnce(auth.apiKey)
  m.authority.mockResolvedValueOnce(auth)
  const request = new Request('https://workspace.example.org/api/v1/imports/websites', {
    method: 'POST',
    headers: { authorization: 'Bearer synthetic', 'content-type': 'application/json' },
    body: JSON.stringify(data),
  })
  const response = await handler({ request })
  return { request, response, auth }
}
beforeEach(() => vi.resetAllMocks())
it('uses the reviewed source and the destination account', async () => {
  m.stageWebsite.mockResolvedValue({ review: null })
  const { response, auth } = await call(scopes, permissions)
  expect(response.status).toBe(200)
  expect(m.stageWebsite).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ principalId: auth.principalId }),
    plan
  )
})
it.each(scopes)('requires %s before decoding a website plan', async (scope) => {
  const { response, request } = await call(
    scopes.filter((s) => s !== scope).concat(['read:article', 'read:settings']),
    permissions
  )
  expect(response.status).toBe(403)
  expect(request.bodyUsed).toBe(false)
  expect(m.stageWebsite).not.toHaveBeenCalled()
})
it.each(permissions)('requires %s before decoding a website plan', async (permission) => {
  const { response, request } = await call(
    scopes,
    permissions.filter((p) => p !== permission)
  )
  expect(response.status).toBe(403)
  expect(request.bodyUsed).toBe(false)
  expect(m.stageWebsite).not.toHaveBeenCalled()
})
it.each([
  ['local-only options', { ...plan, files: ['example.md'] }, 400, 'INVALID_IMPORT'],
  ['oversized requests', { ...plan, root: 'x'.repeat(8193) }, 413, 'IMPORT_TOO_LARGE'],
  ['invalid destinations', { ...plan, categoryId: plan.authorId }, 400, 'INVALID_IMPORT'],
] as const)('rejects %s before discovery', async (_reason, data, status, code) => {
  const { response } = await call(scopes, permissions, data)
  expect(response.status).toBe(status)
  expect(await response.json()).toMatchObject({ error: { code } })
  expect(m.stageWebsite).not.toHaveBeenCalled()
})
