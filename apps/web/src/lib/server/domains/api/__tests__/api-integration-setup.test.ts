// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
})

async function setup(key = '', required = false, skip = false) {
  vi.stubEnv('API_KEY', key)
  vi.stubEnv('API_BASE_URL', 'http://127.0.0.1:1/api/v1')
  vi.stubEnv('REQUIRE_LIVE_API', String(required))
  vi.stubEnv('SKIP_INTEGRATION', String(skip))
  return import('./api-integration.helpers')
}

it('registers an ordinary run without credentials as skipped', async () => {
  expect((await setup()).SKIP_INTEGRATION).toBe(true)
})

it('honours an explicit skip with a configured key', async () => {
  expect((await setup('test-only', false, true)).SKIP_INTEGRATION).toBe(true)
})

it('fails a required run with no key before sending a request', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const api = await setup('', true)
  expect(api.SKIP_INTEGRATION).toBe(false)
  await expect(api.checkServerAndSetup(api.createTestState())).rejects.toThrow('API_KEY')
  expect(fetch).not.toHaveBeenCalled()
})

it('rejects contradictory settings without making a request', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const api = await setup('test-only', true, true)
  expect(api.SKIP_INTEGRATION).toBe(false)
  await expect(api.checkServerAndSetup(api.createTestState())).rejects.toThrow('SKIP_INTEGRATION')
  expect(fetch).not.toHaveBeenCalled()
})

it.each([401, 503])('fails a configured live run on HTTP %i', async (status) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status })))
  const api = await setup('test-only')
  expect(api.SKIP_INTEGRATION).toBe(false)
  await expect(api.checkServerAndSetup(api.createTestState())).rejects.toThrow(
    'GET /boards (HTTP ' + status + ')'
  )
})

it('fails setup when the server cannot be reached', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unavailable')))
  const api = await setup('test-only')
  await expect(api.checkServerAndSetup(api.createTestState())).rejects.toThrow('unavailable')
})

it('requires a seeded post before running assertions', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: [{ id: 'board_one' }] }))
    .mockResolvedValueOnce(Response.json({ data: [] }))
  vi.stubGlobal('fetch', fetch)
  const api = await setup('test-only')
  await expect(api.checkServerAndSetup(api.createTestState())).rejects.toThrow(
    'seeded data in /posts'
  )
  expect(new URL(fetch.mock.calls[1]![0]).searchParams.get('sort')).toBe('oldest')
})

it('avoids a transient board created by another live suite', async () => {
  const boards = [
    { id: 'board_new', createdAt: '2026-01-15T00:00:00.000Z' },
    { id: 'board_seed', createdAt: '2025-01-15T00:00:00.000Z' },
  ]
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ data: boards })))
  const api = await setup('test-only')
  await expect(api.seededId('/boards')).resolves.toBe('board_seed')
})
