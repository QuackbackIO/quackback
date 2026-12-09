/**
 * The open-handoff and origin-transfer loaders spend their token on the
 * request that renders the page. A load in the browser (Back after signing
 * in, which invalidates every cached match) must answer "no longer valid"
 * instead of calling the server-only consume, which throws there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The client build compiles a createServerOnlyFn into a stub that throws.
vi.mock('@tanstack/react-start', () => ({
  createServerOnlyFn:
    <A extends unknown[], R>(fn: (...args: A) => R) =>
    (...args: A): R => {
      if (typeof window !== 'undefined') {
        throw new Error('createServerOnlyFn() functions can only be called on the server!')
      }
      return fn(...args)
    },
}))

const mockSetResponseHeader = vi.fn()
const requestHeaders = new Headers({ host: 'acme.example' })
vi.mock('@tanstack/react-start/server', () => ({
  getRequestHeaders: () => requestHeaders,
  setResponseHeader: (...args: unknown[]) => mockSetResponseHeader(...args),
}))

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  createFileRoute: (_path: string) => (opts: unknown) => ({ options: opts }),
}))

const mockConsumeOpenHandoff = vi.fn()
const mockConsumeOriginTransfer = vi.fn()
vi.mock('@/lib/server/functions/origin-transfer', () => ({
  consumeOpenHandoff: (args: unknown) => mockConsumeOpenHandoff(args),
  consumeOriginTransfer: (args: unknown) => mockConsumeOriginTransfer(args),
}))

import { Route as OpenHandoffRoute } from '../auth.open-handoff'
import { Route as OriginTransferRoute } from '../auth.origin-transfer'

type Loader = (ctx: { location: { search: Record<string, string> } }) => Promise<unknown>

const ROUTES = [
  {
    name: 'open-handoff',
    loader: (OpenHandoffRoute as unknown as { options: { loader: Loader } }).options.loader,
    consume: mockConsumeOpenHandoff,
  },
  {
    name: 'origin-transfer',
    loader: (OriginTransferRoute as unknown as { options: { loader: Loader } }).options.loader,
    consume: mockConsumeOriginTransfer,
  },
]

const search = { ott: 'token-1', returnTo: '/ok' }

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe.each(ROUTES)('$name loader', ({ loader, consume }) => {
  it('answers "no longer valid" in the browser without calling the consume', async () => {
    expect(typeof window).toBe('object')

    await expect(loader({ location: { search } })).resolves.toEqual({
      kind: 'error',
      status: 'invalid',
    })
    expect(consume).not.toHaveBeenCalled()
  })

  it('spends the token on the server and sets its cookies', async () => {
    vi.stubGlobal('window', undefined)
    const redirect = { kind: 'redirect', to: '/ok', cookies: ['session=abc; Path=/'] }
    consume.mockResolvedValueOnce(redirect)

    await expect(loader({ location: { search } })).resolves.toEqual(redirect)
    expect(consume).toHaveBeenCalledTimes(1)
    expect(consume.mock.calls[0][0]).toMatchObject({ ...search, headers: requestHeaders })
    expect(mockSetResponseHeader).toHaveBeenCalledWith('Set-Cookie', redirect.cookies)
  })

  it('passes a spent token on the server through as the error page', async () => {
    vi.stubGlobal('window', undefined)
    consume.mockResolvedValueOnce({ kind: 'error', status: 'invalid' })

    await expect(loader({ location: { search } })).resolves.toEqual({
      kind: 'error',
      status: 'invalid',
    })
    expect(consume).toHaveBeenCalledTimes(1)
    expect(mockSetResponseHeader).not.toHaveBeenCalled()
  })
})
