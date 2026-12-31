import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { personalContext } from './personal-context'

const services = vi.hoisted(() => ({
  verifyApiKey: vi.fn(),
  resolveApiKeyAuthority: vi.fn(),
  loadAnalyticsData: vi.fn(),
  visitorReport: vi.fn(),
  supportReport: vi.fn(),
  getQuinnPerformance: vi.fn(),
  getQuinnToolMetrics: vi.fn(),
  getCopilotUsageMetrics: vi.fn(),
  attributeValueBreakdown: vi.fn(),
}))

// Exercise the real request gates, query parsing and error responses. Replace
// only key lookup, the rate limiter and the underlying analytics queries.
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}))
vi.mock('../../api-keys/api-key.service', () => services)
vi.mock('../../api-keys/api-key-authority', () => services)
vi.mock('../rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 100 }),
  getClientIp: () => '127.0.0.1',
  hasRecentApiKeyFailure: async () => false,
  recordApiKeyFailure: async () => {},
  apiRateLimitRetryAfter: async () => 60,
}))
vi.mock('../../analytics/analytics-dashboard', () => services)
vi.mock('../../analytics/visitor-report', () => services)
vi.mock('../../analytics/support-report', () => services)
vi.mock('../../analytics/quinn-performance', () => services)
vi.mock('../../analytics/quinn-tools', () => services)
vi.mock('../../analytics/copilot-usage', () => services)
vi.mock('../../conversation-attributes/attribute-reporting', () => services)

import { Route as agent } from '@/routes/api/v1/analytics/agent'
import { Route as attributes } from '@/routes/api/v1/analytics/attributes'
import { Route as copilot } from '@/routes/api/v1/analytics/copilot'
import { Route as dashboard } from '@/routes/api/v1/analytics/dashboard'
import { Route as feedback } from '@/routes/api/v1/analytics/feedback'
import { Route as support } from '@/routes/api/v1/analytics/support'
import { Route as tools } from '@/routes/api/v1/analytics/tools'
import { Route as visitors } from '@/routes/api/v1/analytics/visitors'

const ranged = [
  { name: 'support', route: support, read: services.supportReport },
  { name: 'agent', route: agent, read: services.getQuinnPerformance },
  { name: 'tools', route: tools, read: services.getQuinnToolMetrics },
  { name: 'copilot', route: copilot, read: services.getCopilotUsageMetrics },
  { name: 'attributes', route: attributes, read: services.attributeValueBreakdown },
]
const reports = [
  ...ranged,
  { name: 'dashboard', route: dashboard, read: services.loadAnalyticsData },
  { name: 'feedback', route: feedback, read: services.loadAnalyticsData },
  { name: 'visitors', route: visitors, read: services.visitorReport },
]

function get(
  { name, route }: { name: string; route: { options: unknown } },
  filters: Record<string, string> = {}
) {
  const url = new URL('https://reports.example.test/api/v1/analytics/' + name)
  if (name === 'attributes') url.searchParams.set('key', 'tier')
  for (const [key, value] of Object.entries(filters)) url.searchParams.set(key, value)
  const request = new Request(url, { headers: { Authorization: 'Bearer qb_test' } })
  type Handler = (input: { request: Request }) => Promise<Response>
  const options = route.options as { server: { handlers: { GET: Handler } } }
  return options.server.handlers.GET({ request })
}

function grants(scopes: Parameters<typeof personalContext>[0], allowed = true, canView = true) {
  const context = personalContext(
    scopes,
    ...(allowed ? [PERMISSIONS.ANALYTICS_VIEW] : []),
    ...(canView ? [PERMISSIONS.CONVERSATION_VIEW] : [])
  )
  services.verifyApiKey.mockResolvedValue(context.apiKey)
  services.resolveApiKeyAuthority.mockResolvedValue({
    principal: { type: 'service', role: 'member' },
    owner: null,
    role: 'member',
    permissions: context.permissions,
    scopePrincipalId: null,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  grants(['read:feedback', 'read:chat'])
  for (const report of reports) report.read.mockResolvedValue({})
})

describe.each(reports)('GET /analytics/$name', (report) => {
  it('requires analytics access and the correct read scopes', async () => {
    grants(['read:feedback', 'read:chat'], false)
    expect((await get(report)).status).toBe(403)
    grants(['read:chat'])
    expect((await get(report)).status).toBe(403)
    grants(['read:feedback'])
    const chat = !['visitors', 'feedback'].includes(report.name)
    expect((await get(report)).status).toBe(chat ? 403 : 200)
    expect(report.read).toHaveBeenCalledTimes(chat ? 0 : 1)
  })

  it('refuses an unknown parameter before loading any results', async () => {
    const response = await get(report, { periode: '7d' })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
    expect(report.read).not.toHaveBeenCalled()
  })
})

describe.each(ranged)('GET /analytics/$name date range', (report) => {
  const from = '2024-01-01T07:00:00+03:00'
  const to = '2025-01-01T04:00:00Z'

  it('passes a 366-day window through with the exact instants', async () => {
    expect((await get(report, { from, to })).status).toBe(200)
    expect(report.read).toHaveBeenCalledExactlyOnceWith(
      ...(report.name === 'attributes' ? ['tier'] : []),
      new Date('2024-01-01T04:00:00Z'),
      new Date(to),
      ...(report.name === 'attributes'
        ? [expect.objectContaining({ principalType: 'service' })]
        : [])
    )
  })
  it.each([
    { from: to, to: from },
    { from, to: '2025-01-01T04:00:00.001Z' },
    { from: '0050-01-01T00:00:00Z', to: '0050-02-01T00:00:00Z' },
  ])('rejects $from to $to before calling the report service', async (filters) => {
    const response = await get(report, filters)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
    expect(report.read).not.toHaveBeenCalled()
  })
})

it('requires conversation access for individual attribute values', async () => {
  grants(['read:feedback', 'read:chat'], true, false)
  expect((await get({ name: 'attributes', route: attributes })).status).toBe(403)
  expect(services.attributeValueBreakdown).not.toHaveBeenCalled()
})

it('returns a worded attribute refusal or a limit without partial data', async () => {
  const report = { name: 'attributes', route: attributes }
  services.attributeValueBreakdown.mockRejectedValueOnce(
    new NotFoundError('ATTRIBUTE_NOT_FOUND', 'Conversation attribute not found')
  )
  const missing = await get(report)
  expect(missing.status).toBe(404)
  expect(await missing.json()).toMatchObject({
    error: { code: 'NOT_FOUND', message: 'Conversation attribute not found' },
  })
  const details = { reason: 'ATTRIBUTE_VALUE_LIMIT', limit: 200 }
  services.attributeValueBreakdown.mockRejectedValueOnce(
    new ValidationError('VALIDATION_ERROR', 'Choose a shorter date range.', details)
  )
  const overflow = await get(report)
  expect(overflow.status).toBe(400)
  const body = await overflow.json()
  expect(body).toMatchObject({ error: { code: 'VALIDATION_ERROR', details } })
  expect(body).not.toHaveProperty('data')
})

it('forwards both visitor filters', async () => {
  const report = reports.find((item) => item.name === 'visitors')!
  expect((await get(report, { period: '90d', surface: 'widget' })).status).toBe(200)
  expect(services.visitorReport).toHaveBeenCalledExactlyOnceWith('90d', 'widget')
})
