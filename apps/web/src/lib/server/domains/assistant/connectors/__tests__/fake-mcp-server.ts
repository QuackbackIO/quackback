/**
 * An OAuth-protected MCP server and its authorization server, answering the
 * real MCP client in process. Refresh tokens rotate, and presenting a spent one
 * revokes the grant, as RFC 9700 recommends for public clients.
 */
export const SERVER = 'https://mcp.example.test/mcp'
const AUTH = 'https://auth.example.test'

export function createFakeMcpServer() {
  let serial = 0
  const valid = { access: '', refresh: '' }
  const spent = new Set<string>()
  /** The client each refresh token was issued to. */
  let owner: string | null = null
  const registered = new Map<string, string[]>()
  const issue = (client: string | null) => {
    owner = client
    if (valid.refresh) spent.add(valid.refresh)
    serial += 1
    valid.access = `access-${serial}`
    valid.refresh = `refresh-${serial}`
    return Response.json({
      access_token: valid.access,
      token_type: 'Bearer',
      ...(server.issueRefreshTokens ? { refresh_token: valid.refresh } : {}),
      expires_in: server.expiresIn,
    })
  }

  const server = {
    expiresIn: 3600,
    issueRefreshTokens: true,
    /** Where the resource metadata lives. Only the 401 challenge names it. */
    metadataPath: '/.well-known/oauth-protected-resource/mcp',
    /** Scopes the 401 challenge asks for. */
    challengeScope: '',
    /** Scopes the resource metadata lists. */
    scopes: ['everything'],
    /** Set to name a metadata address in the challenge that does not answer. */
    challengeIsUnreachable: false,
    allowRegistration: true,
    /** Set to answer the token endpoint with an outage. */
    tokenOutage: false,
    /** Set to refuse tokens without naming an OAuth error. */
    plainRefusal: false,
    /** Set to refuse tokens with this OAuth error. */
    refusal: '',
    refusalStatus: 400,
    /** Answers in place of the resource metadata. */
    metadataAnswer: undefined as undefined | (() => Response),
    /** Set to fail when asked for the authorization server's metadata. */
    authMetadataOutage: false,
    /** Scopes a request needs beyond the ones already granted. */
    missingScope: '',
    /** Runs while a token request is being answered. */
    duringTokenRequest: undefined as undefined | (() => Promise<unknown>),
    /** Runs once tokens are issued for a refresh, before they arrive. */
    beforeRefreshArrives: undefined as undefined | (() => Promise<unknown>),
    requests: [] as string[],
    tokenRequests: [] as URLSearchParams[],
    registrations: registered,
    /** Expire the access token on the server while the client still trusts it. */
    expireAccess: () => void (valid.access = 'none'),
    revokeGrant: () => {
      valid.access = 'none'
      spent.add(valid.refresh)
      valid.refresh = ''
    },
    async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const request = new Request(input, init)
      const url = new URL(request.url)
      server.requests.push(`${request.method} ${url.pathname}`)
      if (url.href === new URL(server.metadataPath, SERVER).href) {
        if (server.metadataAnswer) return server.metadataAnswer()
        return Response.json({
          resource: SERVER,
          authorization_servers: [AUTH],
          scopes_supported: server.scopes,
        })
      }
      switch (url.origin + url.pathname) {
        case `${AUTH}/.well-known/oauth-authorization-server`:
          if (server.authMetadataOutage) return new Response('unavailable', { status: 502 })
          return Response.json({
            issuer: AUTH,
            authorization_endpoint: `${AUTH}/authorize`,
            token_endpoint: `${AUTH}/token`,
            ...(server.allowRegistration ? { registration_endpoint: `${AUTH}/register` } : {}),
            response_types_supported: ['code'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none'],
          })
        case `${AUTH}/register`: {
          const metadata = (await request.json()) as { redirect_uris: string[] }
          const id = `client-${registered.size + 1}`
          registered.set(id, metadata.redirect_uris)
          return Response.json({ ...metadata, client_id: id }, { status: 201 })
        }
        case `${AUTH}/token`: {
          const body = new URLSearchParams(await request.text())
          server.tokenRequests.push(body)
          // Long enough for a second caller to arrive before this one is done.
          await new Promise((resolve) => setTimeout(resolve, 20))
          const interrupt = server.duringTokenRequest
          server.duringTokenRequest = undefined
          await interrupt?.()
          if (server.refusal)
            return Response.json({ error: server.refusal }, { status: server.refusalStatus })
          if (server.plainRefusal) return new Response('nope', { status: 401 })
          if (server.tokenOutage) return new Response('unavailable', { status: 503 })
          if (body.get('grant_type') === 'authorization_code') return issue(body.get('client_id'))
          const presented = body.get('refresh_token') ?? ''
          if (spent.has(presented)) valid.refresh = ''
          if (!valid.refresh || presented !== valid.refresh || body.get('client_id') !== owner)
            return Response.json({ error: 'invalid_grant' }, { status: 400 })
          const issued = issue(owner)
          const delay = server.beforeRefreshArrives
          server.beforeRefreshArrives = undefined
          await delay?.()
          return issued
        }
        case SERVER: {
          if (request.headers.get('authorization') !== `Bearer ${valid.access}`)
            return new Response(null, {
              status: 401,
              headers: {
                'www-authenticate':
                  `Bearer resource_metadata="${new URL(server.challengeIsUnreachable ? '/internal' : server.metadataPath, SERVER)}"` +
                  (server.challengeScope ? `, scope="${server.challengeScope}"` : ''),
              },
            })
          if (request.method !== 'POST') return new Response(null, { status: 405 })
          if (server.missingScope)
            return new Response(null, {
              status: 403,
              headers: {
                'www-authenticate': `Bearer error="insufficient_scope", scope="${server.missingScope}"`,
              },
            })
          const message = (await request.json()) as {
            id?: number
            method: string
            params?: { protocolVersion?: string }
          }
          if (message.id === undefined) return new Response(null, { status: 202 })
          const result =
            message.method === 'initialize'
              ? {
                  protocolVersion: message.params?.protocolVersion,
                  capabilities: { tools: {} },
                  serverInfo: { name: 'fake', version: '1.0.0' },
                }
              : message.method === 'tools/list'
                ? { tools: [{ name: 'lookup', inputSchema: { type: 'object' } }] }
                : { content: [{ type: 'text', text: 'found' }] }
          return Response.json({ jsonrpc: '2.0', id: message.id, result })
        }
        default:
          return new Response('not found', { status: 404 })
      }
    },
  }
  return server
}
