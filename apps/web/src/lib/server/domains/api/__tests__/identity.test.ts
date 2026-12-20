import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS, PERMISSION_CATALOGUE } from '@/lib/shared/permissions'
import { Route } from '@/routes/api/v1/me'
import { Route as PermissionRoute } from '@/routes/api/v1/me.permissions'

const { verify, resolve, workspace } = vi.hoisted(() => ({
  verify: vi.fn(),
  resolve: vi.fn(),
  workspace: vi.fn(),
}))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: { query: { settings: { findFirst: workspace } } },
}))
vi.mock('@/lib/server/domains/api-keys/api-key.service', () => ({ verifyApiKey: verify }))
vi.mock('@/lib/server/domains/api-keys/api-key-authority', () => ({
  resolveApiKeyAuthority: resolve,
}))
vi.mock('@/lib/server/domains/api/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 50 }),
  getClientIp: () => '127.0.0.1',
}))

const workspaceId = createId('workspace')
const principalId = createId('principal')
const owner = createId('principal')
const key = {
  id: createId('api_key'),
  principalId,
  kind: 'personal',
  createdById: owner,
  keyPrefix: 'qb_hidden',
  name: 'Private key name',
  scopes: ['read:feedback'],
}
const authority = {
  role: 'admin',
  permissions: new Set([PERMISSIONS.POST_VIEW_PRIVATE, PERMISSIONS.SETTINGS_MANAGE]),
  principal: null,
  scopePrincipalId: owner,
}

async function get(permissions = false) {
  const route = permissions ? PermissionRoute : Route
  const url = 'https://feedback.example.org/api/v1/me' + (permissions ? '/permissions' : '')
  const request = new Request(url, {
    headers: { Authorization: 'Bearer qb_test' },
  })
  type Handler = (ctx: { request: Request }) => Promise<Response>
  return (
    route.options as unknown as { server: { handlers: { GET: Handler } } }
  ).server.handlers.GET({ request })
}

