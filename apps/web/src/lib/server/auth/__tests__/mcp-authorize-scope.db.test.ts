/**
 * What an MCP authorize request is given, on the real auth server and real
 * Postgres, rolled back after each test.
 *
 * The consent page can grant more than a client asked for, so the authorize
 * route sends the whole catalogue to the provider whenever that page is going
 * to be shown. These tests pin the other half: a request the provider answers
 * without the page is answered with the client's own request, never with the
 * catalogue, whatever consent the person stored earlier. Every case drives the
 * app's routes as a browser and a client do, and reads the scope out of the
 * issued token.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createId, type PrincipalId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  oauthClient,
  oauthConsent,
  oauthResource,
  principal,
  session,
  settings,
  user,
} from '@/lib/server/db'
import { ensureMcpOauthResource } from '@/lib/server/auth/ensure-mcp-oauth-resource'
import {
  API_KEY_SCOPES,
  MCP_AS_SCOPES,
  MCP_FIRST_CONNECT_SCOPES,
} from '@/lib/server/domains/api-keys/api-key-scopes'
// Static imports: these module graphs are heavy, and loading them inside a
// test body would spend its timeout on the transform.
import { handleMcpRequest } from '@/lib/server/mcp/handler'
import * as authCatchAllRoute from '@/routes/api/auth/$'
import * as consentStartRoute from '@/routes/oauth/consent_.start'

// An origin of its own: building auth upserts the MCP resource row for the
// base URL, and each test holds a transaction on it.
vi.hoisted(() => {
  process.env.BASE_URL = 'http://localhost:3197'
  process.env.SECRET_KEY = 'test-secret-key-for-authorize-scope-0123456789ab'
})

const request = vi.hoisted(() => ({ headers: new Headers() }))
vi.mock('@tanstack/react-start/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-start/server')>()),
  getRequestHeaders: () => request.headers,
}))

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

// The client is a Client ID Metadata Document, served by a stand-in transport
// (the real one refuses loopback).
const CLIENT_ID = 'https://chat.example.com/oauth/client-metadata.json'
const REDIRECT_URI = 'https://chat.example.com/oauth/callback'
vi.mock('@better-auth/cimd/node', () => ({
  fetchClientMetadataResource: async () =>
    Response.json(
      {
        client_id: 'https://chat.example.com/oauth/client-metadata.json',
        client_name: 'Chat Example',
        client_uri: 'https://chat.example.com',
        redirect_uris: ['https://chat.example.com/oauth/callback'],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      },
      { headers: { 'cache-control': 'max-age=3600' } }
    ),
}))

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db
      .select({ id: oauthClient.id, discovery: oauthClient.clientDiscoveryId })
      .from(oauthClient)
      .limit(0)
  },
})

const ORIGIN = 'http://localhost:3197'
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWEFEjXk'
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url')

const FULL = MCP_AS_SCOPES.join(' ')
/** What today's 401 challenge asks for: every capability, no refresh token. */
const CHALLENGE_SCOPE = API_KEY_SCOPES.join(' ')
/** What a client holding the older reads-only challenge asks for. */
const OLD_READS_SCOPE = 'read:feedback read:article read:chat'

type Handler = (ctx: { request: Request }) => Promise<Response> | Response
function handlers(mod: { Route: { options: unknown } }) {
  return (mod.Route.options as { server: { handlers: { GET: Handler; POST: Handler } } }).server
    .handlers
}

async function getAuth() {
  const { getAuth } = await import('@/lib/server/auth/index')
  return getAuth()
}

interface Person {
  userId: UserId
  headers: Headers
}

async function signedIn(): Promise<Person> {
  const userId = createId('user') as UserId
  await testDb.insert(user).values({
    id: userId,
    name: 'Dana Admin',
    email: `dana-${Math.random().toString(36).slice(2, 8)}@example.com`,
    emailVerified: true,
  })
  const token = `tok-${Math.random().toString(36).slice(2, 12)}`
  await testDb.insert(session).values({
    id: `sess-${token}`,
    token,
    userId,
    scope: 'dashboard',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    updatedAt: new Date(),
  })
  await testDb.insert(principal).values({
    id: createId('principal') as PrincipalId,
    userId,
    role: 'admin',
    type: 'user',
    createdAt: new Date(),
  })
  return { userId, headers: new Headers({ authorization: `Bearer ${token}`, origin: ORIGIN }) }
}

