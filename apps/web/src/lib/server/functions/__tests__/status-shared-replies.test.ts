import { beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({
  permissions: [] as string[],
  requireAuth: vi.fn(),
}))

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const chain = {
      validator: () => chain,
      handler: (fn: unknown) => fn,
    }
    return chain
  },
}))

vi.mock('../auth-helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../auth-helpers')>()),
  requireAuth: auth.requireAuth,
}))

import { retryLinkedRepliesFn, setLinkedReplyFn } from '../status-conversation-links'

// An unknown target exercises the real permission checks without scheduling a send.
const data = { targetId: 'missing', body: 'Resolved' }
const grants = ['conversation.reply', 'conversation.view', 'conversation.view_all']

describe.each([
  ['plan', () => setLinkedReplyFn({ data })],
  ['retry', () => retryLinkedRepliesFn({ data })],
] as const)('shared incident replies (%s)', (_, invoke) => {
  beforeEach(() => {
    auth.requireAuth.mockReset().mockImplementation(() => ({
      scope: 'dashboard',
      permissions: auth.permissions,
      principal: { role: 'member' },
    }))
  })

  it.each(grants)('requires %s before looking up a shared plan', async (missing) => {
    auth.permissions = grants.filter((p) => p !== missing)
    await expect(invoke()).rejects.toThrow("Requires permission '" + missing + "'")
    expect(auth.requireAuth).toHaveBeenCalledWith({ permission: 'status_page.publish' })
  })

  it('reaches the target check with all grants', async () => {
    auth.permissions = grants
    await expect(invoke()).resolves.toMatchObject({ ok: false })
  })
})
