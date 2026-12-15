/**
 * The framework binding decides one thing: whether the Host header picks the
 * database at all. A single-workspace install has one database and no
 * registry, so the request must pass through untouched.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const tenancy = { isPooledTenancy: false }
const resolveWorkspaceAndContinue = vi.fn()

vi.mock('@/lib/server/config', () => ({ config: tenancy }))
vi.mock('@/lib/server/workspaces/request-scope', () => ({ resolveWorkspaceAndContinue }))

type ServerFn = (opts: { request: Request; next: () => unknown }) => Promise<unknown>

async function run(request: Request, next: () => unknown): Promise<unknown> {
  const { workspaceContextMiddleware } = await import('../workspace-context')
  const server = (workspaceContextMiddleware as unknown as { options: { server: ServerFn } })
    .options.server
  return server({ request, next })
}

const webhook = () =>
  new Request('http://feedback.example.com/api/integrations/github/webhook', { method: 'POST' })

describe('workspaceContextMiddleware', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('passes every request straight through on a single-workspace install', async () => {
    tenancy.isPooledTenancy = false
    const next = vi.fn(() => 'served')
    expect(await run(webhook(), next)).toBe('served')
    expect(next).toHaveBeenCalledTimes(1)
    expect(resolveWorkspaceAndContinue).not.toHaveBeenCalled()
  })

  it('resolves the workspace from the host under pooled tenancy', async () => {
    tenancy.isPooledTenancy = true
    resolveWorkspaceAndContinue.mockResolvedValue('resolved')
    const request = webhook()
    expect(await run(request, () => 'served')).toBe('resolved')
    expect(resolveWorkspaceAndContinue).toHaveBeenCalledWith(expect.objectContaining({ request }))
  })
})
