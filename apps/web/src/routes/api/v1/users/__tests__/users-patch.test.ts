/**
 * PATCH /api/v1/users/:principalId: a principal that is not a portal user
 * (unknown, or a teammate) is refused as a missing user. The real service and
 * error mapping run; only the database lookup is stubbed to find nothing.
 */
import { describe, expect, it, vi } from 'vitest'
import { generateId } from '@quackback/ids'

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))
vi.mock('@/lib/server/domains/api/auth', () => ({
  withApiKeyAuth: vi.fn(async () => ({ role: 'admin' })),
}))
vi.mock('@/lib/server/db', async (importOriginal) => {
  const lookup = {
    from: () => lookup,
    where: () => lookup,
    for: async () => [],
  }
  const tx = { select: () => lookup }
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    db: { transaction: (run: (database: typeof tx) => Promise<unknown>) => run(tx) },
  }
})

import { Route } from '../$principalId'

type Patch = (args: { request: Request; params: Record<string, string> }) => Promise<Response>

describe('PATCH /api/v1/users/:principalId', () => {
  it('refuses a principal that is not a portal user as a missing user', async () => {
    const principalId = generateId('principal')
    const { PATCH } = (Route as unknown as { options: { server: { handlers: { PATCH: Patch } } } })
      .options.server.handlers

    const res = await PATCH({
      request: new Request(`http://test/api/v1/users/${principalId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Renamed' }),
      }),
      params: { principalId },
    })

    expect(res.status).toBe(404)
    const { error } = await res.json()
    expect(error.code).toBe('NOT_FOUND')
    expect(error.message).toMatch(/user not found/i)
    expect(error.message).not.toContain('Member')
  })
})
