import { beforeEach, expect, it, vi } from 'vitest'

const transport = vi.hoisted(() => ({ provider: vi.fn(), guarded: vi.fn() }))
vi.mock('../provider-fetch', () => ({ providerFetch: transport.provider }))
vi.mock('@/lib/server/content/ssrf-guard', () => ({ safeFetch: transport.guarded }))
import { verifyFreshdesk, verifyShortcut, verifyStripe } from '../direct-connection'

beforeEach(() => vi.resetAllMocks())

it('uses the fixed provider transport for Shortcut and Stripe without redirects', async () => {
  transport.provider.mockImplementation(async () =>
    Response.json({ workspace2: { name: 'Example', url_slug: 'example' } })
  )
  expect((await verifyShortcut({ apiToken: 'test' })).config.workspaceSlug).toBe('example')
  expect((await verifyStripe({ apiKey: 'test' })).config.workspaceName).toBe('Stripe')
  for (const url of [
    'https://api.app.shortcut.com/api/v3/member',
    'https://api.stripe.com/v1/balance',
  ]) {
    expect(transport.provider).toHaveBeenCalledWith(
      url,
      expect.objectContaining({ redirect: 'error', signal: expect.any(AbortSignal) })
    )
  }
  expect(transport.guarded).not.toHaveBeenCalled()
})

it('uses the guarded transport for a tenant-specific Freshdesk URL', async () => {
  transport.guarded.mockResolvedValueOnce(Response.json({ name: 'Example Help' }))
  expect((await verifyFreshdesk({ subdomain: 'example', apiKey: 'test' })).config).toEqual({
    subdomain: 'example',
    workspaceName: 'Example Help',
  })
  expect(transport.guarded).toHaveBeenCalledWith(
    'https://example.freshdesk.com/api/v2/settings/helpdesk',
    expect.objectContaining({ timeoutMs: 15000, onOverflow: 'error' })
  )
  expect(transport.provider).not.toHaveBeenCalled()
  transport.guarded.mockResolvedValueOnce(new Response(null, { status: 401 }))
  await expect(verifyFreshdesk({ subdomain: 'example', apiKey: 'test' })).rejects.toMatchObject({
    code: 'CONNECTION_TEST_FAILED',
  })
})
