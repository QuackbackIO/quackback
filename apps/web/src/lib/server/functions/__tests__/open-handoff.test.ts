import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { consumeOpenHandoff, ottVerifyRequest } from '../origin-transfer'
import {
  CUSTOMER_HOST_HEADER,
  CUSTOMER_HOST_SIG_HEADER,
  signCustomerHost,
} from '@/lib/server/workspaces/saas-edge-host'

const hoisted = vi.hoisted(() => {
  const snapshotRows: { value: string; expiresAt: Date }[][] = []
  return {
    handler: vi.fn(),
    getSession: vi.fn(),
    snapshotRows,
    nextSnapshot: () => snapshotRows.shift() ?? [],
    planOpen: false,
    admins: ['user_admin'] as string[],
    signedIn: 'user_admin',
  }
})

vi.mock('@/lib/server/domains/onboarding/launch-landing', () => ({
  isLaunchPlanOpen: async () => hoisted.planOpen,
  isWorkspaceAdmin: async (userId: string) => hoisted.admins.includes(userId),
}))

vi.mock('@/lib/server/auth', () => ({
  auth: { handler: hoisted.handler, api: { getSession: hoisted.getSession } },
}))

vi.mock('@/lib/server/db', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => hoisted.nextSnapshot(),
        }),
      }),
    }),
    insert: () => ({
      values: async () => undefined,
    }),
  },
  verification: {
    id: 'id',
    identifier: 'identifier',
    value: 'value',
    expiresAt: 'expiresAt',
  },
  eq: () => true,
}))

describe('ottVerifyRequest', () => {
  it('verifies as the workspace, not the control-plane referrer', () => {
    const request = ottVerifyRequest(
      'token-1',
      new Headers({
        host: 'ws-abc.quackback.io',
        cookie: 'cf_clearance=x',
        referer: 'https://app.quackback.io/dashboard',
        origin: 'https://app.quackback.io',
        'x-forwarded-proto': 'https',
      })
    )
    expect(request.url).toBe('https://ws-abc.quackback.io/api/auth/one-time-token/verify')
    expect(request.headers.get('origin')).toBe('https://ws-abc.quackback.io')
    expect(request.headers.get('referer')).toBeNull()
    expect(request.headers.get('cookie')).toBe('cf_clearance=x')
  })

  describe('a custom domain served through the edge', () => {
    const secret = 'edge-secret'
    const edgeHeaders = (signature: string) =>
      new Headers({
        host: 'origin.up.railway.app',
        'x-forwarded-proto': 'https',
        [CUSTOMER_HOST_HEADER]: 'support.example.com',
        [CUSTOMER_HOST_SIG_HEADER]: signature,
      })

    beforeEach(() => {
      vi.stubEnv('QUACKBACK_SAAS_RAILWAY_ORIGIN', 'origin.up.railway.app')
      vi.stubEnv('QUACKBACK_SAAS_EDGE_SECRET', secret)
    })
    afterEach(() => {
      vi.unstubAllEnvs()
    })

    it('verifies as the customer domain the edge signed, not the origin host', () => {
      const request = ottVerifyRequest(
        'token-1',
        edgeHeaders(signCustomerHost(secret, 'support.example.com'))
      )
      expect(request.url).toBe('https://support.example.com/api/auth/one-time-token/verify')
      expect(request.headers.get('origin')).toBe('https://support.example.com')
    })

    it('ignores a customer domain whose signature does not verify', () => {
      const request = ottVerifyRequest(
        'token-1',
        edgeHeaders(signCustomerHost('wrong-secret', 'support.example.com'))
      )
      expect(request.headers.get('origin')).toBe('https://origin.up.railway.app')
    })
  })
})

