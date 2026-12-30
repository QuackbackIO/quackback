import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { resetConfig } from '@/lib/server/config'
import { PERMISSIONS, PERMISSION_CATALOGUE } from '@/lib/shared/permissions'
import { WORKSPACE_EXPORT_PERMISSIONS } from '@/lib/shared/workspace-export-access'
import { storedCloud } from '../../settings/cloud/__tests__/cloud-fixture'
import { Route as PermissionRoute } from '@/routes/api/v1/me.permissions'
import { Route } from '@/routes/api/v1/me'

const { verify, resolve, workspace, provisioned } = vi.hoisted(() => ({
  verify: vi.fn(),
  resolve: vi.fn(),
  workspace: vi.fn(),
  provisioned: vi.fn(async () => false),
}))
vi.mock('@/lib/server/workspaces/provenance', () => ({ isProvisionedWorkspace: provisioned }))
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

function setBillingChanges(value: string | undefined) {
  vi.stubEnv('QUACKBACK_API_BILLING_CHANGES', value)
  resetConfig()
}

describe('GET /me', () => {
  beforeEach(() => {
    vi.stubEnv('BASE_URL', 'https://example.org')
    vi.stubEnv('SECRET_KEY', 'x'.repeat(48))
    setBillingChanges('true')
    vi.clearAllMocks()
    verify.mockResolvedValue(key)
    resolve.mockResolvedValue(authority)
    workspace.mockResolvedValue({ id: workspaceId, name: 'Local example' })
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    resetConfig()
  })

  it('offers no subscription changes while the operator keeps them off', async () => {
    const cloud = storedCloud('free')
    resolve.mockResolvedValue({ ...authority, permissions: new Set([PERMISSIONS.BILLING_MANAGE]) })
    verify.mockResolvedValue({ ...key, scopes: ['write:billing'] })
    workspace.mockResolvedValue({
      id: workspaceId,
      name: 'Hosted',
      cloud: { ...cloud, projection: { ...cloud.projection, canManageBilling: true } },
      developerConfig: null,
    })
    const deployment = async () => (await (await get()).json()).data.deployment
    expect(await deployment()).toMatchObject({ canUpgrade: true, canManageBilling: true })
    for (const value of ['false', undefined]) {
      setBillingChanges(value)
      expect(await deployment()).toMatchObject({
        billing: true,
        subscriptionChanges: false,
        canUpgrade: false,
        canManageBilling: false,
      })
    }
  })

  it('recognizes a provisioned workspace before its first billing projection', async () => {
    provisioned.mockResolvedValueOnce(true)
    const body = await (await get()).json()
    expect(body.data.deployment).toMatchObject({
      hosting: 'cloud',
      billing: false,
      subscriptionChanges: false,
      canUpgrade: false,
    })
  })

  it('reports byte limits to narrow keys without revealing storage configuration', async () => {
    for (const scope of ['write:article', 'write:account', 'read:settings']) {
      verify.mockResolvedValueOnce({ ...key, scopes: [scope] })
      const { data } = await (await get()).json()
      expect(data.assetUploadLimits).toEqual({
        maxImageBytes: 4 * 1024 * 1024,
        maxHeaderSvgBytes: 512 * 1024,
        maxFontBytes: { woff2: 400 * 1024, woff: 600 * 1024, ttf: 1024 * 1024, otf: 1024 * 1024 },
      })
    }
  })

  it('returns only the identity and scope-limited authority of a personal key', async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    const body = await response.json()
    expect(body.data).toMatchObject({
      workspaceId,
      workspaceName: 'Local example',
      deployment: {
        protocol: 1,
        hosting: 'self-hosted',
        browserLogin: true,
        billing: false,
        canUpgrade: false,
        canManageBilling: false,
      },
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
    expect(workspace).toHaveBeenCalledWith({
      columns: { id: true, name: true, developerConfig: true, cloud: true },
    })
  })

  it('keeps Cloud identity independent of billing and reports the personal key policy', async () => {
    workspace.mockResolvedValueOnce({
      id: workspaceId,
      name: 'Dedicated',
      cloud: { enabled: true },
      developerConfig: JSON.stringify({ personalApiKeysEnabled: false }),
    })
    const body = await (await get()).json()
    expect(body.data).toMatchObject({
      workspaceName: 'Dedicated',
      deployment: {
        hosting: 'cloud',
        billing: false,
        browserLogin: false,
        canUpgrade: false,
        canManageBilling: false,
      },
    })
  })

  it('intersects each migration and management capability with its role and scopes', async () => {
    const p = PERMISSIONS
    for (const [capabilities, scopes, permissions] of [
      [
        ['importPosts'],
        ['write:settings', 'write:feedback'],
        [p.SETTINGS_MANAGE, p.POST_VIEW_PRIVATE, p.POST_CREATE, p.POST_SET_AUTHOR],
      ],
      [
        ['importDrafts', 'importWebsite'],
        ['write:settings', 'write:article'],
        [p.SETTINGS_MANAGE, p.HELP_CENTER_MANAGE],
      ],
      [['ticketRead'], ['read:chat'], [p.TICKET_VIEW]],
      [['changelogRead'], ['read:feedback'], [p.CHANGELOG_VIEW_DRAFT]],
      [['messengerChange'], ['write:settings'], [p.SETTINGS_MANAGE]],
      [['articleTargeting', 'articleManage'], ['write:article'], [p.HELP_CENTER_MANAGE]],
      [['changelogDelivery', 'changelogPublish'], ['write:changelog'], [p.CHANGELOG_MANAGE]],
      [['workflowRevisions'], ['write:chat', 'write:settings'], [p.WORKFLOW_MANAGE]],
      [['inboundAddresses'], ['write:chat', 'write:access'], [p.CHANNEL_ACCOUNT_MANAGE]],
      [['exportCreate', 'exportRead'], ['write:exports'], WORKSPACE_EXPORT_PERMISSIONS],
    ] as const) {
      const check = async (
        grants: readonly string[],
        roles: readonly string[],
        expected: boolean
      ) => {
        verify.mockResolvedValueOnce({ ...key, scopes: grants })
        resolve.mockResolvedValueOnce({ ...authority, permissions: new Set(roles) })
        const result = await get()
        expect(result.status).toBe(200)
        const { data } = await result.json()
        for (const name of capabilities) expect(data.capabilities[name], name).toBe(expected)
      }
      await check(scopes, permissions, true)
      for (const scope of scopes) {
        await check(
          ['read:settings', ...scopes.filter((item) => item !== scope)],
          permissions,
          false
        )
      }
      for (const permission of permissions) {
        await check(
          scopes,
          permissions.filter((item) => item !== permission),
          false
        )
      }
    }
  })

  it('distinguishes a personal read-only export grant from legacy or workspace keys', async () => {
    resolve.mockResolvedValue({ ...authority, permissions: new Set(WORKSPACE_EXPORT_PERMISSIONS) })
    for (const [kind, scopes, read] of [
      ['personal', ['read:exports'], true],
      ['workspace', ['write:exports'], false],
      ['personal', null, false],
    ] as const) {
      verify.mockResolvedValueOnce({ ...key, kind, scopes })
      const { data } = await (await get()).json()
      expect(data.capabilities).toMatchObject({ exportRead: read, exportCreate: false })
    }
  })

  it('reports only effective plan and billing actions without returning the stored projection', async () => {
    const cloud = storedCloud('free')
    const canManage = {
      ...cloud,
      projection: { ...cloud.projection, canManageBilling: true, canUpgrade: false },
    }
    resolve.mockResolvedValue({ ...authority, permissions: new Set([PERMISSIONS.BILLING_MANAGE]) })
    for (const [stored, scope, upgrade, manage] of [
      [cloud, 'read:billing', false, false],
      [cloud, 'write:billing', true, false],
      [canManage, 'read:billing', false, false],
      [canManage, 'write:billing', false, true],
    ] as const) {
      workspace.mockResolvedValueOnce({
        id: workspaceId,
        name: 'Hosted',
        cloud: stored,
        developerConfig: null,
      })
      verify.mockResolvedValueOnce({ ...key, scopes: [scope] })
      const { data } = await (await get()).json()
      expect(data.deployment).toMatchObject({
        hosting: 'cloud',
        billing: true,
        subscriptionChanges: true,
        canUpgrade: upgrade,
        canManageBilling: manage,
        entitlements: {
          apiAccess: stored.projection.entitlements.apiAccess,
          workflows: stored.projection.entitlements.workflows,
        },
      })
      expect(data.deployment).not.toHaveProperty('projection')
      expect(data.workspaceName).toBe('Hosted')
    }
  })

  it('documents every capability flag it returns', async () => {
    const { generateOpenAPISpec } = await import('@/lib/server/domains/api/openapi')
    await import('@/lib/server/domains/api/schemas')
    const spec = generateOpenAPISpec() as unknown as {
      paths: Record<string, { get: { responses: Record<string, unknown> } }>
    }
    expect(Object.keys(spec.paths['/me'].get.responses)).toEqual(
      expect.arrayContaining(['200', '401', '403', '404', '429'])
    )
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
