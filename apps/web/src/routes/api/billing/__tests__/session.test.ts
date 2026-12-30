// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getCloudConfig: vi.fn(),
  createHostedBillingSession: vi.fn(),
  assertFitsPlan: vi.fn(async (_planId: string) => {}),
  fetchBillingCatalogue: vi.fn(),
}))

vi.mock('@/lib/server/domains/billing/usage-counts', () => ({
  assertFitsPlan: (planId: string) => hoisted.assertFitsPlan(planId),
}))

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))

vi.mock('@/lib/server/functions/auth-helpers', () => ({
  requireAuth: (...args: unknown[]) => hoisted.requireAuth(...args),
}))

vi.mock('@/lib/server/domains/settings/cloud/cloud.service', () => ({
  getCloudConfig: (...args: unknown[]) => hoisted.getCloudConfig(...args),
}))

vi.mock('@/lib/server/control-plane/client', () => ({
  createHostedBillingSession: (...args: unknown[]) => hoisted.createHostedBillingSession(...args),
  fetchBillingCatalogue: (...args: unknown[]) => hoisted.fetchBillingCatalogue(...args),
}))

import { Route } from '../session'

type Handlers = { POST: (args: { request: Request }) => Promise<Response> }
type RouteOpts = { server: { handlers: Handlers } }
const { POST } = (Route as unknown as { options: RouteOpts }).options.server.handlers

