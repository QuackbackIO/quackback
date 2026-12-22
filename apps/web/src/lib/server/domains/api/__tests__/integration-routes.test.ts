/** Exercise the actual route handlers and withApiKeyAuth. Only the key lookup,
 * rate limiter and services after authorization are replaced. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS as P, type PermissionKey } from '@/lib/shared/permissions'
import type { ApiKeyScope } from '@/lib/shared/api-key-scopes'
import { personalContext } from './personal-context'
import { Route as installed } from '@/routes/api/v1/integrations/index'
import { Route as catalog } from '@/routes/api/v1/integrations/catalog'
import { Route as connect } from '@/routes/api/v1/integrations/connect'
import { Route as authorize } from '@/routes/api/v1/integrations/authorize'
import { Route as credentials } from '@/routes/api/v1/integrations/credentials'
import { Route as installation } from '@/routes/api/v1/integrations/$integrationId'
import { Route as channel } from '@/routes/api/v1/integrations/$integrationId.channel'
import { Route as destination } from '@/routes/api/v1/integrations/$integrationId.destination'
import { Route as destinations } from '@/routes/api/v1/integrations/$integrationId.destinations'
import { Route as statuses } from '@/routes/api/v1/integrations/$integrationId.status-sync'
import { Route as enable } from '@/routes/api/v1/integrations/$integrationId.status-sync.enable'
import { Route as disable } from '@/routes/api/v1/integrations/$integrationId.status-sync.disable'
import { Route as history } from '@/routes/api/v1/integration-sync/index'
import { Route as inspect } from '@/routes/api/v1/integration-sync/$operationId'
import { Route as verify } from '@/routes/api/v1/integration-sync/$operationId.verify'
import { Route as recover } from '@/routes/api/v1/integration-sync/$operationId.recover'

const m = vi.hoisted(() => ({
  key: vi.fn(),
  authority: vi.fn(),
  listIntegrations: vi.fn(),
  providerCatalog: vi.fn(),
  connectProvider: vi.fn(),
  authorizeProvider: vi.fn(),
  appConfiguration: vi.fn(),
  setAppCredentials: vi.fn(),
  removeAppCredentials: vi.fn(),
  getInstallation: vi.fn(),
  updateInstallation: vi.fn(),
  disconnect: vi.fn(),
  setDestination: vi.fn(),
  destinations: vi.fn(),
  setChannel: vi.fn(),
  removeChannel: vi.fn(),
  syncDetails: vi.fn(),
  mapStatuses: vi.fn(),
  enableSync: vi.fn(),
  disableSync: vi.fn(),
  listOperations: vi.fn(),
  inspectOperation: vi.fn(),
  verifyReference: vi.fn(),
  recoverOperation: vi.fn(),
}))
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
vi.mock('../integrations', () => m)
vi.mock('../provider-access', () => m)
vi.mock('../status-sync', () => m)
vi.mock('../integration-sync', () => m)

const revision = 'a'.repeat(64)
const provider = 'github'
const channelId = 'channel'
const actionId = 'f80ac6fa-781c-4f5e-a520-824aaa8b55b6'
const events = [{ eventType: 'post.created', enabled: true }]
const connection = { revision }
const routes = [
  [installed, 'GET', 'listIntegrations', null, 'catalog'],
  [catalog, 'GET', 'providerCatalog', null, 'catalog'],
  [history, 'GET', 'listOperations', null, 'catalog'],
  [inspect, 'GET', 'inspectOperation', null, 'detail'],
  [verify, 'POST', 'verifyReference', { reference: 'issue-1' }, 'change'],
  [recover, 'POST', 'recoverOperation', { revision: 1, action: 'cancel', actionId }, 'change'],
  [
    connect,
    'POST',
    'connectProvider',
    { provider: 'ntfy', url: 'https://example.test/alerts', sendTest: true },
    'change',
  ],
  [authorize, 'POST', 'authorizeProvider', { provider }, 'change'],
  [credentials, 'GET', 'appConfiguration', null, 'detail'],
  [
    credentials,
    'PUT',
    'setAppCredentials',
    { provider, credentials: { appId: 'example' } },
    'change',
  ],
  [credentials, 'DELETE', 'removeAppCredentials', { provider }, 'change'],
  [installation, 'GET', 'getInstallation', null, 'detail'],
  [installation, 'PATCH', 'updateInstallation', { revision, enabled: true }, 'change'],
  [installation, 'DELETE', 'disconnect', connection, 'change'],
  [
    destination,
    'PUT',
    'setDestination',
    { revision, kind: 'channel', destinationId: 'channel' },
    'change',
  ],
  [destinations, 'GET', 'destinations', null, 'detail'],
  [channel, 'PUT', 'setChannel', { revision, boardIds: [], events, channelId }, 'change'],
  [channel, 'DELETE', 'removeChannel', { revision, channelId }, 'change'],
  [statuses, 'GET', 'syncDetails', null, 'sync'],
  [statuses, 'PUT', 'mapStatuses', { revision, pushStatusMappings: {} }, 'sync'],
  [enable, 'POST', 'enableSync', connection, 'sync'],
  [disable, 'POST', 'disableSync', connection, 'sync'],
] as const
type Handler = (input: { request: Request; params: Record<string, string> }) => Promise<Response>
const params = { integrationId: createId('integration'), operationId: actionId }
beforeEach(() => vi.resetAllMocks())
for (const [route, method, service, data, domain] of routes) {
  const handler = (
    route as unknown as { options: { server: { handlers: Record<string, Handler> } } }
  ).options.server.handlers[method]!
  const write = method !== 'GET'
  const scopes: ApiKeyScope[] =
    domain === 'catalog'
      ? ['read:feedback']
      : write
        ? ['write:feedback', 'write:settings', 'write:access']
        : ['read:feedback', 'read:settings', 'read:access']
  const permissions: PermissionKey[] = [
    domain === 'catalog' ? P.INTEGRATION_VIEW : P.INTEGRATION_MANAGE,
  ]
  if (domain === 'sync') {
    permissions.push(P.STATUS_VIEW, P.POST_VIEW_PRIVATE, P.TICKET_VIEW, P.TICKET_VIEW_ALL)
    if (write) permissions.push(P.POST_SET_STATUS, P.TICKET_SET_STATUS)
    scopes.push(write ? 'write:chat' : 'read:chat')
  }
  async function call(grants: ApiKeyScope[], held: PermissionKey[], input: unknown = data) {
    const auth = personalContext(grants, ...held)
    m.key.mockResolvedValueOnce(auth.apiKey)
    m.authority.mockResolvedValueOnce(auth)
    m[service].mockResolvedValue({ data: [], pagination: { hasMore: false, cursor: null } })
    const request = new Request('https://workspace.example.test/api/v1/request?provider=github', {
      method,
      headers: { authorization: 'Bearer synthetic', 'content-type': 'application/json' },
      ...(write ? { body: JSON.stringify(input) } : {}),
    })
    return handler({ request, params })
  }
  describe(method + ' ' + service, () => {
    it('accepts the documented scopes and permissions', async () => {
      const response = await call(scopes, permissions)
      expect(response.status).toBe(200)
      expect(m[service]).toHaveBeenCalledOnce()
    })
    it.each(scopes)('requires %s before the service can run', async (scope) => {
      expect(
        (
          await call(
            scopes.filter((s) => s !== scope),
            permissions
          )
        ).status
      ).toBe(403)
      expect(m[service]).not.toHaveBeenCalled()
    })
    it.each(permissions)('requires %s', async (key) => {
      expect(
        (
          await call(
            scopes,
            permissions.filter((k) => k !== key)
          )
        ).status
      ).toBe(403)
      expect(m[service]).not.toHaveBeenCalled()
    })
    if (write)
      it('checks the body before invoking the service', async () => {
        expect((await call(scopes, permissions, { ...data, unknown: true })).status).toBe(400)
        expect(m[service]).not.toHaveBeenCalled()
      })
  })
}
