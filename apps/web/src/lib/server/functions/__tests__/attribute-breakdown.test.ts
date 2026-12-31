import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  policyActorFromAuth: vi.fn(),
  attributeValueBreakdown: vi.fn(),
}))
vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => ({ validator: () => ({ handler: (fn: unknown) => fn }) }),
}))
vi.mock('../auth-helpers', async (original) => ({
  ...(await original<typeof import('../auth-helpers')>()),
  requireAuth: mocks.requireAuth,
  policyActorFromAuth: mocks.policyActorFromAuth,
}))
vi.mock('../../domains/conversation-attributes/attribute-reporting', () => mocks)

import { attributeBreakdownFn } from '../support-reporting'

const data = { key: 'topic', from: '2026-01-01T00:00:00Z', to: '2026-01-07T00:00:00Z' }
const viewer = {
  principal: { role: 'member' },
  scope: 'dashboard',
  permissions: ['analytics.view'],
}

describe('attribute reports in a dashboard session', () => {
  it('refuses a reporting-only role before reading any field values', async () => {
    vi.clearAllMocks()
    mocks.requireAuth.mockResolvedValue(viewer)
    await expect(attributeBreakdownFn({ data })).rejects.toThrow(
      "Requires permission 'conversation.view'"
    )
    expect(mocks.requireAuth).toHaveBeenCalledWith({ permission: 'analytics.view' })
    expect(mocks.attributeValueBreakdown).not.toHaveBeenCalled()
  })

  it('passes the signed-in actor to the report for row filtering', async () => {
    vi.clearAllMocks()
    const ctx = { ...viewer, permissions: ['analytics.view', 'conversation.view'] }
    const actor = { principalType: 'user', principalId: 'teammate' }
    mocks.requireAuth.mockResolvedValue(ctx)
    mocks.policyActorFromAuth.mockResolvedValue(actor)
    mocks.attributeValueBreakdown.mockResolvedValue({ unset: 0, values: [] })
    await attributeBreakdownFn({ data })
    expect(mocks.policyActorFromAuth).toHaveBeenCalledWith(ctx)
    expect(mocks.attributeValueBreakdown).toHaveBeenCalledExactlyOnceWith(
      'topic',
      new Date(data.from),
      new Date(data.to),
      actor
    )
  })
})