function formRequest(body: Record<string, string>): Request {
  return new Request('https://app.example.com/api/billing/session', {
    method: 'POST',
    headers: {
      origin: 'https://app.example.com',
      host: 'app.example.com',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(body),
  })
}

function checkoutRequest(quantity?: number): Request {
  const body: Record<string, string> = {
    action: 'checkout',
    planId: 'pro',
    billingPeriod: 'monthly',
  }
  if (quantity !== undefined) body.quantity = String(quantity)
  return formRequest(body)
}

describe('POST /api/billing/session checkout', () => {
  const revision = '7921840f-d98d-4d6d-9683-6ddfd064142e'
  const shown = {
    action: 'checkout',
    planId: 'pro',
    billingPeriod: 'monthly',
    intent: 'downgrade',
    fromPlan: 'business',
    fromPeriod: 'annual',
    endsAt: '2030-11-01T12:00:00.000Z',
    revision,
  }
  const active = {
    enabled: true,
    canManageBilling: true,
    plan: 'business',
    subscriptionStatus: 'active',
  }

  it('posts the precise renewal and revision a user saw and avoids a payment success message', async () => {
    hoisted.getCloudConfig.mockResolvedValue(active)
    hoisted.createHostedBillingSession.mockResolvedValue({ status: 'scheduled' })
    const result = await POST({ request: formRequest(shown) })
    expect(result.headers.get('location')).toBe('/admin/settings/billing')
    expect(hoisted.assertFitsPlan).toHaveBeenCalledWith('pro')
    expect(hoisted.createHostedBillingSession).toHaveBeenCalledWith({
      action: 'checkout',
      planId: 'pro',
      billingPeriod: 'monthly',
      downgrade: {
        planId: 'business',
        billingPeriod: 'annual',
        effectiveAt: shown.endsAt,
        revision,
      },
    })
  })

  it('passes the revision to replace a paid change with Free', async () => {
    hoisted.getCloudConfig.mockResolvedValue(active)
    hoisted.createHostedBillingSession.mockResolvedValue({ status: 'scheduled' })
    const free = { action: 'downgrade', planId: 'free', revision }
    await POST({ request: formRequest(free) })
    expect(hoisted.assertFitsPlan).toHaveBeenCalledWith('free')
    expect(hoisted.createHostedBillingSession).toHaveBeenCalledWith(free)
  })

  it('refuses a stale or incomplete paid downgrade before it can open checkout', async () => {
    hoisted.getCloudConfig.mockResolvedValue(active)
    for (const request of [
      checkoutRequest(),
      formRequest({ ...shown, fromPlan: 'enterprise' }),
      formRequest({ ...shown, endsAt: '' }),
      formRequest({ ...shown, planId: 'enterprise' }),
    ]) {
      const result = await POST({ request })
      expect(result.headers.get('location')).toContain('billing_error=workspace_changed')
    }
    expect(hoisted.createHostedBillingSession).not.toHaveBeenCalled()
  })

  it('requires billing access and a specific revision to keep a plan', async () => {
    const post = (value: string) =>
      POST({ request: formRequest({ action: 'keep-plan', revision: value }) })
    hoisted.getCloudConfig.mockResolvedValue({
      ...active,
      canUpgrade: true,
      canManageBilling: false,
    })
    expect((await post(revision)).headers.get('location')).toContain('billing_error=unavailable')
    hoisted.getCloudConfig.mockResolvedValue(active)
    expect((await post('bad')).headers.get('location')).toContain('billing_error=invalid')
    expect(hoisted.createHostedBillingSession).not.toHaveBeenCalled()
    hoisted.createHostedBillingSession.mockResolvedValue({ status: 'updated' })
    expect((await post(revision)).headers.get('location')).toBe('/admin/settings/billing')
    expect(hoisted.createHostedBillingSession).toHaveBeenCalledWith({
      action: 'keep-plan',
      revision,
    })
    expect(hoisted.assertFitsPlan).not.toHaveBeenCalled()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    hoisted.requireAuth.mockResolvedValue({ user: { id: 'user_1' } })
    hoisted.getCloudConfig.mockResolvedValue({
      enabled: true,
      canUpgrade: true,
      canManageBilling: true,
    })
    hoisted.createHostedBillingSession.mockResolvedValue({
      url: 'https://billing.example.com/checkout',
    })
  })

  it('ignores a posted seat quantity: a plan is one workspace', async () => {
    const res = await POST({ request: checkoutRequest(6) })
    expect(res.status).toBe(303)
    expect(hoisted.createHostedBillingSession).toHaveBeenCalledWith({
      action: 'checkout',
      planId: 'pro',
      billingPeriod: 'monthly',
    })
  })

  it('accepts business/enterprise checkout slugs and forwards those ids', async () => {
    await POST({
      request: formRequest({
        action: 'checkout',
        planId: 'business',
        billingPeriod: 'monthly',
      }),
    })
    expect(hoisted.createHostedBillingSession).toHaveBeenCalledWith({
      action: 'checkout',
      planId: 'business',
      billingPeriod: 'monthly',
    })

    hoisted.createHostedBillingSession.mockClear()
    await POST({
      request: formRequest({
        action: 'checkout',
        planId: 'enterprise',
        billingPeriod: 'annual',
      }),
    })
    expect(hoisted.createHostedBillingSession).toHaveBeenCalledWith({
      action: 'checkout',
      planId: 'enterprise',
      billingPeriod: 'annual',
    })
  })

  it('rejects leftover growth/scale checkout slugs', async () => {
    const growth = await POST({
      request: formRequest({
        action: 'checkout',
        planId: 'growth',
        billingPeriod: 'monthly',
      }),
    })
    expect(growth.headers.get('location')).toContain('billing_error=invalid')
    const scale = await POST({
      request: formRequest({
        action: 'checkout',
        planId: 'scale',
        billingPeriod: 'annual',
      }),
    })
    expect(scale.headers.get('location')).toContain('billing_error=invalid')
    expect(hoisted.createHostedBillingSession).not.toHaveBeenCalled()
  })

  it('bundles branding removal into the checkout only when the box was ticked', async () => {
    await POST({
      request: formRequest({
        action: 'checkout',
        planId: 'pro',
        billingPeriod: 'annual',
        brandingRemoval: 'true',
      }),
    })
    expect(hoisted.createHostedBillingSession).toHaveBeenCalledWith({
      action: 'checkout',
      planId: 'pro',
      billingPeriod: 'annual',
      brandingRemoval: true,
    })

    hoisted.createHostedBillingSession.mockClear()
    const res = await POST({
      request: formRequest({
        action: 'checkout',
        planId: 'pro',
        billingPeriod: 'annual',
        brandingRemoval: 'yes',
      }),
    })
    expect(res.headers.get('location')).toContain('billing_error=invalid')
    expect(hoisted.createHostedBillingSession).not.toHaveBeenCalled()
  })

  it('returns a resumed flash when the current plan set to end is chosen again', async () => {
    hoisted.getCloudConfig.mockResolvedValue({
      enabled: true,
      plan: 'pro',
      subscriptionStatus: 'active',
      trialActive: false,
      canUpgrade: false,
      canManageBilling: true,
      cancellationAt: '2026-09-14T00:00:00.000Z',
    })
    hoisted.createHostedBillingSession.mockResolvedValue({ status: 'updated' })
    const res = await POST({ request: checkoutRequest() })
    expect(hoisted.createHostedBillingSession).toHaveBeenCalledWith({
      action: 'checkout',
      planId: 'pro',
      billingPeriod: 'monthly',
    })
    expect(res.headers.get('location')).toBe('/admin/settings/billing?checkout=resumed')
  })

  it.each([
    ['a trial', { subscriptionStatus: 'active', trialActive: true }],
    ['a grant', { subscriptionStatus: null, trialActive: false }],
  ])('keeps the success flash for %s whose plan is set to end', async (_name, state) => {
    hoisted.getCloudConfig.mockResolvedValue({
      enabled: true,
      plan: 'pro',
      canUpgrade: true,
      canManageBilling: true,
      cancellationAt: '2026-09-14T00:00:00.000Z',
      ...state,
    })
    hoisted.createHostedBillingSession.mockResolvedValue({ status: 'updated' })
    const res = await POST({ request: checkoutRequest() })
    expect(res.headers.get('location')).toBe('/admin/settings/billing?checkout=success')
  })

  it('keeps the success flash for a plan change while a plan is set to end', async () => {
    hoisted.getCloudConfig.mockResolvedValue({
      enabled: true,
      plan: 'business',
      canUpgrade: false,
      canManageBilling: true,
      cancellationAt: '2026-09-14T00:00:00.000Z',
    })
    hoisted.createHostedBillingSession.mockResolvedValue({ status: 'updated' })
    const res = await POST({
      request: formRequest({ action: 'checkout', planId: 'enterprise', billingPeriod: 'monthly' }),
    })
    expect(res.headers.get('location')).toBe('/admin/settings/billing?checkout=success')
  })

  it.each([
    [{}, { action: 'portal' }],
    [{ flow: 'card' }, { action: 'portal' }],
    [{ flow: 'details' }, { action: 'portal', flow: 'details' }],
  ])('opens the portal flow posted as %o', async (fields, forwarded) => {
    hoisted.createHostedBillingSession.mockResolvedValue({
      url: 'https://billing.example.com/portal',
    })
    const res = await POST({ request: formRequest({ action: 'portal', ...fields }) })
    expect(hoisted.createHostedBillingSession).toHaveBeenCalledWith(forwarded)
    expect(res.headers.get('location')).toBe('https://billing.example.com/portal')
  })

  it('refuses an unknown portal flow', async () => {
    const res = await POST({ request: formRequest({ action: 'portal', flow: 'invoices' }) })
    expect(res.headers.get('location')).toContain('billing_error=invalid')
    expect(hoisted.createHostedBillingSession).not.toHaveBeenCalled()
  })

  describe('a resume', () => {
    const ending = {
      enabled: true,
      plan: 'pro',
      subscriptionStatus: 'active',
      trialActive: false,
      canUpgrade: false,
      canManageBilling: true,
      cancellationAt: '2026-09-14T12:00:00.000Z',
    }
    const resumeRequest = (fields: Record<string, string> = {}) =>
      formRequest({
        action: 'checkout',
        intent: 'resume',
        planId: 'pro',
        billingPeriod: 'monthly',
        endsAt: ending.cancellationAt,
        ...fields,
      })

    beforeEach(() => {
      hoisted.getCloudConfig.mockResolvedValue(ending)
      hoisted.fetchBillingCatalogue.mockResolvedValue({ currentBillingPeriod: 'monthly' })
      hoisted.createHostedBillingSession.mockResolvedValue({ status: 'updated' })
    })

    it('goes ahead while the plan shown is still the one set to end', async () => {
      const res = await POST({ request: resumeRequest() })
      // The backend checks the same plan, period and end date atomically.
      expect(hoisted.createHostedBillingSession).toHaveBeenCalledWith({
        action: 'checkout',
        planId: 'pro',
        billingPeriod: 'monthly',
        resume: { planId: 'pro', billingPeriod: 'monthly', cancelAt: ending.cancellationAt },
      })
      expect(res.headers.get('location')).toBe('/admin/settings/billing?checkout=resumed')
    })

    it('needs the end date the page showed', async () => {
      const res = await POST({
        request: formRequest({
          action: 'checkout',
          intent: 'resume',
          planId: 'pro',
          billingPeriod: 'monthly',
        }),
      })
      expect(res.headers.get('location')).toContain('billing_error=invalid')
      expect(hoisted.createHostedBillingSession).not.toHaveBeenCalled()
    })

    it('reports a catalogue that cannot be read as unavailable, not as a change', async () => {
      hoisted.fetchBillingCatalogue.mockRejectedValue(new Error('down'))
      const res = await POST({ request: resumeRequest() })
      expect(res.headers.get('location')).toContain('billing_error=unavailable')
      expect(hoisted.createHostedBillingSession).not.toHaveBeenCalled()
    })

    it.each([
      [
        'the plan changed',
        () => hoisted.getCloudConfig.mockResolvedValue({ ...ending, plan: 'business' }),
      ],
      [
        'the end was cleared',
        () => hoisted.getCloudConfig.mockResolvedValue({ ...ending, cancellationAt: null }),
      ],
      [
        'the period changed',
        () => hoisted.fetchBillingCatalogue.mockResolvedValue({ currentBillingPeriod: 'annual' }),
      ],
      ['the period is unknown', () => hoisted.fetchBillingCatalogue.mockResolvedValue({})],
      [
        'the end date moved',
        () =>
          hoisted.getCloudConfig.mockResolvedValue({
            ...ending,
            cancellationAt: '2026-10-14T12:00:00.000Z',
          }),
      ],
    ])('refuses before any change when %s', async (_name, arrange) => {
      arrange()
      const res = await POST({ request: resumeRequest() })
      expect(res.headers.get('location')).toBe(
        '/admin/settings/billing?billing_error=workspace_changed'
      )
      expect(hoisted.createHostedBillingSession).not.toHaveBeenCalled()
    })
  })

  it('forwards branding-removal purchase to the control plane', async () => {
    hoisted.createHostedBillingSession.mockResolvedValue({ status: 'updated' })
    const res = await POST({
      request: formRequest({ action: 'branding', billingPeriod: 'monthly' }),
    })
    expect(res.status).toBe(303)
    expect(hoisted.createHostedBillingSession).toHaveBeenCalledWith({
      action: 'branding',
      billingPeriod: 'monthly',
    })
    expect(res.headers.get('location')).toBe('/admin/settings/billing?checkout=success')
  })

  it('does not treat branding removal as a checkout success', async () => {
    hoisted.createHostedBillingSession.mockResolvedValue({ status: 'updated' })
    const res = await POST({
      request: formRequest({ action: 'branding-remove' }),
    })
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('/admin/settings/billing')
  })

  it('rejects a foreign Origin before talking to Stripe', async () => {
    const res = await POST({
      request: new Request('https://app.example.com/api/billing/session', {
        method: 'POST',
        headers: {
          origin: 'https://attacker.test',
          host: 'app.example.com',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          action: 'checkout',
          planId: 'pro',
          billingPeriod: 'monthly',
        }),
      }),
    })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'invalid_origin' })
    expect(hoisted.createHostedBillingSession).not.toHaveBeenCalled()
  })
})

