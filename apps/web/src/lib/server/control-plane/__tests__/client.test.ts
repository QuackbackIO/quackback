import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  fetch: vi.fn(),
}))

vi.mock('@/lib/server/workspaces/workspace-context', () => ({
  getCurrentWorkspace: () => ({ id: 'workspace-1' }),
  getWorkspaceSecretKey: () => 'workspace-a-secret-key-000000000000000000',
}))

import {
  deriveControlPlaneCredential,
  fetchBillingCatalogue,
  fetchOwnerWorkspaces,
  leaveCloudWorkspace,
  pushWorkspaceMembership,
  previewWorkspaceDeletion,
  wipeCloudWorkspace,
  ControlPlaneUnavailableError,
  openOwnerWorkspace,
  transferWorkspaceOwnership,
  reportTrialActivation,
  reportWorkspaceUsage,
  requestWorkspaceIdentityMutation,
  fetchWorkspaceCustomDomains,
  createHostedBillingSession,
  normalizeBillingCatalogue,
  startWorkspaceTrial,
} from '../client'

beforeEach(() => {
  process.env.QUACKBACK_CONTROL_PLANE_URL = 'https://control.example.com'
  hoisted.fetch.mockReset()
  vi.stubGlobal('fetch', hoisted.fetch)
})

describe('workspace control-plane credential', () => {
  const revision = '7921840f-d98d-4d6d-9683-6ddfd064142e'
  const effectiveAt = '2030-01-01T00:00:00.000Z'
  const scheduledDowngrade = {
    planId: 'pro',
    billingPeriod: 'annual',
    brandingRemoval: true,
    revision,
    effectiveAt,
  }

  it('validates scheduled changes and drops unrecognized provider fields', async () => {
    const read = (change: object) => {
      hoisted.fetch.mockResolvedValueOnce(
        Response.json({
          version: 1,
          plans: [],
          currency: 'usd',
          recommendedPlanId: 'pro',
          paidDowngradeAt: effectiveAt,
          scheduledDowngrade: change,
        })
      )
      return fetchBillingCatalogue()
    }
    expect(
      (await read({ ...scheduledDowngrade, privateField: 'provider' })).scheduledDowngrade
    ).toEqual(scheduledDowngrade)
    for (const patch of [{ revision: 'bad' }, { effectiveAt: 'yesterday' }, { planId: 'free' }]) {
      await expect(read({ ...scheduledDowngrade, ...patch })).rejects.toThrow()
    }
  })

  it('requires a matching outcome when scheduling or keeping a plan', async () => {
    const checkout = {
      action: 'checkout',
      planId: 'pro',
      billingPeriod: 'annual',
      downgrade: { planId: 'business', billingPeriod: 'monthly', effectiveAt, revision: null },
    } as const
    const keep = { action: 'keep-plan', revision } as const
    for (const [input, expected, wrong] of [
      [checkout, 'scheduled', 'updated'],
      [keep, 'updated', 'scheduled'],
    ] as const) {
      hoisted.fetch.mockResolvedValueOnce(Response.json({ status: expected }))
      expect(await createHostedBillingSession(input)).toEqual({ status: expected })
      for (const result of [{ status: wrong }, { url: 'https://example.test/payment' }]) {
        hoisted.fetch.mockResolvedValueOnce(Response.json(result))
        await expect(createHostedBillingSession(input)).rejects.toThrow()
      }
    }
  })

  it('matches the stable per-workspace derivation contract', () => {
    const a = deriveControlPlaneCredential('workspace-a-secret-key-000000000000000000')
    const b = deriveControlPlaneCredential('workspace-b-secret-key-000000000000000000')
    expect(a).toMatch(/^qbint_[A-Za-z0-9_-]{43}$/)
    expect(deriveControlPlaneCredential('workspace-a-secret-key-000000000000000000')).toBe(a)
    expect(a).not.toBe(b)
  })

  it('refuses weak source material', () => {
    expect(() => deriveControlPlaneCredential('short')).toThrow('too short')
  })

  it.each(['started', 'already_started'] as const)(
    'accepts the control plane trial status %s',
    async (status) => {
      hoisted.fetch.mockResolvedValue(new Response(JSON.stringify({ status }), { status: 200 }))

      await expect(
        reportTrialActivation({
          idempotencyKey: 'starter:one',
          resolution: 'created',
          artifactType: 'board',
          occurredAt: '2026-08-14T12:00:00.000Z',
        })
      ).resolves.toBe(status)
    }
  )

  it('sends only customer identity fields and no caller-supplied workspace authority', async () => {
    hoisted.fetch.mockResolvedValue(
      new Response(JSON.stringify({ projectionToken: 'signed-projection' }), { status: 200 })
    )
    await expect(
      requestWorkspaceIdentityMutation({ displayName: 'Acme', platformLabel: 'acme' })
    ).resolves.toEqual({ projectionToken: 'signed-projection' })
    const [, init] = hoisted.fetch.mock.calls[0] as [URL, RequestInit]
    expect(JSON.parse(String(init.body))).toEqual({ displayName: 'Acme', platformLabel: 'acme' })
    expect(String(init.body)).not.toContain('workspaceId')
    expect(String(init.body)).not.toContain('instanceId')
  })

  it('sends a custom-domain action without a workspace authority field', async () => {
    hoisted.fetch.mockResolvedValue(
      new Response(JSON.stringify({ projectionToken: 'signed-projection' }), { status: 200 })
    )
    await requestWorkspaceIdentityMutation({
      customDomain: { action: 'add', hostname: 'feedback.acme.test' },
    })
    const [, init] = hoisted.fetch.mock.calls[0] as [URL, RequestInit]
    expect(JSON.parse(String(init.body))).toEqual({
      customDomain: { action: 'add', hostname: 'feedback.acme.test' },
    })
    expect(String(init.body)).not.toContain('workspaceId')
    expect(String(init.body)).not.toContain('instanceId')
  })

  it('sends a proven zone with a custom-domain action exactly as given', async () => {
    hoisted.fetch.mockResolvedValue(
      new Response(JSON.stringify({ projectionToken: 'signed-projection' }), { status: 200 })
    )
    const proof = {
      source: 'sso' as const,
      zone: 'acme.test',
      record: { name: '_quackback-verify.acme.test', value: 'qb-domain-verify=tok' },
    }
    await requestWorkspaceIdentityMutation({
      customDomain: { action: 'refresh', hostname: 'feedback.acme.test', proof },
    })
    const [, init] = hoisted.fetch.mock.calls[0] as [URL, RequestInit]
    expect(JSON.parse(String(init.body))).toEqual({
      customDomain: { action: 'refresh', hostname: 'feedback.acme.test', proof },
    })
  })

  it('keeps whether the operator accepted a proven zone on each hostname', async () => {
    const row = {
      hostname: 'feedback.acme.test',
      readiness: 'pending',
      isPrimary: false,
      updatedAt: '2026-10-01T12:00:00.000Z',
      cnameTarget: 'edge.example.net',
      ownershipTxt: null,
      ownershipProof: null,
      ownership: 'proven-zone',
      ownershipSource: 'email-sending',
    }
    hoisted.fetch.mockResolvedValue(
      new Response(JSON.stringify({ customDomains: [row] }), { status: 200 })
    )
    await expect(fetchWorkspaceCustomDomains()).resolves.toEqual([row])
  })

  it("keeps each hostname's routing and ownership state, dropping malformed values", async () => {
    const row = {
      hostname: 'feedback.acme.test',
      readiness: 'pending',
      isPrimary: false,
      updatedAt: '2026-10-01T12:00:00.000Z',
      cnameTarget: 'edge.example.net',
      ownershipTxt: null,
      ownershipProof: { name: '_quackback-challenge.feedback.acme.test', value: 'tok' },
    }
    hoisted.fetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          customDomains: [
            { ...row, routing: 'ready', ownershipVerified: false },
            { ...row, hostname: 'help.acme.test', routing: 'live', ownershipVerified: 'yes' },
          ],
        }),
        { status: 200 }
      )
    )
    await expect(fetchWorkspaceCustomDomains()).resolves.toEqual([
      { ...row, routing: 'ready', ownershipVerified: false },
      { ...row, hostname: 'help.acme.test' },
    ])
  })

  it('loads the billing catalogue over GET without a workspace id', async () => {
    hoisted.fetch.mockResolvedValue(
      new Response(JSON.stringify({ version: 1, plans: [], currency: 'usd' }), { status: 200 })
    )
    await fetchBillingCatalogue()
    const [url, init] = hoisted.fetch.mock.calls[0] as [URL, RequestInit]
    expect(String(url)).toContain('/api/v1/internal/billing/catalogue')
    expect(init.method).toBe('GET')
    expect(init.body).toBeUndefined()
  })

  it('keeps pro/business/enterprise catalogue slugs and maps leftover growth/scale', () => {
    const normalised = normalizeBillingCatalogue({
      version: 1,
      currency: 'usd',
      annualDiscountMonths: 2,
      recommendedPlanId: 'pro',
      brandingRemoval: { monthlyCents: 5900, annualCents: 59000 },
      lastTrialPlanId: 'scale',
      trialedPlanIds: ['pro', 'business'],
      aiIncludedCentsPerMonth: { pro: 1000, business: 3000, scale: 10000 },
      plans: [
        {
          id: 'pro',
          name: 'Pro',
          rank: 1,
          priceMonthlyCents: 3700,
          priceYearlyCents: 34800,
          billedPer: 'workspace',
          bestFor: 'Small teams',
          highlights: [],
          recommended: true,
        },
        {
          id: 'business',
          name: 'Business',
          rank: 2,
          priceMonthlyCents: 7500,
          priceYearlyCents: 70800,
          billedPer: 'workspace',
          bestFor: 'Growing teams',
          highlights: [],
          recommended: false,
        },
        {
          id: 'scale',
          name: 'Enterprise',
          rank: 3,
          priceMonthlyCents: 12900,
          priceYearlyCents: 118800,
          billedPer: 'workspace',
          bestFor: 'Security',
          highlights: [],
          recommended: false,
        },
      ],
    })
    expect(normalised.recommendedPlanId).toBe('pro')
    expect(normalised.lastTrialPlanId).toBe('enterprise')
    expect(normalised.trialedPlanIds).toEqual(['pro', 'business'])
    expect(normalised.aiIncludedCentsPerMonth).toEqual({
      pro: 1000,
      business: 3000,
      enterprise: 10000,
    })
    expect(normalised.plans.map((plan) => plan.id)).toEqual(['pro', 'business', 'enterprise'])
  })

  it('forwards checkout and trial aliases as canonical plan ids', async () => {
    hoisted.fetch.mockResolvedValue(
      new Response(JSON.stringify({ url: 'https://billing.example.com/checkout' }), { status: 200 })
    )
    await createHostedBillingSession({
      action: 'checkout',
      planId: 'scale',
      billingPeriod: 'annual',
    })
    const [, checkoutInit] = hoisted.fetch.mock.calls[0] as [URL, RequestInit]
    expect(JSON.parse(String(checkoutInit.body))).toMatchObject({
      action: 'checkout',
      planId: 'enterprise',
    })

    hoisted.fetch.mockResolvedValue(
      new Response(JSON.stringify({ status: 'started' }), { status: 200 })
    )
    await startWorkspaceTrial('pro')
    const [, trialInit] = hoisted.fetch.mock.calls[1] as [URL, RequestInit]
    expect(JSON.parse(String(trialInit.body))).toEqual({ planId: 'pro' })

    hoisted.fetch.mockResolvedValue(
      new Response(JSON.stringify({ status: 'started' }), { status: 200 })
    )
    await startWorkspaceTrial('growth')
    const [, leftoverTrial] = hoisted.fetch.mock.calls[2] as [URL, RequestInit]
    expect(JSON.parse(String(leftoverTrial.body))).toEqual({ planId: 'pro' })
  })

  it('sends the resume check with a resume checkout only', async () => {
    hoisted.fetch.mockImplementation(
      async () => new Response(JSON.stringify({ status: 'updated' }), { status: 200 })
    )
    const resume = {
      planId: 'pro',
      billingPeriod: 'monthly',
      cancelAt: '2026-09-14T12:00:00.000Z',
    } as const
    await createHostedBillingSession({
      action: 'checkout',
      planId: 'pro',
      billingPeriod: 'monthly',
      resume,
    })
    await createHostedBillingSession({
      action: 'checkout',
      planId: 'pro',
      billingPeriod: 'monthly',
    })
    const [, withResume] = hoisted.fetch.mock.calls[0] as [URL, RequestInit]
    const [, plain] = hoisted.fetch.mock.calls[1] as [URL, RequestInit]
    expect(JSON.parse(String(withResume.body))).toEqual({
      action: 'checkout',
      planId: 'pro',
      billingPeriod: 'monthly',
      resume,
    })
    expect(JSON.parse(String(plain.body))).toEqual({
      action: 'checkout',
      planId: 'pro',
      billingPeriod: 'monthly',
    })
  })

  it('sends the portal flow only when one is given', async () => {
    hoisted.fetch.mockImplementation(
      async () =>
        new Response(JSON.stringify({ url: 'https://billing.example.com/portal' }), { status: 200 })
    )
    await createHostedBillingSession({ action: 'portal', flow: 'details' })
    await createHostedBillingSession({ action: 'portal' })
    const [, details] = hoisted.fetch.mock.calls[0] as [URL, RequestInit]
    const [, card] = hoisted.fetch.mock.calls[1] as [URL, RequestInit]
    expect(JSON.parse(String(details.body))).toEqual({ action: 'portal', flow: 'details' })
    expect(JSON.parse(String(card.body))).toEqual({ action: 'portal' })
  })

  it('lists owner workspaces over GET without a workspace id', async () => {
    hoisted.fetch.mockResolvedValue(
      new Response(JSON.stringify({ workspaces: [] }), { status: 200 })
    )
    await fetchOwnerWorkspaces()
    const [url, init] = hoisted.fetch.mock.calls[0] as [URL, RequestInit]
    expect(String(url)).toBe('https://control.example.com/api/v1/internal/workspaces')
    expect(String(url)).not.toContain('workspaceId')
    expect(String(url)).not.toContain('instanceId')
    expect(init.method).toBe('GET')
    expect(init.body).toBeUndefined()
  })

  it('transfers ownership with only toEmail in the body', async () => {
    hoisted.fetch.mockResolvedValue(
      new Response(JSON.stringify({ ownerEmail: 'mate@example.com' }), { status: 200 })
    )
    await transferWorkspaceOwnership('mate@example.com')
    const [url, init] = hoisted.fetch.mock.calls[0] as [URL, RequestInit]
    expect(String(url)).toContain('/api/v1/internal/ownership')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ toEmail: 'mate@example.com' })
    expect(String(init.body)).not.toContain('workspaceId')
    expect(String(init.body)).not.toContain('instanceId')
  })

  it('posts a usage snapshot without a workspace authority field', async () => {
    hoisted.fetch.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }))
    await reportWorkspaceUsage({
      month: '2026-07',
      aiTokens: 10,
      emailsSent: 3,
      teamSeatCount: 2,
      pendingInviteCount: 1,
      postCount: 4,
      boardCount: 1,
    })
    const [url, init] = hoisted.fetch.mock.calls[0] as [URL, RequestInit]
    expect(String(url)).toContain('/api/v1/internal/usage/report')
    expect(JSON.parse(String(init.body))).toEqual({
      month: '2026-07',
      aiTokens: 10,
      emailsSent: 3,
      teamSeatCount: 2,
      pendingInviteCount: 1,
      postCount: 4,
      boardCount: 1,
    })
    expect(String(init.body)).not.toContain('workspaceId')
  })

  it('pushes desired seats without a workspace authority field', async () => {
    hoisted.fetch.mockResolvedValue(new Response(JSON.stringify({ kept: 2 }), { status: 200 }))
    await pushWorkspaceMembership(['admin@acme.test', 'mate@acme.test'])
    const [url, init] = hoisted.fetch.mock.calls[0] as [URL, RequestInit]
    expect(String(url)).toContain('/api/v1/internal/membership/reconcile')
    expect(JSON.parse(String(init.body))).toEqual({
      emails: ['admin@acme.test', 'mate@acme.test'],
    })
    expect(String(init.body)).not.toContain('workspaceId')
    expect(String(init.body)).not.toContain('instanceId')
  })

  it('leaves with only the actor email in the body', async () => {
    hoisted.fetch.mockResolvedValue(new Response(JSON.stringify({ left: true }), { status: 200 }))
    await leaveCloudWorkspace('mate@example.com')
    const [url, init] = hoisted.fetch.mock.calls[0] as [URL, RequestInit]
    expect(String(url)).toContain('/api/v1/internal/membership/leave')
    expect(JSON.parse(String(init.body))).toEqual({ email: 'mate@example.com' })
    expect(String(init.body)).not.toContain('workspaceId')
  })

  it('opens a sibling with only instanceId in the body', async () => {
    hoisted.fetch.mockResolvedValue(
      new Response(
        JSON.stringify({ url: 'https://south63792f.quackback.co.uk/auth/open-handoff?ott=x' }),
        { status: 200 }
      )
    )
    await expect(openOwnerWorkspace('inst_south')).resolves.toMatch(/^https:\/\//)
    const [url, init] = hoisted.fetch.mock.calls[0] as [URL, RequestInit]
    expect(String(url)).toContain('/api/v1/internal/workspaces/open')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ instanceId: 'inst_south' })
    expect(String(init.body)).not.toContain('workspaceId')
    expect(String(init.body)).not.toContain('returnUrl')
  })

  it('transfers ownership with only toEmail', async () => {
    hoisted.fetch.mockResolvedValue(
      new Response(JSON.stringify({ ownerEmail: 'mate@example.com' }), { status: 200 })
    )
    await transferWorkspaceOwnership('mate@example.com')
    const [, init] = hoisted.fetch.mock.calls[0] as [URL, RequestInit]
    expect(String(hoisted.fetch.mock.calls[0][0])).toContain('/api/v1/internal/ownership')
    expect(JSON.parse(String(init.body))).toEqual({ toEmail: 'mate@example.com' })
    expect(String(init.body)).not.toContain('workspaceId')
  })

  it('leaves with only email', async () => {
    hoisted.fetch.mockResolvedValue(new Response(JSON.stringify({ left: true }), { status: 200 }))
    await leaveCloudWorkspace('mate@example.com')
    expect(JSON.parse(String((hoisted.fetch.mock.calls[0] as [URL, RequestInit])[1].body))).toEqual(
      {
        email: 'mate@example.com',
      }
    )
  })

  it('wipes with only confirm wipe and no workspace id', async () => {
    hoisted.fetch.mockResolvedValue(new Response(JSON.stringify({ wiped: true }), { status: 200 }))
    await wipeCloudWorkspace()
    const [url, init] = hoisted.fetch.mock.calls[0] as [URL, RequestInit]
    expect(String(url)).toContain('/api/v1/internal/lifecycle/soft-delete')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ confirm: 'wipe' })
    expect(String(init.body)).not.toContain('workspaceId')
    expect(String(init.body)).not.toContain('instanceId')
  })

  it('keeps the status and code of a refused deletion', async () => {
    hoisted.fetch.mockResolvedValue(
      Response.json({ error: 'billing_stop_failed' }, { status: 409 })
    )
    await expect(wipeCloudWorkspace()).rejects.toMatchObject({
      status: 409,
      message: 'billing_stop_failed',
    })
  })

  it('reads the deletion preview over GET', async () => {
    const preview = {
      host: 'portal.example.test',
      paid: false,
      planName: null,
      endsAt: null,
      purgeAt: '2099-03-22T00:00:00.000Z',
      openInvoice: false,
    }
    hoisted.fetch.mockResolvedValue(Response.json(preview))
    await expect(previewWorkspaceDeletion()).resolves.toEqual(preview)
    const [url, init] = hoisted.fetch.mock.calls[0] as [URL, RequestInit]
    expect(url.pathname).toBe('/api/v1/internal/lifecycle/soft-delete')
    expect(init.method).toBe('GET')
  })

  it.each([[{}], [{ paid: 'yes' }], [{ paid: null }], [null]])(
    'treats the malformed deletion preview %j as unavailable',
    async (body) => {
      hoisted.fetch.mockResolvedValue(Response.json(body))
      await expect(previewWorkspaceDeletion()).rejects.toBeInstanceOf(ControlPlaneUnavailableError)
    }
  )
})
