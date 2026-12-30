/**
 * What the fleet serves for each way workspace resolution can fail.
 *
 * Every branch is a refusal. None degrades to a default workspace, and none
 * reaches a database it has not first been told it may reach. The suite asserts
 * the status code AND that the body carries no operator detail — a 503 that
 * leaks "settings.id is 019f… expected 019f…" to an anonymous visitor would be
 * an information leak about another workspace's identifiers.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IDENTITY_FAILURE_CODES, KEY_CUSTODY_FAILURE_CODES } from '../fingerprint'

const acquireScopeForHost = vi.fn()
const noteWorkspaceActivity = vi.fn(() => Promise.resolve())

vi.mock('@/lib/server/workspaces/resolver', () => ({ acquireScopeForHost }))
vi.mock('../activity', async (importOriginal) => ({
  // The real predicate decides which requests count; only the write is mocked.
  isActivitySignal: (await importOriginal<typeof import('../activity')>()).isActivitySignal,
  noteWorkspaceActivity,
}))

const silentLog = { warn: vi.fn(), error: vi.fn(), info: vi.fn() }

async function serve(
  host: string | null,
  options: { url?: string; method?: string; headers?: Record<string, string> } = {}
): Promise<Response | string> {
  const { resolveWorkspaceAndContinue } = await import('../request-scope')
  const request = new Request(options.url ?? 'http://example.com/anything', {
    method: options.method,
    headers: host === null ? {} : { host },
  })
  // happy-dom's `Request` drops forbidden headers (`cookie`), so extra headers
  // are layered over the real ones rather than passed through the constructor.
  const extra = Object.fromEntries(
    Object.entries(options.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])
  )
  const headers = {
    get: (name: string) => extra[name.toLowerCase()] ?? request.headers.get(name),
  }
  return resolveWorkspaceAndContinue({
    request: new Proxy(request, {
      // Receiver must be the real Request: its accessors read internal slots.
      get: (target, prop) => (prop === 'headers' ? headers : Reflect.get(target, prop, target)),
    }),
    next: async () => 'served the workspace',
    log: silentLog as never,
  }) as Promise<Response | string>
}

/** Every response header, names and values, to check what a refusal gives away. */
const headerText = (res: Response) => JSON.stringify([...res.headers])