/** Where an authorize request ended up. */
type Outcome =
  /** The consent page, with the signed query it will post back. */
  | { kind: 'consent'; query: URLSearchParams; raw: string }
  /** Straight back to the client with a code: no screen was shown. */
  | { kind: 'code'; code: string }
  /** Back to the client with an OAuth error. */
  | { kind: 'error'; error: string }
  /** The sign-in page. */
  | { kind: 'login' }
  /** Anything else: a response that is not a redirect. */
  | { kind: 'other'; status: number; body: string }

const BASE_PARAMS = {
  response_type: 'code',
  client_id: CLIENT_ID,
  redirect_uri: REDIRECT_URI,
  state: 'state-1',
  code_challenge: CHALLENGE,
  code_challenge_method: 'S256',
  resource: `${ORIGIN}/api/mcp`,
}

/** Follows the app's own redirects, as a browser does, to where the person lands. */
async function follow(headers: Headers, first: Response): Promise<Outcome> {
  let res = first
  for (let hop = 0; hop < 6; hop++) {
    const location = res.headers.get('location')
    if (!location) return { kind: 'other', status: res.status, body: await res.text() }
    const url = new URL(location, ORIGIN)
    if (location.startsWith(REDIRECT_URI)) {
      const code = url.searchParams.get('code')
      if (code) return { kind: 'code', code }
      return { kind: 'error', error: url.searchParams.get('error') ?? 'unknown' }
    }
    if (url.pathname === '/auth/login') return { kind: 'login' }
    if (url.pathname === '/oauth/consent') {
      const raw = url.searchParams.get('oauth_query') ?? ''
      return { kind: 'consent', query: new URLSearchParams(raw), raw }
    }
    const next = new Request(url, { headers })
    if (url.pathname === '/oauth/consent/start')
      res = await handlers(consentStartRoute).GET({ request: next })
    else if (url.pathname.startsWith('/api/auth/'))
      res = await handlers(authCatchAllRoute).GET({ request: next })
    else return { kind: 'other', status: res.status, body: location }
  }
  throw new Error('authorize did not settle within six redirects')
}

/** An authorize request through the app's route. `scope: null` sends none. */
async function authorize(
  headers: Headers,
  params: Record<string, string | null> = {},
  opts: { method?: 'GET' | 'POST'; path?: string } = {}
): Promise<Outcome> {
  const query = new URLSearchParams(BASE_PARAMS)
  for (const [key, value] of Object.entries(params)) {
    if (value === null) query.delete(key)
    else query.set(key, value)
  }
  const path = opts.path ?? '/api/auth/oauth2/authorize'
  if (opts.method === 'POST') {
    const post = new Headers(headers)
    post.set('content-type', 'application/x-www-form-urlencoded')
    return follow(
      headers,
      await handlers(authCatchAllRoute).POST({
        request: new Request(`${ORIGIN}${path}`, {
          method: 'POST',
          headers: post,
          body: query.toString(),
        }),
      })
    )
  }
  return follow(
    headers,
    await handlers(authCatchAllRoute).GET({
      request: new Request(`${ORIGIN}${path}?${query}`, { headers }),
    })
  )
}

/** Accept on the consent page with `scope`; where the provider sends the person next. */
async function accept(
  headers: Headers,
  consent: Outcome,
  scope: string
): Promise<{ status: number; code: string | null; body: string }> {
  if (consent.kind !== 'consent') throw new Error(`expected the consent page, got ${consent.kind}`)
  const auth = await getAuth()
  const res = await auth.handler(
    new Request(`${ORIGIN}/api/auth/oauth2/consent`, {
      method: 'POST',
      headers: { ...Object.fromEntries(headers), 'content-type': 'application/json' },
      body: JSON.stringify({ accept: true, scope, oauth_query: consent.raw }),
    })
  )
  const body = await res.text()
  let code: string | null = null
  try {
    code = new URL((JSON.parse(body) as { url: string }).url).searchParams.get('code')
  } catch {
    code = null
  }
  return { status: res.status, code, body }
}

interface Issued {
  /**
   * The scope inside the access token, which is what `/api/mcp` enforces: the
   * capabilities only. Identity scopes and `offline_access` are not bound to
   * the resource, so a grant of `offline_access` shows as a refresh token.
   */
  scope: string[]
  refreshToken: boolean
  accessToken: string
}

