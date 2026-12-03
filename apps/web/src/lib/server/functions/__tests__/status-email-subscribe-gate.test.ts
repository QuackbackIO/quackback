/**
 * Subscribing with just an email address, at the server function: the page
 * is judged as an anonymous visitor sees it whoever asks (the subscription
 * belongs to a contact with no account), so a private portal, a page for
 * signed-in visitors, or a segment-only service is never offered. Email
 * updates switched off refuse up front. "Get updates for this incident"
 * needs an incident the visitor can see that is still open. Confirming
 * records the consent in the audit log.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-start', () => ({
  createServerOnlyFn: <T>(fn: T) => fn,
  createServerFn: () => {
    const chain = {
      validator: () => chain,
      handler: (fn: unknown) => fn,
    }
    return chain
  },
}))
vi.mock('@tanstack/react-start/server', () => ({
  getRequestHeaders: () => new Headers({ 'accept-language': 'de' }),
}))
vi.mock('@/lib/server/domains/api/rate-limit', () => ({ getClientIp: () => '203.0.113.9' }))

// A signed-in teammate asks: the gate must still judge the page as an anonymous visitor.
const SIGNED_IN = { principalId: 'principal_01h455vb4pex5vsknk084sn02q', principalType: 'user' }
vi.mock('../auth-helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../auth-helpers')>()),
  getOptionalAuth: async () => ({ principal: { id: SIGNED_IN.principalId } }),
  policyActorFromAuth: async (auth: unknown) =>
    auth
      ? { ...SIGNED_IN, role: 'admin', segmentIds: new Set(), permissions: new Set() }
      : (await import('@/lib/server/policy/types')).ANONYMOUS_ACTOR,
}))

const gate = vi.hoisted(() => ({
  portalGranted: true,
  portalPrivate: false,
  statusPage: true,
  emailSwitchOn: true,
  status: {
    enabled: true,
    audience: 'public' as string,
    allowedSegmentIds: [] as string[],
    emailsDisabled: false,
  },
}))
vi.mock('../portal-access', () => ({
  resolvePortalAccessForRequest: async () =>
    gate.portalGranted
      ? { granted: true, reason: 'public' }
      : { granted: false, reason: 'unauthorized' },
}))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  isFeatureEnabled: async (flag: string) => (flag === 'statusPage' ? gate.statusPage : true),
  getPortalConfig: async () => ({
    access: { visibility: gate.portalPrivate ? 'private' : 'public' },
  }),
}))
vi.mock('@/lib/server/domains/settings/settings.status', () => ({
  getStatusSettings: async () => ({ ...gate.status, pageDescription: null }),
  updateStatusSettings: vi.fn(),
}))
vi.mock('@/lib/server/domains/settings/settings.email-switches', () => ({
  isEmailPurposeOn: async () => gate.emailSwitchOn,
}))
vi.mock('@/lib/server/domains/settings/tier-enforce', () => ({
  enforceStatusComponentLimit: vi.fn(),
}))

const API = 'status_component_01h455vb4pex5vsknk084sn02a'
const BILLING = 'status_component_01h455vb4pex5vsknk084sn02b'
const INCIDENT = 'status_incident_01h455vb4pex5vsknk084sn02c'
vi.mock('@/lib/server/domains/status', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/status')>()),
  // Everyone sees API; only a signed-in member sees Billing.
  getStatusPageSnapshot: async (actor: { principalId: string | null }) => ({
    ungroupedComponents: [{ id: API }],
    groups: actor.principalId ? [{ components: [{ id: BILLING }] }] : [],
  }),
}))
const incidentState = vi.hoisted(() => ({
  status: 'investigating' as string | null,
  kind: 'incident',
}))
vi.mock('@/lib/server/domains/status/status.public', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/status/status.public')>()),
  getPublicStatusIncident: async () =>
    incidentState.status
      ? { id: INCIDENT, kind: incidentState.kind, status: incidentState.status }
      : null,
}))
const mockRequest = vi.hoisted(() => vi.fn())
const mockConfirm = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/domains/status/status.email-subscription', () => ({
  requestEmailSubscription: (...args: unknown[]) => mockRequest(...args),
  confirmEmailSubscription: (...args: unknown[]) => mockConfirm(...args),
  previewConfirmLink: vi.fn(),
}))
const mockAudit = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/audit/log', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/audit/log')>()),
  recordAuditEvent: (...args: unknown[]) => mockAudit(...args),
}))

import {
  confirmStatusSubscriptionFn,
  requestStatusEmailSubscriptionFn,
} from '../status-subscriptions'

type RequestData = {
  email: string
  scope: 'page' | 'components' | 'incident'
  componentIds?: string[]
  incidentId?: string
}
const request = requestStatusEmailSubscriptionFn as unknown as (args: {
  data: RequestData
}) => Promise<{ requested: true }>
const confirm = confirmStatusSubscriptionFn as unknown as (args: {
  data: { token: string }
}) => Promise<{ state: string }>

beforeEach(() => {
  gate.portalGranted = true
  gate.portalPrivate = false
  gate.statusPage = true
  gate.emailSwitchOn = true
  gate.status = { enabled: true, audience: 'public', allowedSegmentIds: [], emailsDisabled: false }
  incidentState.status = 'investigating'
  incidentState.kind = 'incident'
  mockRequest.mockReset().mockResolvedValue(undefined)
  mockConfirm.mockReset()
  mockAudit.mockReset()
})

describe('requestStatusEmailSubscriptionFn', () => {
  it('asks for a page subscription with the visitor address and language', async () => {
    await expect(request({ data: { email: 'you@example.com', scope: 'page' } })).resolves.toEqual({
      requested: true,
    })
    expect(mockRequest).toHaveBeenCalledWith({
      email: 'you@example.com',
      target: { scope: 'page' },
      ip: '203.0.113.9',
      acceptLanguage: 'de',
    })
  })

  it.each([
    ['the portal is private', () => (gate.portalPrivate = true)],
    ['the portal turns the visitor away', () => (gate.portalGranted = false)],
    ['the page is unpublished', () => (gate.status.enabled = false)],
    ['the status page product is off', () => (gate.statusPage = false)],
    ['the page is only for signed-in visitors', () => (gate.status.audience = 'authenticated')],
  ])('refuses when %s, even for a signed-in caller', async (_, close) => {
    close()
    await expect(
      request({ data: { email: 'you@example.com', scope: 'page' } })
    ).rejects.toMatchObject({ code: 'STATUS_PAGE_NOT_FOUND' })
    expect(mockRequest).not.toHaveBeenCalled()
  })

  it.each([
    ['the workspace turned status emails off', () => (gate.emailSwitchOn = false)],
    ['the page sends no emails', () => (gate.status.emailsDisabled = true)],
  ])('refuses when %s', async (_, close) => {
    close()
    await expect(
      request({ data: { email: 'you@example.com', scope: 'page' } })
    ).rejects.toMatchObject({ code: 'STATUS_EMAIL_UPDATES_OFF' })
    expect(mockRequest).not.toHaveBeenCalled()
  })

  it('offers only the services everyone can see', async () => {
    await request({ data: { email: 'you@example.com', scope: 'components', componentIds: [API] } })
    expect(mockRequest).toHaveBeenCalledWith(
      expect.objectContaining({ target: { scope: 'components', componentIds: [API] } })
    )
    await expect(
      request({ data: { email: 'you@example.com', scope: 'components', componentIds: [BILLING] } })
    ).rejects.toMatchObject({ code: 'INVALID_STATUS_COMPONENTS' })
  })

  it('follows an open incident the visitor can see', async () => {
    await request({ data: { email: 'you@example.com', scope: 'incident', incidentId: INCIDENT } })
    expect(mockRequest).toHaveBeenCalledWith(
      expect.objectContaining({ target: { scope: 'incident', incidentId: INCIDENT } })
    )
  })

  it.each([
    ['has been resolved', 'resolved', 'STATUS_INCIDENT_ENDED'],
    ['cannot be seen', null, 'STATUS_INCIDENT_NOT_FOUND'],
  ])('refuses an incident that %s', async (_, status, code) => {
    incidentState.status = status
    await expect(
      request({ data: { email: 'you@example.com', scope: 'incident', incidentId: INCIDENT } })
    ).rejects.toMatchObject({ code })
    expect(mockRequest).not.toHaveBeenCalled()
  })
})

it('offers no follow of a maintenance window', async () => {
  incidentState.kind = 'maintenance'
  incidentState.status = 'scheduled'
  await expect(
    request({ data: { email: 'you@example.com', scope: 'incident', incidentId: INCIDENT } })
  ).rejects.toMatchObject({ code: 'STATUS_INCIDENT_NOT_FOUND' })
})

describe('confirmStatusSubscriptionFn', () => {
  it('records the consent when the link confirms', async () => {
    mockConfirm.mockResolvedValue({
      state: 'confirmed',
      principalId: 'principal_contact',
      requestId: 'status_sub_req_1',
      scope: 'page',
      incidentId: null,
      componentCount: 0,
    })
    await expect(confirm({ data: { token: 'a'.repeat(43) } })).resolves.toEqual({
      state: 'confirmed',
      scope: 'page',
    })
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'status.subscriber.confirmed',
        actor: { type: 'anonymous' },
        target: { type: 'principal', id: 'principal_contact' },
      })
    )
  })

  it('records nothing for a link that did not confirm', async () => {
    mockConfirm.mockResolvedValue({ state: 'expired' })
    await expect(confirm({ data: { token: 'a'.repeat(43) } })).resolves.toEqual({
      state: 'expired',
    })
    expect(mockAudit).not.toHaveBeenCalled()
  })

  it('confirms nothing while the page is not available', async () => {
    gate.status.enabled = false
    await expect(confirm({ data: { token: 'a'.repeat(43) } })).resolves.toEqual({
      state: 'unavailable',
    })
    expect(mockConfirm).not.toHaveBeenCalled()
  })
})
