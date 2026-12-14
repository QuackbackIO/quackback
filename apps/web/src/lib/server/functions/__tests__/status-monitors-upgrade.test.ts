/**
 * The Monitors list's upgrade offer: shown to a billing manager in every
 * state the billing route serves, and never to someone who cannot open
 * Plan & billing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSIONS } from '@/lib/shared/permissions'

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const chain = { validator: () => chain, handler: (fn: unknown) => fn }
    return chain
  },
}))

const auth = vi.hoisted(() => ({ permissions: [] as string[] }))
vi.mock('../auth-helpers', () => ({ requireAuth: async () => auth }))

vi.mock('@/lib/server/domains/status/status.monitor-health', () => ({
  listMonitorHealth: async () => ({ monitors: [], limits: { maxMonitors: 0 } }),
}))

const cloud = vi.hoisted(() => ({ enabled: true, canUpgrade: true, canManageBilling: false }))
vi.mock('@/lib/server/domains/settings/cloud/cloud.service', () => ({
  getCloudConfig: async () => cloud,
}))

const { listStatusMonitorHealthFn } = await import('../status-monitors')
const list = listStatusMonitorHealthFn as unknown as () => Promise<{
  upgrade: { canUpgrade: boolean } | null
}>

describe('listStatusMonitorHealthFn upgrade offer', () => {
  beforeEach(() => {
    auth.permissions = [PERMISSIONS.STATUS_PAGE_MANAGE, PERMISSIONS.BILLING_MANAGE]
    Object.assign(cloud, { enabled: true, canUpgrade: true, canManageBilling: false })
  })

  it.each([
    ['an ended card-free trial', true, false],
    ['a paid plan', false, true],
  ])('offers a billing manager the plan on %s', async (_state, canUpgrade, canManageBilling) => {
    Object.assign(cloud, { canUpgrade, canManageBilling })
    expect((await list()).upgrade?.canUpgrade).toBe(true)
  })

  it('offers nothing to someone without billing.manage', async () => {
    auth.permissions = [PERMISSIONS.STATUS_PAGE_MANAGE]
    Object.assign(cloud, { canUpgrade: true, canManageBilling: true })
    expect((await list()).upgrade?.canUpgrade).toBe(false)
  })
})
