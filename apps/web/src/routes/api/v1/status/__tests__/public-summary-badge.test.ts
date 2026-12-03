/**
 * The public `summary.json` and badge routes: no API key, the page's own gate,
 * and cache headers a CDN can keep serving through an origin outage. The
 * reads themselves are pinned in `status.public-summary.db.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ANONYMOUS_ACTOR } from '@/lib/server/policy/types'

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))

const withApiKeyAuth = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/domains/api/auth', () => ({ withApiKeyAuth }))

const gate = vi.hoisted(() => ({
  resolveStatusPageGate: vi.fn(),
  resolveAnonymousStatusPageGate: vi.fn(),
}))
vi.mock('@/lib/server/functions/status', () => gate)

const reads = vi.hoisted(() => ({
  getPublicStatusSummary: vi.fn(),
  getStatusBadge: vi.fn(),
  UNKNOWN_STATUS_BADGE: { label: 'status', state: 'unknown', uptimePct: null },
}))
vi.mock('@/lib/server/domains/status/status.public-summary', () => reads)

vi.mock('@/lib/server/domains/settings/section-links', () => ({
  getSectionOrigins: async () => ({
    primary: 'https://acme.example.com',
    feedback: 'https://acme.example.com',
    roadmap: 'https://acme.example.com',
    changelog: 'https://acme.example.com',
    help: 'https://acme.example.com',
    support: 'https://acme.example.com',
    status: 'https://status.example.com',
  }),
}))
vi.mock('@/lib/server/settings-utils', () => ({
  getSettingsBrandingData: vi.fn().mockResolvedValue({ name: 'Acme' }),
}))

const { Route: SummaryRoute } = await import('../summary[.]json')
const { Route: BadgeRoute } = await import('../badge[.]svg')

type Handler = (ctx: { request: Request }) => Promise<Response>
const handlerOf = (route: unknown) =>
  (route as { options: { server: { handlers: { GET: Handler } } } }).options.server.handlers.GET

const PUBLIC = 'public, s-maxage=60, stale-while-revalidate=600, stale-if-error=86400'
const actor = { principalId: null, role: null, principalType: 'anonymous', segmentIds: new Set() }

const summary = {
  status: 'operational',
  uptime: { h24: 100, d7: 99.9, d30: 99.95, d90: 99.97 },
  components: [
    {
      id: 'status_component_1',
      name: 'Checkout API',
      group: 'Platform',
      status: 'operational',
      uptime: { h24: 100, d7: 99.9, d30: 99.95, d90: 99.97 },
    },
  ],
  activeIncidents: [],
  scheduledMaintenance: [
    {
      id: 'status_incident_1',
      kind: 'maintenance',
      title: 'Database upgrade',
      status: 'scheduled',
      impact: 'maintenance',
      scheduledStartAt: new Date('2026-12-10T02:00:00Z'),
      scheduledEndAt: new Date('2026-12-10T03:00:00Z'),
      startedAt: new Date('2026-12-10T02:00:00Z'),
      resolvedAt: null,
      affectedComponents: [],
      updates: [],
    },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
  gate.resolveStatusPageGate.mockResolvedValue({ available: true, actor, settings: {} })
  gate.resolveAnonymousStatusPageGate.mockResolvedValue(true)
  reads.getPublicStatusSummary.mockResolvedValue(summary)
  reads.getStatusBadge.mockResolvedValue({ label: 'Checkout API', state: 'up', uptimePct: 99.95 })
})

describe('GET /api/v1/status/summary.json', () => {
  const GET = (headers: Record<string, string> = {}) =>
    handlerOf(SummaryRoute)({
      request: new Request('https://acme.example.com/api/v1/status/summary.json', { headers }),
    })

  it('answers without an API key, as the page, shared-cacheable', async () => {
    const response = await GET()
    expect(response.status).toBe(200)
    expect(withApiKeyAuth).not.toHaveBeenCalled()
    expect(reads.getPublicStatusSummary).toHaveBeenCalledWith(ANONYMOUS_ACTOR)
    expect(response.headers.get('cache-control')).toBe(PUBLIC)
    expect(response.headers.get('vary')).toBe('Cookie, Authorization')
    const { data } = await response.json()
    expect(data.page).toEqual({ name: 'Acme', url: 'https://status.example.com/' })
    expect(data.components).toEqual(summary.components)
    expect(data.scheduledMaintenance[0]).toMatchObject({
      id: 'status_incident_1',
      scheduledStartAt: '2026-12-10T02:00:00.000Z',
    })
  })

  it('reads as anonymous whoever asks, so a shared copy is never a signed-in view', async () => {
    for (const headers of [{ cookie: 'session=1' }, { authorization: 'Bearer qb_x' }] as Record<
      string,
      string
    >[]) {
      const response = await GET(headers)
      expect(response.headers.get('cache-control')).toBe(PUBLIC)
    }
    expect(gate.resolveStatusPageGate).not.toHaveBeenCalled()
    expect(reads.getPublicStatusSummary).not.toHaveBeenCalledWith(actor)
  })

  it('404s a page that is not public, and reads nothing', async () => {
    gate.resolveAnonymousStatusPageGate.mockResolvedValue(false)
    const response = await GET()
    expect(response.status).toBe(404)
    expect(reads.getPublicStatusSummary).not.toHaveBeenCalled()
  })
})

describe('GET /api/v1/status/badge.svg', () => {
  const GET = (query = '', headers: Record<string, string> = {}) =>
    handlerOf(BadgeRoute)({
      request: new Request(`https://acme.example.com/api/v1/status/badge.svg${query}`, {
        headers,
      }),
    })

  it('draws the page badge as a cacheable image that runs nothing', async () => {
    const response = await GET()
    expect(response.headers.get('content-type')).toBe('image/svg+xml; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe(PUBLIC)
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(reads.getStatusBadge).toHaveBeenCalledWith(null, null)
    expect(await response.text()).toContain('aria-label="Checkout API: Up, 99.95% uptime"')
  })

  it('passes the monitor and a known uptime range, and ignores any other range', async () => {
    await GET('?monitor=status_component_1&uptime=30d')
    expect(reads.getStatusBadge).toHaveBeenLastCalledWith('status_component_1', 'd30')
    await GET('?uptime=constructor')
    expect(reads.getStatusBadge).toHaveBeenLastCalledWith(null, null)
  })

  it('reads as anonymous whoever asks, so the shared copy is right for everyone', async () => {
    const response = await GET('', { cookie: 'session=1' })
    expect(response.headers.get('cache-control')).toBe(PUBLIC)
    expect(gate.resolveStatusPageGate).not.toHaveBeenCalled()
    expect(gate.resolveAnonymousStatusPageGate).toHaveBeenCalled()
  })

  it('reads Unknown, without reading the page, when the page is not public', async () => {
    gate.resolveAnonymousStatusPageGate.mockResolvedValue(false)
    const response = await GET('?monitor=status_component_1')
    expect(reads.getStatusBadge).not.toHaveBeenCalled()
    expect(await response.text()).toContain('aria-label="status: Unknown"')
  })
})