describe('consumeOpenHandoff', () => {
  beforeEach(() => {
    hoisted.handler.mockReset()
    hoisted.getSession.mockReset()
    hoisted.getSession.mockResolvedValue(null)
    hoisted.snapshotRows.length = 0
    hoisted.planOpen = false
    hoisted.signedIn = 'user_admin'
  })

  it('does not require an identity projection', async () => {
    hoisted.snapshotRows.push([{ value: 'sess', expiresAt: new Date(Date.now() + 60_000) }])
    hoisted.handler.mockResolvedValue({
      ok: true,
      headers: {
        getSetCookie: () => ['session=abc; Path=/; HttpOnly'],
        get: () => null,
      },
    })
    const headers = new Headers({
      host: 'ws-abc.quackback.io',
      cookie: 'cf_clearance=x',
      referer: 'https://app.quackback.io/',
    })
    const result = await consumeOpenHandoff({ ott: 'token-1', headers })
    expect(result).toEqual({
      kind: 'redirect',
      to: '/',
      cookies: ['session=abc; Path=/; HttpOnly'],
    })
    expect(hoisted.handler).toHaveBeenCalledOnce()
    const verifyRequest = hoisted.handler.mock.calls[0]?.[0] as Request
    expect(verifyRequest.url).toBe('https://ws-abc.quackback.io/api/auth/one-time-token/verify')
    expect(verifyRequest.headers.get('origin')).toBe('https://ws-abc.quackback.io')
    expect(verifyRequest.headers.get('referer')).toBeNull()
    expect(hoisted.getSession).not.toHaveBeenCalled()
  })

  it('refuses a missing or rejected token without a silent no-op', async () => {
    await expect(consumeOpenHandoff({})).resolves.toEqual({ kind: 'error', status: 'invalid' })
    hoisted.handler.mockResolvedValue(new Response('no', { status: 400 }))
    await expect(consumeOpenHandoff({ ott: 'dead' })).resolves.toEqual({
      kind: 'error',
      status: 'invalid',
    })
    expect(hoisted.getSession).not.toHaveBeenCalled()
  })

  it('continues when the spent token is remounted with the new session', async () => {
    hoisted.handler.mockResolvedValue(new Response('no', { status: 400 }))
    hoisted.getSession.mockResolvedValue({ user: { id: 'user_1' } })
    const headers = new Headers({ cookie: 'session=abc' })
    await expect(consumeOpenHandoff({ ott: 'spent', headers })).resolves.toEqual({
      kind: 'redirect',
      to: '/',
      cookies: [],
    })
    expect(hoisted.getSession).toHaveBeenCalledWith({ headers })
  })

  it('lands on the workspace root even if a wizard returnTo is supplied', async () => {
    hoisted.snapshotRows.push([{ value: 'sess', expiresAt: new Date(Date.now() + 60_000) }])
    hoisted.handler.mockResolvedValue({
      ok: true,
      headers: {
        getSetCookie: () => ['session=abc; Path=/; HttpOnly'],
        get: () => null,
      },
    })
    await expect(
      consumeOpenHandoff({ ott: 'token-1', returnTo: '/onboarding/workspace' })
    ).resolves.toMatchObject({ kind: 'redirect', to: '/' })
  })

  it('retries when a parallel GET consumed the token before snapshot', async () => {
    const live = { value: 'sess', expiresAt: new Date(Date.now() + 60_000) }
    hoisted.snapshotRows.push([], [live])
    hoisted.handler.mockResolvedValue({
      ok: true,
      headers: {
        getSetCookie: () => ['session=abc; Path=/; HttpOnly'],
        get: () => null,
      },
    })

    await expect(consumeOpenHandoff({ ott: 'token-1' })).resolves.toEqual({
      kind: 'redirect',
      to: '/',
      cookies: ['session=abc; Path=/; HttpOnly'],
    })
    expect(hoisted.handler).toHaveBeenCalledTimes(1)
  })

  describe('where Visit workspace lands', () => {
    const signIn = () => {
      hoisted.snapshotRows.push([{ value: 'sess', expiresAt: new Date(Date.now() + 60_000) }])
      hoisted.handler.mockResolvedValue({
        ok: true,
        headers: { getSetCookie: () => ['session=abc; Path=/; HttpOnly'], get: () => null },
        json: async () => ({ user: { id: hoisted.signedIn } }),
      })
    }

    it('opens the admin while the launch plan is still open', async () => {
      hoisted.planOpen = true
      signIn()
      await expect(
        consumeOpenHandoff({ ott: 'token-1', returnTo: '/roadmap' })
      ).resolves.toMatchObject({ kind: 'redirect', to: '/admin' })
    })

    it('never sends a teammate who is not an admin to the plan', async () => {
      hoisted.planOpen = true
      hoisted.signedIn = 'user_member'
      signIn()
      const result = await consumeOpenHandoff({ ott: 'token-1', returnTo: '/roadmap' })
      expect(result).toEqual({
        kind: 'redirect',
        to: '/roadmap',
        cookies: ['session=abc; Path=/; HttpOnly'],
      })
    })

    it('honours a safe same-origin returnTo once the plan is done', async () => {
      signIn()
      await expect(
        consumeOpenHandoff({ ott: 'token-1', returnTo: '/admin/inbox?c=1' })
      ).resolves.toMatchObject({ kind: 'redirect', to: '/admin/inbox?c=1' })
    })

    it('falls back to the root for a hostile returnTo', async () => {
      for (const returnTo of [
        'https://evil.example/x',
        '//evil.example',
        '/\\evil.example',
        '/admin\u0000x',
        '/admin\nSet-Cookie: x',
        'javascript:alert(1)',
      ]) {
        signIn()
        await expect(consumeOpenHandoff({ ott: 'token-1', returnTo })).resolves.toMatchObject({
          kind: 'redirect',
          to: '/',
        })
      }
    })
  })
})