describe('GET /me', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    verify.mockResolvedValue(key)
    resolve.mockResolvedValue(authority)
    workspace.mockResolvedValue({ id: workspaceId })
  })

  it('returns only the identity and scope-limited authority of a personal key', async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    const body = await response.json()
    expect(body.data).toMatchObject({
      workspaceId,
      principalId,
      scopePrincipalId: owner,
      keyKind: 'personal',
      scopes: ['read:feedback'],
      capabilities: {
        feedbackRead: true,
        messengerChange: false,
        articleRead: false,
        ticketRead: false,
        changelogRead: false,
      },
    })
    expect(JSON.stringify(body)).not.toMatch(/qb_test|qb_hidden|Private key name|api_key_/)
    expect(workspace).toHaveBeenCalledWith({ columns: { id: true } })
  })

  it('documents every capability flag it returns', async () => {
    const { generateOpenAPISpec } = await import('@/lib/server/domains/api/openapi')
    await import('@/lib/server/domains/api/schemas')
    const spec = generateOpenAPISpec() as unknown as {
      paths: Record<string, { get: { responses: Record<string, unknown> } }>
    }
    const documented = (
      spec.paths['/me'].get.responses['200'] as {
        content: {
          'application/json': {
            schema: {
              properties: { data: { properties: { capabilities: { properties: object } } } }
            }
          }
        }
      }
    ).content['application/json'].schema.properties.data.properties.capabilities.properties
    const returned = (await (await get()).json()).data.capabilities
    expect(Object.keys(documented).sort()).toEqual(Object.keys(returned).sort())
  })

  it('reports a workspace key separately from its creator, and preserves null scopes', async () => {
    verify.mockResolvedValue({ ...key, kind: 'workspace', scopes: null })
    resolve.mockResolvedValue({ ...authority, scopePrincipalId: undefined })
    const body = await (await get()).json()
    expect(body.data).toMatchObject({
      keyKind: 'workspace',
      principalId,
      scopePrincipalId: null,
      scopes: null,
      capabilities: { feedbackRead: true, messengerChange: true, ticketRead: false },
    })
    expect(JSON.stringify(body)).not.toContain(owner)
  })

  it('explains permissions and key scopes independently for every catalogue entry', async () => {
    const response = await get(true)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    const body = await response.json()
    expect(body.data.map((row: { permission: string }) => row.permission)).toEqual(
      PERMISSION_CATALOGUE.map(({ key }) => key)
    )
    expect(body.data).toEqual(
      expect.arrayContaining([
        {
          permission: 'post.view_private',
          category: 'feedback',
          scope: 'read:feedback',
          permissionHeld: true,
          scopeHeld: true,
          allowed: true,
        },
        {
          permission: 'settings.manage',
          category: 'workspace',
          scope: 'write:settings',
          permissionHeld: true,
          scopeHeld: false,
          allowed: false,
        },
        {
          permission: 'ticket.view',
          category: 'support',
          scope: 'read:chat',
          permissionHeld: false,
          scopeHeld: false,
          allowed: false,
        },
        {
          permission: 'comment.view_private',
          category: 'feedback',
          scope: 'read:feedback',
          permissionHeld: false,
          scopeHeld: true,
          allowed: false,
        },
      ])
    )
    expect(JSON.stringify(body)).not.toMatch(
      /qb_test|qb_hidden|Private key name|api_key_|principal_/
    )
    expect(workspace).not.toHaveBeenCalled()
  })

  it('respects implied read scopes and the role limit on legacy grants', async () => {
    for (const scopes of [['write:settings'], null]) {
      verify.mockResolvedValue({ ...key, scopes })
      const { data } = await (await get(true)).json()
      expect(data).toContainEqual(
        expect.objectContaining({ permission: 'settings.manage', scopeHeld: true, allowed: true })
      )
      expect(data).toContainEqual(
        expect.objectContaining({ permission: 'webhook.view', scopeHeld: true, allowed: false })
      )
    }
  })

  it('reports billing only for a personal key with an explicit billing grant', async () => {
    const billing = { ...authority, permissions: new Set([PERMISSIONS.BILLING_MANAGE]) }
    resolve.mockResolvedValue(billing)
    const cases = [
      [{ ...key, scopes: ['write:billing'] }, billing, true, true],
      [{ ...key, scopes: ['read:billing'] }, billing, true, false],
      [{ ...key, scopes: null }, billing, false, false],
      [{ ...key, kind: 'workspace', scopes: ['write:billing'] }, billing, false, false],
      [
        { ...key, scopes: ['write:billing'] },
        { ...billing, scopePrincipalId: undefined },
        false,
        false,
      ],
      [{ ...key, scopes: ['write:billing'] }, { ...billing, permissions: new Set() }, false, false],
    ] as const
    for (const [grant, resolved, billingRead, billingManage] of cases) {
      verify.mockResolvedValue(grant)
      resolve.mockResolvedValue(resolved)
      const { data } = await (await get()).json()
      expect(data.capabilities).toMatchObject({ billingRead, billingManage })
      const rows = (await (await get(true)).json()).data
      expect(rows).toContainEqual(
        expect.objectContaining({
          permission: 'billing.manage',
          scope: 'write:billing',
          allowed: billingManage,
        })
      )
    }
  })

  it('returns no permission list after revocation or with no general API grant', async () => {
    verify.mockResolvedValueOnce(null)
    expect((await get(true)).status).toBe(401)
    verify.mockResolvedValueOnce({ ...key, scopes: [] })
    const rejected = await get(true)
    expect(rejected.status).toBe(403)
    expect(await rejected.json()).not.toHaveProperty('data')
  })

  it('rejects internal-only and malformed grants before reading the workspace', async () => {
    verify.mockResolvedValue({ ...key, scopes: [] })
    expect((await get()).status).toBe(403)
    expect(workspace).not.toHaveBeenCalled()
  })

  it('reports a missing workspace as not found in plain words', async () => {
    workspace.mockResolvedValue(undefined)
    const response = await get()
    expect(response.status).toBe(404)
    expect((await response.json()).error).toMatchObject({
      code: 'NOT_FOUND',
      message: 'Workspace not found',
    })
  })

  it('intersects the current permission set with the stored scope', async () => {
    resolve.mockResolvedValue({ ...authority, permissions: new Set() })
    expect((await (await get()).json()).data.capabilities.feedbackRead).toBe(false)
  })

  it('refuses a revoked key and a paused owner before reading workspace data', async () => {
    verify.mockResolvedValueOnce(null)
    expect((await get()).status).toBe(401)
    resolve.mockResolvedValueOnce(null)
    expect((await get()).status).toBe(401)
    expect(workspace).not.toHaveBeenCalled()
  })
})
