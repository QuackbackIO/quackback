// Test process preload. Deterministic services at the network boundary.
// Only fixed synthetic domains and exact disposable databases are accepted.
// This never starts a real OAuth flow or connects to a provider.
import { mock } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const fixture = process.env.QB_CLI_SERVICE_FIXTURE
assert.ok(['opdomains', 'opconnectors'].includes(fixture))
assert.match(process.env.BASE_URL, /^http:\/\/127\.0\.0\.1:\d+$/)
const db = new URL(process.env.DATABASE_URL)
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(db.hostname))
assert.match(db.pathname, new RegExp('^/qb_cli_test_[a-f0-9]{12}_' + fixture + '$'))
const dir = join(process.cwd(), '_ssr')
async function transport(name, symbol, mocks) {
  const paths = readdirSync(dir)
    .filter((f) => new RegExp('^' + name + '-[\\w-]+\\.mjs$').test(f))
    .map((f) => join(dir, f))
    .filter((path) => readFileSync(path, 'utf8').includes(symbol))
  assert.equal(paths.length, 1, 'Expected a single network module for ' + name)
  const path = paths[0]
  const exports = { ...(await import(path)) }
  assert.ok(exports[symbol])
  mock.module(path, () => ({ ...exports, ...mocks }))
}

if (fixture === 'opdomains') {
  const host = 'help.preview.example.com'
  const answer = async (domain) => {
    assert.equal(domain, host)
    return ['192.0.2.55']
  }
  const empty = async (domain) => {
    assert.equal(domain, host)
    return []
  }
  await transport('resolver', 'interactiveResolver', {
    interactiveResolver: { resolve4: answer, resolve6: empty },
  })
  const local = globalThis.fetch
  globalThis.fetch = Object.assign(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.href !== 'https://' + host + '/api/health') return local(input, init)
    assert.equal(init?.redirect, 'manual')
    return Response.json({ status: 'ok' })
  }, local)
} else {
  const origin = 'https://manual.example.test'
  const endpoint = origin + '/mcp'
  const checkUrlSafety = async (url) => {
    assert.equal(String(url), endpoint)
    return { safe: true }
  }
  let catalog = 0
  const safePinnedFetch = async (input, init) => {
    const req = new Request(input, init)
    const url = new URL(req.url)
    assert.equal(url.origin, origin)
    if (req.method === 'GET') {
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
        return Response.json({ resource: endpoint, authorization_servers: [origin] })
      }
      if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) {
        return Response.json({
          issuer: origin,
          authorization_endpoint: origin + '/consent',
          token_endpoint: origin + '/token',
          registration_endpoint: origin + '/register',
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code'],
          code_challenge_methods_supported: ['S256'],
        })
      }
      return new Response(null, { status: 404 })
    }
    assert.equal(req.method, 'POST')
    const body = await req.json()
    if (url.pathname === '/register') {
      return Response.json({ ...body, client_id: 'test-app' }, { status: 201 })
    }
    assert.equal(url.href, endpoint)
    const reply = (result) => Response.json({ jsonrpc: '2.0', id: body.id, result })
    switch (body.method) {
      case 'initialize':
        return reply({
          protocolVersion: body.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'Test guide', version: '1.0' },
        })
      case 'notifications/initialized':
        return new Response(null, { status: 202 })
      case 'tools/list': {
        catalog++
        return reply({
          tools: ['lookup', ...(catalog > 1 ? ['topics'] : [])].map((name) => ({
            name,
            description: 'Find help',
            inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
            annotations: { readOnlyHint: true },
          })),
        })
      }
      default:
        throw Error('Unexpected synthetic connector request')
    }
  }
  await transport('ssrf-guard', 'safePinnedFetch', { checkUrlSafety, safePinnedFetch })
}
