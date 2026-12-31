/**
 * Exercise the real HTTP handlers and their scope checks. Stub credential
 * resolution and record whether the downstream service was reached.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { personalContext } from './personal-context'
import { Route as limits } from '@/routes/api/v1/billing/limits'
import { Route as keys } from '@/routes/api/v1/keys/index'
import { Route as download } from '@/routes/api/v1/exports/$exportId.download'

const mock = vi.hoisted(() => ({
  auth: vi.fn(),
  limits: vi.fn(),
  keys: vi.fn(),
  file: vi.fn(),
}))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}))
vi.mock('../auth', async (original) => ({
  ...(await original<typeof import('../auth')>()),
  withApiKeyAuth: mock.auth,
}))
vi.mock('../limit-options', () => ({ billingLimits: mock.limits }))
vi.mock('../keys', () => ({ managedKeys: mock.keys }))
vi.mock('../exports', () => ({ downloadExport: mock.file }))

type Get = (ctx: { request: Request; params: Record<string, string> }) => Promise<Response>
async function get(route: unknown, auth: ReturnType<typeof personalContext>) {
  mock.auth.mockResolvedValueOnce(auth)
  const handler = (route as { options: { server: { handlers: { GET: Get } } } }).options.server
    .handlers.GET
  return (
    await handler({
      request: new Request('https://app.example.com/api/v1/test'),
      params: { exportId: 'local' },
    })
  ).status
}

describe('personal read gates', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mock.file.mockResolvedValue(new Response('archive'))
    mock.limits.mockResolvedValue({ choices: [] })
    mock.keys.mockResolvedValue([])
  })

  it.each([
    {
      name: 'billing limits',
      route: limits,
      scope: 'read:billing',
      permission: PERMISSIONS.BILLING_MANAGE,
      service: mock.limits,
    },
    {
      name: 'managed keys',
      route: keys,
      scope: 'read:access',
      permission: PERMISSIONS.API_KEY_MANAGE,
      service: mock.keys,
    },
  ] as const)(
    'requires the matching personal scope and permission for $name',
    async ({ route, scope, permission, service }) => {
      const allowed = personalContext([scope], permission)
      expect(await get(route, personalContext(['read:settings'], permission))).toBe(403)
      expect(await get(route, personalContext([scope], PERMISSIONS.MEMBER_VIEW))).toBe(403)
      expect(
        await get(route, { ...allowed, apiKey: { ...allowed.apiKey, kind: 'workspace' } })
      ).toBe(403)
      expect(service).not.toHaveBeenCalled()
      expect(await get(route, allowed)).toBe(200)
      expect(service).toHaveBeenCalledTimes(1)
    }
  )
  it('checks export scope before opening the archive, independently of service permissions', async () => {
    const allowed = personalContext(['read:exports'])
    expect(await get(download, personalContext(['read:access']))).toBe(403)
    expect(
      await get(download, { ...allowed, apiKey: { ...allowed.apiKey, kind: 'workspace' } })
    ).toBe(403)
    expect(mock.file).not.toHaveBeenCalled()
    expect(await get(download, allowed)).toBe(200)
    expect(mock.file).toHaveBeenCalledTimes(1)
  })
})
