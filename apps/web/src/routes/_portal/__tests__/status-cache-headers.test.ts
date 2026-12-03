// @vitest-environment node
/**
 * The public status page and its incident pages stay readable through an
 * origin outage when a CDN sits in front: an anonymous visitor's document is
 * shared-cacheable and may be served stale for a day while the origin errors.
 * A visitor with a session or token is never served from, or written to, the
 * shared cache. The loaders run as on the server (no `window`), with the real
 * cache helper and only the request and response headers stubbed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const http = vi.hoisted(() => ({
  requestHeaders: new Headers(),
  setResponseHeader: vi.fn(),
}))

vi.mock('@tanstack/react-start', () => {
  // The routes' query modules declare server functions with and without a
  // validator; both chains end in the handler itself.
  const builder = { handler: <T>(fn: T) => fn, validator: () => builder }
  return { createServerFn: () => builder }
})
vi.mock('@tanstack/react-start/server', () => ({
  getRequestHeaders: () => http.requestHeaders,
  setResponseHeader: http.setResponseHeader,
}))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: object) => ({ options }),
  notFound: () => new Error('not found'),
  Link: () => null,
}))
vi.mock('@/lib/shared/i18n', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loadAreaMessages: async () => ({}),
}))
vi.mock('@/lib/server/functions/status', () => ({}))
vi.mock('@/lib/server/functions/status-subscriptions', () => ({}))
vi.mock('@/lib/server/functions/status-monitors', () => ({}))
vi.mock('@/lib/server/functions/status-incidents', () => ({}))

type Loader = (args: { context: unknown; params: Record<string, string> }) => Promise<unknown>

const routes: Array<[string, () => Promise<{ Route: unknown }>, Record<string, string>]> = [
  ['status page', () => import('../status.index'), {}],
  ['incident page', () => import('../status.$incidentId'), { incidentId: 'status_incident_1' }],
]

function context() {
  return {
    queryClient: { ensureQueryData: vi.fn().mockResolvedValue({ title: 'API errors' }) },
    visitorLocale: 'en',
    settings: { name: 'Acme' },
  }
}

beforeEach(() => {
  http.requestHeaders = new Headers()
  http.setResponseHeader.mockReset()
})

describe.each(routes)('%s', (_name, load, params) => {
  async function runLoader() {
    const { Route } = await load()
    const loader = (Route as { options: { loader: Loader } }).options.loader
    await loader({ context: context(), params })
  }

  it('is shared-cacheable and served stale through an outage for an anonymous visitor', async () => {
    await runLoader()
    expect(http.setResponseHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'public, s-maxage=60, stale-while-revalidate=600, stale-if-error=86400'
    )
  })

  it.each([
    ['a session cookie', { cookie: 'session=abc' }],
    ['a Bearer token', { authorization: 'Bearer abc' }],
  ])('stays out of the shared cache for a visitor with %s', async (_label, headers) => {
    http.requestHeaders = new Headers(headers)
    await runLoader()
    expect(http.setResponseHeader).not.toHaveBeenCalledWith('Cache-Control', expect.anything())
  })
})
