/** The sign-in side of an OAuth-protected MCP server. One server per test. */
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { promisify } from 'node:util'
import { OIDC_FAKE_HOSTNAME, supportEnv } from '../env'

export async function startMcpServer() {
  const env = supportEnv()
  const callback = `${env.baseUrl}/oauth/connector/callback`
  const server = createServer(
    { key: readFileSync(env.sinkKeyPath), cert: readFileSync(env.sinkCertPath) },
    (req, res) => {
      const { pathname, searchParams } = new URL(req.url ?? '/', origin)
      const json = (value: unknown, status = 200) =>
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
      switch (pathname) {
        case '/.well-known/oauth-protected-resource/mcp':
          return json({ resource: url, authorization_servers: [origin] })
        case '/.well-known/oauth-authorization-server':
          return json({
            issuer: origin,
            authorization_endpoint: `${origin}/authorize`,
            registration_endpoint: `${origin}/register`,
            token_endpoint: `${origin}/token`,
            response_types_supported: ['code'],
            token_endpoint_auth_methods_supported: ['none'],
            code_challenge_methods_supported: ['S256'],
            authorization_response_iss_parameter_supported: true,
          })
        case '/register':
          return json(
            { client_id: 'parcel', redirect_uris: [callback], token_endpoint_auth_method: 'none' },
            201
          )
        case '/authorize': {
          const state = searchParams.get('state')
          if (
            !state ||
            searchParams.get('redirect_uri') !== callback ||
            searchParams.get('client_id') !== 'parcel' ||
            searchParams.get('code_challenge_method') !== 'S256' ||
            !searchParams.get('code_challenge')
          ) {
            return json({ error: 'invalid_request' }, 400)
          }
          if (req.method === 'GET') {
            return res
              .writeHead(200, { 'content-type': 'text/html' })
              .end(
                '<form method="post"><p>Allow access to parcel tracking?</p><button>Decline</button></form>'
              )
          }
          const back = new URL(callback)
          back.search = new URLSearchParams({
            state,
            iss: origin,
            error: 'access_denied',
          }).toString()
          return res.writeHead(303, { location: back.href }).end()
        }
        default:
          return json({ error: 'unknown endpoint' }, 404)
      }
    }
  )
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing MCP port')
  const origin = `https://${OIDC_FAKE_HOSTNAME}:${address.port}`
  const url = `${origin}/mcp`
  return {
    url,
    async signIn(id: string, principal: string, attempt: string) {
      const { stdout } = await promisify(execFile)(
        'bun',
        ['--no-env-file', 'e2e/scripts/prepare-mcp-sign-in.ts', id, principal, attempt],
        {
          env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env.app, LOG_LEVEL: 'error' },
          timeout: 20_000,
        }
      )
      return stdout.trim()
    },
    async close() {
      server.closeAllConnections()
      await new Promise<void>((done) => server.close(() => done()))
    },
  }
}