describe('resolveWorkspaceAndContinue', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    ;(await import('../unknown-host-log')).resetUnknownHostLog()
    delete process.env.QUACKBACK_SAAS_FALLBACK_ORIGIN
    delete process.env.QUACKBACK_SAAS_RAILWAY_ORIGIN
    delete process.env.QUACKBACK_SAAS_EDGE_SECRET
  })

  it('serves the workspace inside the workspace scope when the record is good', async () => {
    const handle = { label: 'workspace-a' }
    const { createWorkspaceScope } = await import('../workspace-context')
    acquireScopeForHost.mockResolvedValue({
      kind: 'ok',
      // Built the way the real resolver builds it. A plain literal satisfies
      // `WorkspaceScope` now that secrets are off the shape, and `runWithWorkspaceScope`
      // refuses it — which is the point, and which a mock returning one would
      // otherwise hide behind a green test.
      scope: createWorkspaceScope({
        workspace: { workspaceKey: 'inst_a' },
        db: handle,
        sql: {},
        origin: 'request',
        secrets: { secretKey: 'd'.repeat(64), storage: null, storageProblem: 'not read here' },
      } as never),
    })

    const { getScopedDatabase } = await import('../workspace-context')
    const { resolveWorkspaceAndContinue } = await import('../request-scope')
    const seen: unknown[] = []
    const result = await resolveWorkspaceAndContinue({
      request: new Request('http://example.com/', {
        method: 'POST',
        headers: { host: 't1.localhost' },
      }),
      next: async () => {
        seen.push(getScopedDatabase())
        return 'served'
      },
      log: silentLog as never,
    })

    expect(result).toBe('served')
    // The scope must be live INSIDE next(), which is the only place it matters.
    expect(seen).toEqual([handle])
    // A served mutation keeps the workspace out of dormancy.
    expect(noteWorkspaceActivity).toHaveBeenCalledWith('inst_a')
  })

  it('does not stamp activity for a refusal or a fleet path', async () => {
    acquireScopeForHost.mockResolvedValue({ kind: 'unknown_host', hostname: 'nope.localhost' })
    await serve('nope.localhost', { method: 'POST' })
    await serve('t1.localhost', { url: 'http://example.com/api/health', method: 'POST' })
    expect(noteWorkspaceActivity).not.toHaveBeenCalled()
  })

  describe('which served requests count as activity', () => {
    const okScope = async () => {
      const { createWorkspaceScope } = await import('../workspace-context')
      acquireScopeForHost.mockResolvedValue({
        kind: 'ok',
        scope: createWorkspaceScope({
          workspace: { workspaceKey: 'inst_a' },
          db: {},
          sql: {},
          origin: 'request',
          secrets: { secretKey: 'd'.repeat(64), storage: null, storageProblem: 'not read here' },
        } as never),
      })
    }

    it('serves an anonymous GET without stamping — crawlers must not wake a workspace', async () => {
      await okScope()
      expect(await serve('t1.localhost', { url: 'http://example.com/.env' })).toBe(
        'served the workspace'
      )
      expect(await serve('t1.localhost', { url: 'http://example.com/', method: 'HEAD' })).toBe(
        'served the workspace'
      )
      expect(noteWorkspaceActivity).not.toHaveBeenCalled()
    })

    it('stamps for a mutation, a session cookie, or a bearer token', async () => {
      await okScope()
      await serve('t1.localhost', { method: 'POST' })
      await serve('t1.localhost', { headers: { cookie: 'a=1; better-auth.session_token=x' } })
      await serve('t1.localhost', { headers: { authorization: 'Bearer qb_widget' } })
      expect(noteWorkspaceActivity).toHaveBeenCalledTimes(3)
    })
  })

  it('resolves a third-party custom host from a signed customer-host header on a trusted origin', async () => {
    process.env.QUACKBACK_SAAS_FALLBACK_ORIGIN = 'origin.saas.example'
    process.env.QUACKBACK_SAAS_EDGE_SECRET = 'test-edge-secret'
    const { signCustomerHost } = await import('../saas-edge-host')
    acquireScopeForHost.mockResolvedValue({
      kind: 'unknown_host',
      hostname: 'shop.customer.test',
    })
    const { resolveWorkspaceAndContinue } = await import('../request-scope')
    await resolveWorkspaceAndContinue({
      request: new Request('http://origin.saas.example/', {
        headers: {
          host: 'origin.saas.example',
          'x-quackback-customer-host': 'shop.customer.test',
          'x-quackback-customer-host-sig': signCustomerHost(
            'test-edge-secret',
            'shop.customer.test'
          ),
        },
      }),
      next: async () => 'served',
      log: silentLog as never,
    })
    expect(acquireScopeForHost).toHaveBeenCalledWith('shop.customer.test', 'request')
  })

  it('ignores a spoofed customer-host header when the request Host is not a trusted origin', async () => {
    process.env.QUACKBACK_SAAS_FALLBACK_ORIGIN = 'origin.saas.example'
    process.env.QUACKBACK_SAAS_EDGE_SECRET = 'test-edge-secret'
    const { signCustomerHost } = await import('../saas-edge-host')
    acquireScopeForHost.mockResolvedValue({ kind: 'unknown_host', hostname: 'south.example.com' })
    const { resolveWorkspaceAndContinue } = await import('../request-scope')
    await resolveWorkspaceAndContinue({
      request: new Request('http://south.example.com/', {
        headers: {
          host: 'south.example.com',
          'x-quackback-customer-host': 'shop.customer.test',
          'x-quackback-customer-host-sig': signCustomerHost(
            'test-edge-secret',
            'shop.customer.test'
          ),
        },
      }),
      next: async () => 'served',
      log: silentLog as never,
    })
    expect(acquireScopeForHost).toHaveBeenCalledWith('south.example.com', 'request')
  })

  it('ignores a customer-host header on the Railway origin when the HMAC is missing or wrong', async () => {
    process.env.QUACKBACK_SAAS_RAILWAY_ORIGIN = 'app.up.example'
    process.env.QUACKBACK_SAAS_EDGE_SECRET = 'test-edge-secret'
    acquireScopeForHost.mockResolvedValue({
      kind: 'unknown_host',
      hostname: 'app.up.example',
    })
    const { resolveWorkspaceAndContinue } = await import('../request-scope')
    await resolveWorkspaceAndContinue({
      request: new Request('http://app.up.example/', {
        headers: {
          host: 'app.up.example',
          'x-quackback-customer-host': 'shop.customer.test',
          'x-quackback-customer-host-sig': '00'.repeat(32),
        },
      }),
      next: async () => 'served',
      log: silentLog as never,
    })
    expect(acquireScopeForHost).toHaveBeenCalledWith('app.up.example', 'request')
  })

  it('404s an unclaimed hostname without touching any database', async () => {
    acquireScopeForHost.mockResolvedValue({ kind: 'unknown_host', hostname: 'nope.example.com' })
    const res = (await serve('nope.example.com')) as Response
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it.each(['GET', 'HEAD'])(
    'redirects obsolete hosts for %s while preserving path and query',
    async (method) => {
      acquireScopeForHost.mockResolvedValue({
        kind: 'redirect',
        workspaceKey: 'inst_a',
        hostname: 'old.quackback.co.uk',
        location: 'https://new.quackback.co.uk',
      })
      const res = (await serve('old.quackback.co.uk', {
        method,
        url: 'http://old.quackback.co.uk/posts/one?sort=new',
      })) as Response
      expect(res.status).toBe(308)
      expect(res.headers.get('location')).toBe('https://new.quackback.co.uk/posts/one?sort=new')
      expect(res.headers.get('cache-control')).toBe('no-store')
    }
  )

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    'refuses unsafe %s on an obsolete host',
    async (method) => {
      acquireScopeForHost.mockResolvedValue({
        kind: 'redirect',
        workspaceKey: 'inst_a',
        hostname: 'old.quackback.co.uk',
        location: 'https://new.quackback.co.uk',
      })
      const res = (await serve('old.quackback.co.uk', { method })) as Response
      expect(res.status).toBe(409)
      expect(res.headers.get('location')).toBeNull()
    }
  )

  describe('an integration webhook on an obsolete host', () => {
    const redirect = {
      kind: 'redirect',
      workspaceKey: 'inst_a',
      hostname: 'old.example.com',
      location: 'https://new.example.com',
    }
    const webhook = {
      method: 'POST',
      url: 'http://old.example.com/api/integrations/github/webhook',
    }

    const handle = { label: 'the destination' }

    async function destinationIs(workspaceKey: string): Promise<void> {
      const { createWorkspaceScope } = await import('../workspace-context')
      const scope = createWorkspaceScope({
        workspace: { workspaceKey },
        db: handle,
        sql: {},
        origin: 'request',
        secrets: { secretKey: 'd'.repeat(64), storage: null, storageProblem: 'not read here' },
      } as never)
      acquireScopeForHost.mockImplementation(async (host: string) =>
        host === 'new.example.com' ? { kind: 'ok', scope } : redirect
      )
    }

    it.each(['', '/'])('is served in the scope the host moved to (path end %j)', async (end) => {
      await destinationIs('inst_a')
      const { getScopedDatabase } = await import('../workspace-context')
      const { resolveWorkspaceAndContinue } = await import('../request-scope')
      const seen: unknown[] = []
      const result = await resolveWorkspaceAndContinue({
        request: new Request(webhook.url + end, {
          method: 'POST',
          headers: { host: 'old.example.com:8443' },
        }),
        next: async () => {
          seen.push(getScopedDatabase())
          return 'served'
        },
        log: silentLog as never,
      })
      expect(result).toBe('served')
      expect(seen).toEqual([handle])
    })

    it('is refused when the destination is another workspace', async () => {
      await destinationIs('inst_b')
      const res = (await serve('old.example.com', webhook)) as Response
      expect(res.status).toBe(409)
      expect(noteWorkspaceActivity).not.toHaveBeenCalled()
    })

    it('is refused when nothing is at the destination', async () => {
      acquireScopeForHost.mockImplementation(async (host: string) =>
        host === 'new.example.com' ? { kind: 'unknown_host', hostname: host } : redirect
      )
      const res = (await serve('old.example.com', webhook)) as Response
      expect(res.status).toBe(409)
    })

    it('is refused when the destination redirects again', async () => {
      acquireScopeForHost.mockImplementation(async () => redirect)
      const res = (await serve('old.example.com', webhook)) as Response
      expect(res.status).toBe(409)
      expect(acquireScopeForHost).toHaveBeenCalledTimes(2)
    })

    // With a fleet id the destination can be a workspace this process does not
    // serve, or one it cannot look up. Without one the resolver gives neither
    // answer, and the cases around this one are all there is.
    it.each([
      ['on another fleet', { kind: 'other_fleet', workspaceKey: 'inst_a' }],
      ['not in the directory while the registry is unreachable', { kind: 'registry_unavailable' }],
      [
        'looked up by id while the registry is unreachable',
        { kind: 'registry_unavailable', workspaceKey: 'inst_a' },
      ],
    ])('keeps the 409 when the destination is %s', async (_label, outcome) => {
      acquireScopeForHost.mockImplementation(async (host: string) =>
        host === 'new.example.com' ? { ...outcome, hostname: host } : redirect
      )
      const res = (await serve('old.example.com', webhook)) as Response
      expect(res.status).toBe(409)
      expect(res.headers.get('retry-after')).toBeNull()
      expect(noteWorkspaceActivity).not.toHaveBeenCalled()
    })

    it('still answers 503 for a webhook sent straight to a host on another fleet', async () => {
      acquireScopeForHost.mockResolvedValue({
        kind: 'other_fleet',
        workspaceKey: 'inst_a',
        hostname: 'new.example.com',
      })
      const res = (await serve('new.example.com', {
        method: 'POST',
        url: 'http://new.example.com/api/integrations/github/webhook',
      })) as Response
      expect(res.status).toBe(503)
      expect(res.headers.get('retry-after')).toBe('60')
    })

    it('is refused as the destination would refuse it', async () => {
      acquireScopeForHost.mockImplementation(async (host: string) =>
        host === 'new.example.com'
          ? {
              kind: 'suspended',
              workspaceKey: 'inst_a',
              hostname: 'new.example.com',
              reason: 'nonpayment',
            }
          : redirect
      )
      const res = (await serve('old.example.com', webhook)) as Response
      expect(res.status).toBe(503)
    })

    it.each([
      '/api/integrations/github/webhook/extra',
      '/api/integrations/webhook',
      '/api/integrations/github/identify',
      '/x/api/integrations/github/webhook',
    ])('does not extend to %s', async (path) => {
      acquireScopeForHost.mockImplementation(async () => redirect)
      const res = (await serve('old.example.com', {
        method: 'POST',
        url: `http://old.example.com${path}`,
      })) as Response
      expect(res.status).toBe(409)
      expect(acquireScopeForHost).toHaveBeenCalledTimes(1)
    })

    it.each(['PUT', 'PATCH', 'DELETE'])('does not extend to %s', async (method) => {
      acquireScopeForHost.mockImplementation(async () => redirect)
      const res = (await serve('old.example.com', { ...webhook, method })) as Response
      expect(res.status).toBe(409)
    })
  })

  it('503s a paused workspace and never names the reason to the visitor', async () => {
    // The visitor is the workspace's customer. A billing or moderation reason
    // is the control plane's business, not theirs to read.
    acquireScopeForHost.mockResolvedValue({
      kind: 'suspended',
      workspaceKey: 'inst_a',
      hostname: 't1.localhost',
      reason: 'nonpayment',
    })
    const res = (await serve('t1.localhost')) as Response
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('3600')
    const body = await res.text()
    expect(body).toBe('This workspace is offline for now')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(body).not.toContain('nonpayment')
  })

  it('404s a workspace that was deleted and is in its restore window', async () => {
    acquireScopeForHost.mockResolvedValue({
      kind: 'suspended',
      workspaceKey: 'inst_a',
      hostname: 't1.localhost',
      reason: 'deleted',
    })
    const res = (await serve('t1.localhost')) as Response
    expect(res.status).toBe(404)
    expect(await res.text()).not.toContain('deleted)')
  })

  it.each(['fraud', 'spam', 'prohibited_content'])(
    'shows the suspended page with a 404, no retry hint and no reason for %s',
    async (reason) => {
      acquireScopeForHost.mockResolvedValue({
        kind: 'suspended',
        workspaceKey: 'inst_a',
        hostname: 't1.localhost',
        reason,
      })
      const res = (await serve('t1.localhost')) as Response
      expect(res.status).toBe(404)
      expect(res.headers.get('retry-after')).toBeNull()
      expect(await res.text()).toBe('This workspace is suspended')
      expect(headerText(res)).not.toContain(reason)
      const page = (await serve('t1.localhost', { headers: { accept: 'text/html' } })) as Response
      const html = await page.text()
      expect(html).toContain(
        'Quackback has suspended t1.localhost for violating its terms of service.'
      )
      expect(html).not.toContain(reason)
      expect(headerText(page)).not.toContain(reason)
      expect(html).not.toMatch(/deleted|restore/i)
    }
  )

  it('serves the very same page for every policy reason', async () => {
    const pages = new Set<string>()
    for (const reason of ['fraud', 'spam', 'prohibited_content']) {
      acquireScopeForHost.mockResolvedValue({
        kind: 'suspended',
        workspaceKey: 'inst_a',
        hostname: 't1.localhost',
        reason,
      })
      const page = (await serve('t1.localhost', { headers: { accept: 'text/html' } })) as Response
      pages.add(await page.text())
    }
    expect(pages.size).toBe(1)
    expect([...pages][0]).toContain('class="warning"')
  })

  it('reads a legal removal as not available, with no reason', async () => {
    acquireScopeForHost.mockResolvedValue({
      kind: 'suspended',
      workspaceKey: 'inst_a',
      hostname: 't1.localhost',
      reason: 'legal',
    })
    const res = (await serve('t1.localhost')) as Response
    expect(res.status).toBe(404)
    expect(res.headers.get('retry-after')).toBeNull()
    const body = await res.text()
    expect(body).toBe("This workspace isn't available")
    expect(body).not.toMatch(/legal|deleted|restore|suspended/i)
    expect(headerText(res)).not.toContain('legal')
    const json = (await serve('t1.localhost', {
      headers: { accept: 'application/json' },
    })) as Response
    expect(json.status).toBe(404)
    expect(await json.json()).toEqual({
      error: { code: 'workspace_unavailable', state: 'unavailable' },
    })
    expect(headerText(json)).not.toContain('legal')
  })

  it.each([
    'security_hold',
    'dispute',
    'owner_request',
    'admin',
    'past_due',
    'a_code_from_the_future',
  ])('still reads a workspace suspended for %s as paused', async (reason) => {
    acquireScopeForHost.mockResolvedValue({
      kind: 'suspended',
      workspaceKey: 'inst_a',
      hostname: 't1.localhost',
      reason,
    })
    const res = (await serve('t1.localhost')) as Response
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('3600')
  })

  it('503s a workspace down for maintenance with a one-minute retry, not as paused', async () => {
    acquireScopeForHost.mockResolvedValue({
      kind: 'suspended',
      workspaceKey: 'inst_a',
      hostname: 't1.localhost',
      reason: 'maintenance',
    })
    const res = (await serve('t1.localhost')) as Response
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('60')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.text()).toBe('This workspace will be back in a few minutes')

    const json = (await serve('t1.localhost', {
      headers: { accept: 'application/json' },
    })) as Response
    expect(json.status).toBe(503)
    expect(await json.json()).toEqual({
      error: { code: 'workspace_unavailable', state: 'maintenance' },
    })
  })

  it('serves a browser the branded page, with the host escaped and no reason', async () => {
    acquireScopeForHost.mockResolvedValue({
      kind: 'suspended',
      workspaceKey: 'inst_a',
      hostname: '<img src=x onerror=alert(1)>.example.com',
      reason: 'deleted',
    })
    const res = (await serve('t1.localhost', {
      headers: { accept: 'text/html,application/xhtml+xml', 'sec-fetch-dest': 'document' },
    })) as Response
    expect(res.status).toBe(404)
    expect(res.headers.get('content-type')).toContain('text/html')
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'")
    const html = await res.text()
    expect(html).toContain('This workspace isn&#39;t available')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('Powered by Quackback')
  })

  it('answers a JSON client with a stable code and no reason', async () => {
    acquireScopeForHost.mockResolvedValue({
      kind: 'suspended',
      workspaceKey: 'inst_a',
      hostname: 't1.localhost',
      reason: 'trial_ended',
    })
    const res = (await serve('t1.localhost', {
      headers: { accept: 'application/json' },
    })) as Response
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: { code: 'workspace_unavailable', state: 'paused' } })
  })

  it('410s a workspace being deleted', async () => {
    acquireScopeForHost.mockResolvedValue({
      kind: 'deleting',
      workspaceKey: 'inst_a',
      hostname: 't1.localhost',
    })
    expect(((await serve('t1.localhost')) as Response).status).toBe(410)
  })

  it('503s an invalid record and never degrades it to a default', async () => {
    acquireScopeForHost.mockResolvedValue({
      kind: 'invalid',
      workspaceKey: 'inst_a',
      hostname: 't1.localhost',
      problems: ['base URL host evil.example.com does not match primary hostname t1.localhost'],
    })
    const res = (await serve('t1.localhost')) as Response
    expect(res.status).toBe(503)
    const body = await res.text()
    expect(body).not.toContain('evil.example.com')
  })

  it('503s a fingerprint refusal without leaking the identifiers to the visitor', async () => {
    acquireScopeForHost.mockResolvedValue({
      kind: 'refused',
      workspaceKey: 'inst_a',
      code: 'self_reported_workspace_id_mismatch',
      detail: 'settings.id is 019fe1d3-b692-7eeb-ab34-9a1d81f5b4f0, expected 019fe1ca-…',
    })
    const res = (await serve('t1.localhost')) as Response
    expect(res.status).toBe(503)
    const body = await res.text()
    expect(body).not.toContain('019fe1d3')
    expect(body).not.toContain('self_reported_workspace_id_mismatch')
    // The operator still gets the whole thing.
    expect(silentLog.error).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'self_reported_workspace_id_mismatch' }),
      expect.any(String)
    )
  })

  it('answers 503 with a Retry-After when the registry cannot be asked, never 404', async () => {
    acquireScopeForHost.mockResolvedValue({
      kind: 'registry_unavailable',
      hostname: 'n.example.com',
    })
    const res = (await serve('n.example.com')) as Response
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('60')
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('answers 503 with a short Retry-After for a host another fleet serves, never 404', async () => {
    // The record exists; this fleet is just not the one that serves it, and a
    // routing layer that sent the request here will catch up. 404 would tell the
    // visitor the workspace is gone.
    acquireScopeForHost.mockResolvedValue({
      kind: 'other_fleet',
      workspaceKey: 'inst_b',
      hostname: 'b.example.com',
    })
    const res = (await serve('b.example.com')) as Response
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('60')
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await res.text()
    expect(body).not.toContain('inst_b')
    expect(silentLog.warn).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceKey: 'inst_b' }),
      expect.stringContaining('another fleet')
    )
  })

  it('names a schema-floor refusal distinguishably from a fingerprint refusal', async () => {
    // Two refusals share the `refused` branch and mean opposite things. A
    // fingerprint refusal is "this is the wrong database" — a security event. A
    // schema-floor refusal is "this is the right database, mid-rollout" — routine
    // and this workspace's alone. Collapsing them would put every rollout in the
    // same alert stream as a cross-workspace near-miss.
    acquireScopeForHost.mockResolvedValue({
      kind: 'refused',
      workspaceKey: 'inst_a',
      code: 'schema_below_floor',
      detail: 'missing 1 migration(s): 0251_settings_cloud_tenant_id',
    })
    const res = (await serve('t1.localhost')) as Response
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('30')
    const body = await res.text()
    expect(body).toContain('being updated')
    // Still no operator detail to the visitor.
    expect(body).not.toContain('0251_settings_cloud_tenant_id')
    // Warn, not error: this is expected during a rollout.
    expect(silentLog.warn).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'schema_below_floor' }),
      expect.stringContaining('MIN_SCHEMA_VERSION')
    )
    expect(silentLog.error).not.toHaveBeenCalled()
  })

  it('an app-floor refusal says this build is too old, not that the database is wrong', async () => {
    // The database is the right one and it is healthy. A newer build has
    // removed something this one reads, so this replica must be rolled forward:
    // loud, because it should not happen once old replicas are gone, and never
    // the fingerprint alarm.
    acquireScopeForHost.mockResolvedValue({
      kind: 'refused',
      workspaceKey: 'inst_a',
      code: 'app_below_floor',
      detail: 'this database needs Quackback 0.18.0 or newer, and this build is 0.17.0',
    })
    const res = (await serve('t1.localhost')) as Response
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('30')
    const body = await res.text()
    expect(body).toContain('being updated')
    expect(body).not.toContain('0.18.0')
    expect(silentLog.error).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'app_below_floor' }),
      expect.stringContaining('older than this workspace database allows')
    )
    expect(silentLog.error).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('fingerprint')
    )
  })

  it('a fingerprint refusal carries no Retry-After and is logged at error', async () => {
    // The control for the case above: if both produced the same response, the
    // assertion that they differ would be satisfied by neither being right.
    acquireScopeForHost.mockResolvedValue({
      kind: 'refused',
      workspaceKey: 'inst_a',
      code: 'catalog_oid_mismatch',
      detail: 'pg_database.oid is 9999, expected 4242',
    })
    const res = (await serve('t1.localhost')) as Response
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBeNull()
    expect(await res.text()).toContain('temporarily unavailable')
    expect(silentLog.error).toHaveBeenCalled()
  })

  it('a misconfigured MIN_SCHEMA_VERSION does not pull the cross-workspace alarm', async () => {
    // The measured failure this replaces: `MIN_SCHEMA_VERSION=9999` threw
    // UnknownSchemaVersion at pool checkout, which carried no `code`, so the
    // resolver labelled it `pool_unavailable` and it fell through this branch's
    // default into the fingerprint message — 503ing EVERY workspace, healthy ones
    // included, under the alarm reserved for a wrong-database near-miss.
    acquireScopeForHost.mockResolvedValue({
      kind: 'refused',
      workspaceKey: 'inst_a',
      code: 'schema_floor_misconfigured',
      detail: 'MIN_SCHEMA_VERSION=9999 names no bundled migration',
    })
    const res = (await serve('t1.localhost')) as Response
    expect(res.status).toBe(503)
    const [, message] = silentLog.error.mock.calls.at(-1)!
    expect(message).toContain('misconfigured')
    expect(message).not.toContain('fingerprint')
  })

  it('a non-identity refusal is loud but is NOT reported as a fingerprint failure', async () => {
    // Every exception from pool checkout arrives in this branch. A missing
    // credential or an unreachable compute says nothing about WHICH database
    // was reached, so it must not be logged as though it did.
    for (const code of ['pool_unavailable', 'CONNECT_TIMEOUT', '28P01']) {
      silentLog.error.mockClear()
      acquireScopeForHost.mockResolvedValue({
        kind: 'refused',
        workspaceKey: 'inst_a',
        code,
        detail: 'connection refused',
      })
      const res = (await serve('t1.localhost')) as Response
      expect(res.status).toBe(503)
      const [, message] = silentLog.error.mock.calls.at(-1)!
      expect(message, `code ${code}`).not.toContain('fingerprint')
      expect(message).toContain('could not open a verified connection')
    }
  })

  it('says when to come back when the workspace database is restarting', async () => {
    for (const code of ['database_unavailable', '57P03', '57P01', 'ECONNREFUSED']) {
      acquireScopeForHost.mockResolvedValue({
        kind: 'refused',
        workspaceKey: 'inst_a',
        code,
        detail: 'the database system is starting up',
      })
      const res = (await serve('t1.localhost')) as Response
      expect(res.status, code).toBe(503)
      expect(res.headers.get('retry-after'), code).toBe('5')
      expect(await res.text()).toBe('This workspace is temporarily unavailable.')
    }
  })

  it('gives no Retry-After for a refusal that waiting does not fix', async () => {
    for (const code of ['pool_unavailable', '28P01']) {
      acquireScopeForHost.mockResolvedValue({
        kind: 'refused',
        workspaceKey: 'inst_a',
        code,
        detail: 'password authentication failed',
      })
      const res = (await serve('t1.localhost')) as Response
      expect(res.status).toBe(503)
      expect(res.headers.get('retry-after'), code).toBeNull()
    }
  })

  it('every genuine identity failure DOES get the fingerprint message', async () => {
    // The other half, so the test above cannot pass by the message never being
    // emitted at all.
    for (const code of IDENTITY_FAILURE_CODES) {
      silentLog.error.mockClear()
      acquireScopeForHost.mockResolvedValue({
        kind: 'refused',
        workspaceKey: 'inst_a',
        code,
        detail: 'mismatch',
      })
      await serve('t1.localhost')
      const [, message] = silentLog.error.mock.calls.at(-1)!
      expect(message, `code ${code}`).toContain('fingerprint')
    }
  })

  it('a key-custody failure names the key, and does NOT pull the fingerprint alarm', async () => {
    // The database can be exactly the right one while the key is wrong, and the
    // repair for the two is nothing alike: a registry correction versus a
    // custody script. An operator reading a workspaces-breach alarm goes looking at
    // the registry, so routing a canary failure there sends them to the wrong
    // place with the right urgency.
    expect(KEY_CUSTODY_FAILURE_CODES.length).toBeGreaterThan(0)
    for (const code of KEY_CUSTODY_FAILURE_CODES) {
      silentLog.error.mockClear()
      acquireScopeForHost.mockResolvedValue({
        kind: 'refused',
        workspaceKey: 'inst_a',
        code,
        detail: 'canary could not be opened',
      })
      const res = (await serve('t1.localhost')) as Response
      expect(res.status).toBe(503)
      const [, message] = silentLog.error.mock.calls.at(-1)!
      expect(message, `code ${code}`).toContain('do not belong to each other')
      // Both poles. Without these it would pass while falling through to either
      // neighbouring branch, which is exactly the bug.
      expect(message, `code ${code}`).not.toContain('fingerprint')
      expect(message, `code ${code}`).not.toContain('could not open a verified connection')
    }
  })

  it('a stale-ciphertext refusal names the key, by that code and not by a list', async () => {
    // The loop above iterates a derived list, so it would keep passing if the
    // new code were never added to it. This names the code the stored-ciphertext
    // check produces, so the routing is asserted for that code specifically
    // rather than for whatever the list happens to hold.
    acquireScopeForHost.mockResolvedValue({
      kind: 'refused',
      workspaceKey: 'inst_a',
      code: 'secret_key_stored_ciphertext_mismatch',
      detail: 'the canary opens but jwks.private_key does not',
    })
    const res = (await serve('t1.localhost')) as Response
    expect(res.status).toBe(503)
    const [, message] = silentLog.error.mock.calls.at(-1)!
    expect(message).toContain('do not belong to each other')
    expect(message).not.toContain('fingerprint')
    expect(message).not.toContain('could not open a verified connection')
    // And nothing operator-facing reaches the visitor.
    expect(await res.text()).not.toContain('jwks')
  })

  it('every failure code is classified as exactly one of the two subjects', async () => {
    // The compile-time map already forces a new code to be classified. This is
    // the runtime half: that the two derived lists partition it rather than
    // overlapping or leaving a gap, which is what would let a code reach the
    // catch-all branch while still being an identity failure.
    const both = IDENTITY_FAILURE_CODES.filter((c) => KEY_CUSTODY_FAILURE_CODES.includes(c))
    expect(both).toEqual([])
    expect(IDENTITY_FAILURE_CODES.length + KEY_CUSTODY_FAILURE_CODES.length).toBe(
      new Set([...IDENTITY_FAILURE_CODES, ...KEY_CUSTODY_FAILURE_CODES]).size
    )
  })

  it('never marks a refusal cacheable', async () => {
    // A cached 404 or 503 on a shared edge would pin a workspace into an outage
    // long after the record was fixed.
    for (const lookup of [
      { kind: 'unknown_host', hostname: 'x.example.com' },
      { kind: 'redirect', workspaceKey: 'a', hostname: 'x', location: 'https://y.example.com' },
      { kind: 'deleting', workspaceKey: 'a', hostname: 'x' },
      { kind: 'suspended', workspaceKey: 'a', hostname: 'x', reason: 'deleted' },
      { kind: 'suspended', workspaceKey: 'a', hostname: 'x', reason: 'admin' },
      { kind: 'invalid', workspaceKey: 'a', hostname: 'x', problems: [] },
      { kind: 'refused', workspaceKey: 'a', code: 'c', detail: 'd' },
    ]) {
      acquireScopeForHost.mockResolvedValue(lookup)
      const res = (await serve('x.example.com')) as Response
      expect(res.headers.get('cache-control')).toBe('no-store')
    }
  })

  it.each([
    '/api/health',
    '/api/health/live',
    '/api/health/ready',
    '/api/internal/job-wake',
    '/api/internal/job-wake/',
    '/api/internal/prober/lease',
    '/api/internal/prober/verdict',
  ])('serves %s without resolving a workspace at all', async (path) => {
    // The platform hits these every couple of seconds, and on a wildcard
    // domain they arrive on a workspace hostname like everything else. Resolving
    // a workspace would open a pool and therefore WAKE A SUSPENDED COMPUTE, once
    // per probe, forever — silently destroying the idle-cost model that pool
    // eviction exists to protect. There is no functional symptom, which is
    // why it needs a test rather than an observation.
    acquireScopeForHost.mockResolvedValue({ kind: 'unknown_host', hostname: 'x' })
    const { resolveWorkspaceAndContinue } = await import('../request-scope')
    const result = await resolveWorkspaceAndContinue({
      request: new Request(`http://example.com${path}`, {
        headers: { host: 't1.localhost' },
      }),
      next: async () => 'probed',
      log: silentLog as never,
    })
    expect(result).toBe('probed')
    expect(acquireScopeForHost).not.toHaveBeenCalled()
  })

  it('does NOT skip a path that merely starts like a health path', async () => {
    // A prefix match here would exempt `/api/healthcheck-for-workspace` — and an
    // exemption is a request served with no workspace, which under pooled workspaces
    // means `db` throws rather than serving the wrong thing, but is still a
    // route silently taken out of the workspace boundary.
    acquireScopeForHost.mockResolvedValue({ kind: 'unknown_host', hostname: 'x' })
    const { resolveWorkspaceAndContinue } = await import('../request-scope')
    const result = (await resolveWorkspaceAndContinue({
      request: new Request('http://example.com/api/health-report', {
        headers: { host: 't1.localhost' },
      }),
      next: async () => 'served',
      log: silentLog as never,
    })) as Response
    expect(acquireScopeForHost).toHaveBeenCalled()
    expect(result.status).toBe(404)
  })

  it('passes a missing Host header through the same refusal path', async () => {
    acquireScopeForHost.mockResolvedValue({ kind: 'unknown_host', hostname: '' })
    expect(((await serve(null)) as Response).status).toBe(404)
    // A null Host must still reach the resolver rather than short-circuit into
    // a default: the resolver is the only place the normalisation rules live.
    expect(acquireScopeForHost).toHaveBeenCalled()
  })
})
