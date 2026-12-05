/**
 * GET /ticket-types lists the workspace's ticket types so API callers can
 * discover the opaque ids `ticketTypeId` takes on POST /tickets and the
 * GET /tickets filter.
 *
 * The real `withApiKeyAuth` runs here; only the key lookup, the creator's
 * authority and the ticket-type service are stubbed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiKey, ApiKeyScope } from '@/lib/server/domains/api-keys'
import { createId, type ApiKeyId, type PrincipalId } from '@quackback/ids'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { resolveActorPermissions } from '@/lib/server/policy/permissions'

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))

const { mockVerify, mockAuthority, mockListTicketTypes } = vi.hoisted(() => ({
  mockVerify: vi.fn(),
  mockAuthority: vi.fn(),
  mockListTicketTypes: vi.fn(),
}))

vi.mock('@/lib/server/domains/api-keys/api-key.service', () => ({
  verifyApiKey: (...args: unknown[]) => mockVerify(...args),
}))
vi.mock('@/lib/server/domains/api-keys/api-key-authority', () => ({
  resolveApiKeyAuthority: (...args: unknown[]) => mockAuthority(...args),
}))
vi.mock('@/lib/server/domains/api/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 100 })),
  getClientIp: vi.fn(() => '127.0.0.1'),
  hasRecentApiKeyFailure: vi.fn(async () => false),
  recordApiKeyFailure: vi.fn(async () => {}),
  apiRateLimitRetryAfter: vi.fn(async () => 60),
}))
vi.mock('@/lib/server/domains/tickets/ticket-type.service', () => ({
  listTicketTypes: (...args: unknown[]) => mockListTicketTypes(...args),
}))

import { Route as TicketTypesRoute } from '@/routes/api/v1/ticket-types/index'

type GetHandler = (args: { request: Request; params: Record<string, string> }) => Promise<Response>
const get = (route: unknown): GetHandler =>
  (route as { options: { server: { handlers: { GET: GetHandler } } } }).options.server.handlers.GET

const NOW = new Date('2026-11-01T00:00:00Z')
const BUG_REPORT = {
  id: createId('ticket_type'),
  name: 'Bug report',
  slug: 'bug_report',
  category: 'customer',
  icon: '🐛',
  color: '#eab308',
  fields: [
    {
      key: 'browser',
      label: 'Browser',
      type: 'text',
      required: false,
      visibleToCustomer: true,
      order: 0,
    },
  ],
  isDefault: true,
  position: 0,
  intakeVisible: true,
  createdAt: NOW,
  updatedAt: NOW,
  deletedAt: null,
}

const KEY: ApiKey = {
  id: 'apikey_01h455vb4pex5vsknk084sn02q' as ApiKeyId,
  name: 'Integration',
  kind: 'personal',
  keyPrefix: 'qb_test',
  principalId: 'principal_01h455vb4pex5vsknk084sn02s' as PrincipalId,
  createdById: 'principal_01h455vb4pex5vsknk084sn02r' as PrincipalId,
  createdAt: NOW,
  lastUsedAt: null,
  expiresAt: null,
  revokedAt: null,
  scopes: null,
}

/** A key with `scopes` whose creator currently holds `permissions`. */
function useKey(scopes: ApiKeyScope[] | null, permissions: Iterable<PermissionKey>) {
  mockVerify.mockResolvedValue({ ...KEY, scopes })
  mockAuthority.mockResolvedValue({
    principal: { type: 'service', role: 'member' },
    owner: null,
    role: 'member',
    permissions: new Set(permissions),
    scopePrincipalId: null,
  })
}

function listTicketTypes() {
  return get(TicketTypesRoute)({
    request: new Request('https://example.com/api/v1/ticket-types', {
      headers: { Authorization: 'Bearer qb_test' },
    }),
    params: {},
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockListTicketTypes.mockResolvedValue([BUG_REPORT])
})

describe('GET /ticket-types', () => {
  it('lists the live ticket types in their public shape', async () => {
    useKey(['read:chat'], resolveActorPermissions('admin'))

    const res = await listTicketTypes()

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data).toEqual([
      {
        id: BUG_REPORT.id,
        name: 'Bug report',
        slug: 'bug_report',
        category: 'customer',
        icon: '🐛',
        color: '#eab308',
        position: 0,
        isDefault: true,
      },
    ])
    // Archived types are history only; the default list leaves them out.
    expect(mockListTicketTypes).toHaveBeenCalledWith()
  })

  it('refuses a key without read:chat', async () => {
    useKey(['read:feedback'], resolveActorPermissions('admin'))

    const res = await listTicketTypes()

    expect(res.status).toBe(403)
    const body = await res.json()
    expect(body.error.code).toBe('FORBIDDEN')
    expect(mockListTicketTypes).not.toHaveBeenCalled()
  })

  it('refuses a key whose creator lacks ticket.view', async () => {
    const without = new Set(resolveActorPermissions('admin'))
    without.delete(PERMISSIONS.TICKET_VIEW)
    useKey(['read:chat'], without)

    const res = await listTicketTypes()

    expect(res.status).toBe(403)
    const body = await res.json()
    expect(body.error.message).toContain(PERMISSIONS.TICKET_VIEW)
    expect(mockListTicketTypes).not.toHaveBeenCalled()
  })
})