async function exchange(code: string): Promise<Issued> {
  const res = await handlers(authCatchAllRoute).POST({
    request: new Request(`${ORIGIN}/api/auth/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        client_id: CLIENT_ID,
        code_verifier: VERIFIER,
      }).toString(),
    }),
  })
  const tokens = (await res.json()) as { access_token?: string; refresh_token?: string }
  expect(res.status, JSON.stringify(tokens)).toBe(200)
  const payload = JSON.parse(
    Buffer.from(tokens.access_token!.split('.')[1]!, 'base64url').toString()
  ) as { scope?: string }
  return {
    scope: (payload.scope ?? '').split(' ').filter(Boolean),
    refreshToken: Boolean(tokens.refresh_token),
    accessToken: tokens.access_token!,
  }
}

/** The token a request is answered with when no screen is shown. */
async function issuedSilently(outcome: Outcome): Promise<Issued> {
  expect(outcome.kind, JSON.stringify(outcome)).toBe('code')
  return exchange((outcome as { code: string }).code)
}

/** A person who has already granted the client `scope` on the consent page. */
async function personWhoGranted(scope: string): Promise<Person> {
  const person = await signedIn()
  const consent = await authorize(person.headers, { scope: `${CHALLENGE_SCOPE} offline_access` })
  const accepted = await accept(person.headers, consent, scope)
  expect(accepted.status, accepted.body).toBe(200)
  await exchange(accepted.code!)
  const [stored] = await testDb.select().from(oauthConsent)
  expect([...(stored?.scopes ?? [])].sort()).toEqual(scope.split(' ').sort())
  return person
}

const sorted = (scopes: readonly string[]) => [...scopes].sort()

describe.skipIf(!fixture.available)('MCP authorize scope (real DB, rolled back)', () => {
  beforeEach(async () => {
    await fixture.begin()
    await ensureMcpOauthResource({
      db: testDb as unknown as Parameters<typeof ensureMcpOauthResource>[0]['db'],
      table: oauthResource,
      identifier: `${ORIGIN}/api/mcp`,
      allowedScopes: API_KEY_SCOPES,
    })
    // A slug of its own: other suites hold `acme` in their own transactions.
    await testDb.insert(settings).values({
      id: createId('workspace'),
      name: 'Acme',
      slug: 'acme-authorize-scope',
      createdAt: new Date(),
    })
    const { resetAuth } = await import('@/lib/server/auth/index')
    resetAuth()
    request.headers = new Headers()
  })
  afterEach(async () => {
    vi.unstubAllGlobals()
    await fixture.rollback()
  })
  afterAll(fixture.close)

  describe('a person who granted the client everything', () => {
    it('answers a request for one read with that read only', async () => {
      const person = await personWhoGranted(FULL)
      for (const prompt of [null, 'none']) {
        const issued = await issuedSilently(
          await authorize(person.headers, { scope: 'read:feedback', prompt })
        )
        expect(issued.scope, `prompt=${prompt}`).toEqual(['read:feedback'])
        expect(issued.refreshToken, `prompt=${prompt}`).toBe(false)
      }
    })

    it('answers the full challenge without a screen, with exactly what was asked', async () => {
      const person = await personWhoGranted(FULL)
      const plain = await issuedSilently(
        await authorize(person.headers, { scope: CHALLENGE_SCOPE })
      )
      expect(sorted(plain.scope)).toEqual(sorted(API_KEY_SCOPES))
      expect(plain.refreshToken).toBe(false)

      const staying = await issuedSilently(
        await authorize(person.headers, { scope: `${CHALLENGE_SCOPE} offline_access` })
      )
      expect(sorted(staying.scope)).toEqual(sorted(API_KEY_SCOPES))
      expect(staying.refreshToken).toBe(true)
    })

    it('asks again when a request names no capability, rather than assuming all of them', async () => {
      const person = await personWhoGranted(FULL)
      for (const scope of [null, '', 'openid', 'openid profile email offline_access']) {
        const outcome = await authorize(person.headers, { scope })
        expect(outcome.kind, `scope=${scope}`).toBe('consent')
      }
    })

    it('asks again for the older reads-only connect, whose default is full access', async () => {
      const person = await personWhoGranted(FULL)
      const outcome = await authorize(person.headers, { scope: OLD_READS_SCOPE })
      expect(outcome.kind).toBe('consent')
      // The page can still grant full access from here.
      const accepted = await accept(person.headers, outcome, FULL)
      expect(accepted.status, accepted.body).toBe(200)
      const issued = await exchange(accepted.code!)
      expect(sorted(issued.scope)).toEqual(sorted(API_KEY_SCOPES))
      expect(issued.refreshToken).toBe(true)
    })

    it('answers a silent request that names no capability with the reads, never the writes', async () => {
      const person = await personWhoGranted(FULL)
      for (const scope of [null, '']) {
        const issued = await issuedSilently(
          await authorize(person.headers, { scope, prompt: 'none' })
        )
        expect(sorted(issued.scope), `scope=${scope}`).toEqual(sorted(MCP_FIRST_CONNECT_SCOPES))
        expect(issued.refreshToken).toBe(false)
      }
      // Naming no capability is the same request, and may ask to stay signed in.
      const staying = await issuedSilently(
        await authorize(person.headers, { scope: 'openid offline_access', prompt: 'none' })
      )
      expect(sorted(staying.scope)).toEqual(sorted(MCP_FIRST_CONNECT_SCOPES))
      expect(staying.refreshToken).toBe(true)
    })

    it('answers a silent reads-only connect with those reads', async () => {
      const person = await personWhoGranted(FULL)
      const issued = await issuedSilently(
        await authorize(person.headers, { scope: OLD_READS_SCOPE, prompt: 'none' })
      )
      expect(sorted(issued.scope)).toEqual(sorted(OLD_READS_SCOPE.split(' ')))
    })

    it('gives a write its own read and nothing else', async () => {
      const person = await personWhoGranted(FULL)
      const issued = await issuedSilently(
        await authorize(person.headers, {
          scope: 'read:feedback read:article read:chat read:settings write:feedback',
        })
      )
      expect(sorted(issued.scope)).toEqual(sorted([...MCP_FIRST_CONNECT_SCOPES, 'write:feedback']))
      const bare = await issuedSilently(
        await authorize(person.headers, { scope: 'write:article', prompt: 'none' })
      )
      expect(sorted(bare.scope)).toEqual(['read:article', 'write:article'])
    })

    it('drops a scope the server does not know instead of refusing the request', async () => {
      const person = await personWhoGranted(FULL)
      const issued = await issuedSilently(
        await authorize(person.headers, { scope: 'read:feedback mcp claudeai' })
      )
      expect(issued.scope).toEqual(['read:feedback'])
    })

    it('applies the same rules to a form-posted request', async () => {
      const person = await personWhoGranted(FULL)
      const post = { method: 'POST' } as const

      const narrow = await issuedSilently(
        await authorize(person.headers, { scope: 'read:feedback' }, post)
      )
      expect(narrow.scope).toEqual(['read:feedback'])
      expect(narrow.refreshToken).toBe(false)

      expect((await authorize(person.headers, { scope: null }, post)).kind).toBe('consent')

      const silent = await issuedSilently(
        await authorize(person.headers, { scope: null, prompt: 'none' }, post)
      )
      expect(sorted(silent.scope)).toEqual(sorted(MCP_FIRST_CONNECT_SCOPES))
    })

    it('reads a form post from its body, not from the address', async () => {
      const person = await personWhoGranted(FULL)
      const body = new URLSearchParams({ ...BASE_PARAMS, scope: 'read:feedback', prompt: 'none' })
      const headers = new Headers(person.headers)
      headers.set('content-type', 'application/x-www-form-urlencoded')
      const outcome = await follow(
        person.headers,
        await handlers(authCatchAllRoute).POST({
          request: new Request(
            `${ORIGIN}/api/auth/oauth2/authorize?scope=${encodeURIComponent(FULL)}`,
            { method: 'POST', headers, body: body.toString() }
          ),
        })
      )
      expect((await issuedSilently(outcome)).scope).toEqual(['read:feedback'])
    })

    it('takes the first of a repeated scope or prompt, in a form post and in the address', async () => {
      const person = await personWhoGranted(FULL)
      const repeated = new URLSearchParams({ ...BASE_PARAMS, prompt: 'none' })
      repeated.append('scope', 'read:feedback')
      repeated.append('scope', FULL)
      repeated.append('prompt', 'consent')

      const headers = new Headers(person.headers)
      headers.set('content-type', 'application/x-www-form-urlencoded')
      const posted = await follow(
        person.headers,
        await handlers(authCatchAllRoute).POST({
          request: new Request(`${ORIGIN}/api/auth/oauth2/authorize`, {
            method: 'POST',
            headers,
            body: repeated.toString(),
          }),
        })
      )
      expect((await issuedSilently(posted)).scope).toEqual(['read:feedback'])

      const got = await follow(
        person.headers,
        await handlers(authCatchAllRoute).GET({
          request: new Request(`${ORIGIN}/api/auth/oauth2/authorize?${repeated}`, {
            headers: person.headers,
          }),
        })
      )
      expect((await issuedSilently(got)).scope).toEqual(['read:feedback'])
    })

    it('gives no code to a request the route cannot read', async () => {
      const person = await personWhoGranted(FULL)
      const headers = new Headers(person.headers)
      headers.set('content-type', 'application/json')
      const json = await follow(
        person.headers,
        await handlers(authCatchAllRoute).POST({
          request: new Request(`${ORIGIN}/api/auth/oauth2/authorize`, {
            method: 'POST',
            headers,
            body: JSON.stringify(BASE_PARAMS),
          }),
        })
      )
      expect(json.kind, JSON.stringify(json)).toBe('other')

      // No body at all: the parameters ride the address, which a POST ignores.
      const bodiless = await follow(
        person.headers,
        await handlers(authCatchAllRoute).POST({
          request: new Request(
            `${ORIGIN}/api/auth/oauth2/authorize?${new URLSearchParams(BASE_PARAMS)}`,
            { method: 'POST', headers: person.headers }
          ),
        })
      )
      expect(bodiless.kind, JSON.stringify(bodiless)).toBe('other')

      // Other spellings of the path: none may reach the provider unshaped.
      for (const path of [
        '/api/auth/oauth2/authorize/',
        '/api/auth//oauth2/authorize',
        '/api/auth/oauth2//authorize',
        '/api/auth/OAuth2/Authorize',
        '/api/auth/oauth2/%61uthorize',
        '/api/auth/oauth2/authorize;x',
      ]) {
        for (const method of ['GET', 'POST'] as const) {
          const outcome = await authorize(person.headers, { scope: null }, { path, method })
          expect(outcome, `${method} ${path}`).toEqual({ kind: 'other', status: 404, body: '' })
        }
      }
    })

    it('issues a narrow token the MCP endpoint accepts', async () => {
      const person = await personWhoGranted(FULL)
      const issued = await issuedSilently(
        await authorize(person.headers, { scope: 'read:feedback' })
      )
      const auth = await getAuth()
      const realFetch = globalThis.fetch
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        return url.endsWith('/api/auth/jwks')
          ? auth.handler(new Request(url))
          : realFetch(input, init)
      })
      const res = await handleMcpRequest(
        new Request(`${ORIGIN}/api/mcp`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: `Bearer ${issued.accessToken}`,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
        })
      )
      expect(res.status).toBe(200)
    })
  })

  describe('a person who granted the client only some of it', () => {
    const GRANTED = 'openid profile email offline_access read:feedback'

    it('does not ask again for what was granted', async () => {
      const person = await personWhoGranted(GRANTED)
      const again = await issuedSilently(
        await authorize(person.headers, { scope: 'openid offline_access read:feedback' })
      )
      expect(again.scope).toEqual(['read:feedback'])
      expect(again.refreshToken).toBe(true)

      const silent = await issuedSilently(
        await authorize(person.headers, { scope: 'read:feedback', prompt: 'none' })
      )
      expect(silent.scope).toEqual(['read:feedback'])
    })

    it('refuses a silent request for more, and for a default it does not cover', async () => {
      const person = await personWhoGranted(GRANTED)
      for (const scope of ['read:feedback write:feedback', CHALLENGE_SCOPE, null]) {
        const outcome = await authorize(person.headers, { scope, prompt: 'none' })
        expect(outcome, `scope=${scope}`).toEqual({ kind: 'error', error: 'consent_required' })
      }
    })

    it('shows the page for a step-up, able to grant it, prefilled from the request', async () => {
      const person = await personWhoGranted(GRANTED)
      const stepUp = await authorize(person.headers, { scope: 'read:feedback write:feedback' })
      expect(stepUp.kind).toBe('consent')
      if (stepUp.kind !== 'consent') return
      expect(stepUp.query.get('scope')).toBe(FULL)
      expect(stepUp.query.get('qb_requested_scope')).toBe('read:feedback write:feedback')

      const granted = 'openid profile email read:feedback write:feedback read:article'
      const accepted = await accept(person.headers, stepUp, granted)
      expect(accepted.status, accepted.body).toBe(200)
      const issued = await exchange(accepted.code!)
      expect(sorted(issued.scope)).toEqual(['read:article', 'read:feedback', 'write:feedback'])
      expect(issued.refreshToken).toBe(false)

      // The new choice is what later requests are measured against.
      const write = await issuedSilently(
        await authorize(person.headers, { scope: 'write:feedback', prompt: 'none' })
      )
      expect(sorted(write.scope)).toEqual(['read:feedback', 'write:feedback'])
      const dropped = await authorize(person.headers, {
        scope: 'read:feedback offline_access',
        prompt: 'none',
      })
      expect(dropped).toEqual({ kind: 'error', error: 'consent_required' })
    })

    it('shows the page, full access prefilled, when the client asks for everything', async () => {
      const person = await personWhoGranted(GRANTED)
      const outcome = await authorize(person.headers, { scope: CHALLENGE_SCOPE })
      expect(outcome.kind).toBe('consent')
      if (outcome.kind !== 'consent') return
      expect(outcome.query.get('scope')).toBe(FULL)
      expect(outcome.query.get('qb_requested_scope')).toBe(CHALLENGE_SCOPE)
    })
  })

  describe('a person who has not granted the client anything', () => {
    it('shows the page for any request, with the whole catalogue on offer', async () => {
      const person = await signedIn()
      const cases: Array<[string | null, string]> = [
        [CHALLENGE_SCOPE, CHALLENGE_SCOPE],
        [`offline_access ${CHALLENGE_SCOPE}`, `offline_access ${CHALLENGE_SCOPE}`],
        [FULL, FULL],
        [OLD_READS_SCOPE, OLD_READS_SCOPE],
        ['read:feedback', 'read:feedback'],
        ['read:feedback mcp', 'read:feedback'],
        [null, ''],
      ]
      for (const [scope, requested] of cases) {
        const outcome = await authorize(person.headers, { scope })
        expect(outcome.kind, `scope=${scope}`).toBe('consent')
        if (outcome.kind !== 'consent') continue
        expect(outcome.query.get('scope'), `scope=${scope}`).toBe(FULL)
        expect(outcome.query.get('qb_requested_scope'), `scope=${scope}`).toBe(requested)
      }
    })

    it('ignores a qb_requested_scope the client sends', async () => {
      const person = await signedIn()
      const outcome = await authorize(person.headers, {
        scope: 'read:feedback',
        qb_requested_scope: FULL,
      })
      expect(outcome.kind).toBe('consent')
      if (outcome.kind !== 'consent') return
      expect(outcome.query.get('qb_requested_scope')).toBe('read:feedback')
    })

    it('grants what the person picks, more or less than the client asked for', async () => {
      const person = await signedIn()
      const plain = await authorize(person.headers, { scope: CHALLENGE_SCOPE })
      const full = await accept(person.headers, plain, `openid profile email ${CHALLENGE_SCOPE}`)
      expect(full.status, full.body).toBe(200)
      expect(sorted((await exchange(full.code!)).scope)).toEqual(sorted(API_KEY_SCOPES))

      const other = await signedIn()
      const narrow = await authorize(other.headers, { scope: 'read:feedback' })
      const more = await accept(
        other.headers,
        narrow,
        'openid profile email read:feedback write:feedback'
      )
      expect(more.status, more.body).toBe(200)
      expect(sorted((await exchange(more.code!)).scope)).toEqual([
        'read:feedback',
        'write:feedback',
      ])
    })

    it('refuses every silent request', async () => {
      const person = await signedIn()
      for (const scope of [null, 'read:feedback', CHALLENGE_SCOPE]) {
        const outcome = await authorize(person.headers, { scope, prompt: 'none' })
        expect(outcome, `scope=${scope}`).toEqual({ kind: 'error', error: 'consent_required' })
      }
    })

    it('shows the page when the client asks for it, whatever is stored', async () => {
      const person = await personWhoGranted(FULL)
      const outcome = await authorize(person.headers, { scope: 'read:feedback', prompt: 'consent' })
      expect(outcome.kind).toBe('consent')
      if (outcome.kind !== 'consent') return
      expect(outcome.query.get('scope')).toBe(FULL)
      expect(outcome.query.get('qb_requested_scope')).toBe('read:feedback')
    })
  })

  describe('someone who is not signed in', () => {
    const anonymous = new Headers({ origin: ORIGIN })

    it('is sent to sign in, and a silent request is told sign-in is required', async () => {
      // Make the client known first, so the refusal is about the session.
      await personWhoGranted(FULL)
      expect((await authorize(anonymous, { scope: 'read:feedback' })).kind).toBe('login')
      expect(await authorize(anonymous, { scope: null, prompt: 'none' })).toEqual({
        kind: 'error',
        error: 'login_required',
      })
    })
  })
})
