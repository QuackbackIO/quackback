import { describe, it, expect, beforeEach, vi } from 'vitest'
import { PERMISSIONS as P, type PermissionKey } from '@/lib/shared/permissions'

const state = vi.hoisted(() => ({ held: new Set<PermissionKey>(), save: vi.fn() }))
vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => ({ validator: () => ({ handler: (fn: unknown) => fn }) }),
}))
vi.mock('../auth-helpers', () => {
  const assertPermission = (_: unknown, key: PermissionKey) => {
    if (!state.held.has(key)) throw new Error(key)
  }
  return {
    assertPermission,
    requireAuth: async ({ permission }: { permission: PermissionKey }) => {
      assertPermission(null, permission)
      return { principal: { id: 'caller' }, permissions: [...state.held] }
    },
  }
})
vi.mock('@/lib/server/integrations/save', () => ({ saveIntegration: state.save }))
import { saveSegmentConnectionFn } from '../segment-integration'

describe('Segment connection consent', () => {
  beforeEach(() => {
    state.held = new Set([P.INTEGRATION_MANAGE, P.PEOPLE_MANAGE, P.SEGMENT_MANAGE])
    state.save.mockClear()
  })
  const save = () =>
    saveSegmentConnectionFn({
      data: { incomingSecret: 'synthetic-for-connection', outgoingEnabled: false },
    })
  it.each([P.INTEGRATION_MANAGE, P.PEOPLE_MANAGE, P.SEGMENT_MANAGE])(
    'requires %s before persisting the connection',
    async (key) => {
      state.held.delete(key)
      await expect(save()).rejects.toThrow(key)
      expect(state.save).not.toHaveBeenCalled()
    }
  )
  it('passes all grants to the locked save', async () => {
    await expect(save()).resolves.toEqual({ success: true })
    expect(state.save).toHaveBeenCalledWith(
      'segment',
      expect.objectContaining({ principalId: 'caller', permissions: [...state.held] })
    )
  })
})