describe('POST /api/billing/session refuses top-ups', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    hoisted.requireAuth.mockResolvedValue({ user: { id: 'user_1' } })
    hoisted.getCloudConfig.mockResolvedValue({
      enabled: true,
      canUpgrade: true,
      canManageBilling: true,
    })
    hoisted.createHostedBillingSession.mockResolvedValue({
      url: 'https://billing.example.com/checkout',
    })
  })

  it.each([
    ['AI usage', { meter: 'ai', packCents: '1000' }],
    ['email', { meter: 'email', packs: '1', packCents: '1000', packUnits: '10000' }],
    ['email without a quoted price', { meter: 'email', packs: '1' }],
    ['meterless', { packs: '1' }],
  ])('refuses an %s top-up through the invalid billing error', async (_label, fields) => {
    const res = await POST({ request: formRequest({ action: 'topup', ...fields }) })
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toContain('billing_error=invalid')
    expect(hoisted.createHostedBillingSession).not.toHaveBeenCalled()
  })
})

describe('POST /api/billing/session fit check', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    hoisted.requireAuth.mockResolvedValue({ user: { id: 'user_1' } })
    hoisted.createHostedBillingSession.mockResolvedValue({
      url: 'https://billing.example.com/checkout',
    })
  })

  it('lets an ended trial buy a cheaper paid plan without checking it against the trial plan', async () => {
    hoisted.getCloudConfig.mockResolvedValue({
      enabled: true,
      plan: 'free',
      trialActive: false,
      trialExpiresAt: '2026-11-01T00:00:00.000Z',
      canUpgrade: true,
      canManageBilling: true,
    })
    const res = await POST({ request: checkoutRequest() })
    expect(res.status).toBe(303)
    expect(hoisted.assertFitsPlan).not.toHaveBeenCalled()
    expect(hoisted.createHostedBillingSession).toHaveBeenCalled()
  })

  it('still checks a paid plan moving to a cheaper one', async () => {
    hoisted.getCloudConfig.mockResolvedValue({
      enabled: true,
      plan: 'business',
      canUpgrade: true,
      canManageBilling: true,
    })
    await POST({ request: checkoutRequest() })
    expect(hoisted.assertFitsPlan).toHaveBeenCalledWith('pro')
  })

  it('checks the switch to Free', async () => {
    hoisted.getCloudConfig.mockResolvedValue({
      enabled: true,
      plan: 'pro',
      canUpgrade: true,
      canManageBilling: true,
    })
    await POST({ request: formRequest({ action: 'downgrade', planId: 'free' }) })
    expect(hoisted.assertFitsPlan).toHaveBeenCalledWith('free')
  })
})
