/**
 * An OAuth-protected MCP server and its authorization server, answering the
 * real MCP client in process. Refresh tokens rotate, and presenting a spent one
 * revokes the grant, as RFC 9700 recommends for public clients.
 */
export const SERVER = 'https://mcp.example.test/mcp'
export const AUTH = 'https://auth.example.test'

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
    /** Accept a client ID that is the address of a metadata document. */
    acceptsMetadataDocuments: false,
    /** Say that PKCE is checked. */
    advertisesPkce: true,
    /** Answer the protocol of 2026-07-28 as well as the `initialize` handshake. */
    modern: false,
    /** Scopes `tools/call` needs beyond the ones already granted. */
    missingScope: '',
    /** Hand out a session, as servers of the older protocol may. */
    sessionId: '',
    neverEndsSessions: false,
    capabilities: { tools: {} } as object,
    /** Answer a method it does not know with a 500. */
    failsOnUnknownMethods: false,
    /** Accept a method it does not know, and say nothing more. */
    ignoresUnknownMethods: false,
    /** Accept a request for this method, and say nothing more. */
    ignoresMethod: '',
    /** How long to sit on each of the next rejected requests, in milliseconds. */
    slowRejections: [] as number[],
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
    /** Runs while a token request is being answered. */
    duringTokenRequest: undefined as undefined | (() => Promise<unknown>),
    /** Runs once tokens are issued for a refresh, before they arrive. */
    beforeRefreshArrives: undefined as undefined | (() => Promise<unknown>),
    requests: [] as string[],
    /** The MCP methods called, in order. */
    methods: [] as string[],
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
            ...(server.advertisesPkce ? { code_challenge_methods_supported: ['S256'] } : {}),
            authorization_response_iss_parameter_supported: true,
            client_id_metadata_document_supported: server.acceptsMetadataDocuments,
            token_endpoint_auth_methods_supported: ['none'],
          })
        case `${AUTH}/register`: {
          const metadata = (await request.json()) as {
            redirect_uris: string[]
            application_type?: string
          }
          if (metadata.application_type !== 'web')
            return Response.json({ error: 'invalid_client_metadata' }, { status: 400 })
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
          if (request.headers.get('authorization') !== `Bearer ${valid.access}`) {
            await new Promise((resolve) => setTimeout(resolve, server.slowRejections.shift() ?? 0))
            return new Response(null, {
              status: 401,
              headers: {
                'www-authenticate':
                  `Bearer resource_metadata="${new URL(server.challengeIsUnreachable ? '/internal' : server.metadataPath, SERVER)}"` +
                  (server.challengeScope ? `, scope="${server.challengeScope}"` : ''),
              },
            })
          }
          if (request.method === 'DELETE' && server.neverEndsSessions) return new Promise(() => {})
          if (request.method === 'DELETE') return new Response(null, { status: 204 })
          if (request.method !== 'POST') return new Response(null, { status: 405 })
          const message = (await request.json()) as {
            id?: number
            method: string
            params?: { protocolVersion?: string }
          }
          server.methods.push(message.method)
          if (message.id === undefined || message.method === server.ignoresMethod)
            return new Response(null, { status: 202 })
          const reply = (result: object) =>
            Response.json(
              { jsonrpc: '2.0', id: message.id, result },
              { headers: server.sessionId ? { 'mcp-session-id': server.sessionId } : {} }
            )
          if (message.method === 'server/discover' && server.modern)
            return reply({
              resultType: 'complete',
              supportedVersions: ['2026-07-28'],
              capabilities: { tools: {} },
              serverInfo: { name: 'fake', version: '1.0.0' },
              ttlMs: 0,
              cacheScope: 'private',
            })
          const modern = server.modern
            ? { resultType: 'complete', ttlMs: 0, cacheScope: 'private' }
            : {}
          if (message.method === 'tools/call' && server.missingScope)
            return new Response(null, {
              status: 403,
              headers: {
                'www-authenticate': `Bearer error="insufficient_scope", scope="${server.missingScope}"`,
              },
            })
          switch (message.method) {
            case 'initialize':
              return reply({
                protocolVersion: message.params?.protocolVersion,
                capabilities: server.capabilities,
                serverInfo: { name: 'fake', version: '1.0.0' },
              })
            case 'tools/list':
              return reply({
                ...modern,
                tools: [{ name: 'lookup', inputSchema: { type: 'object' } }],
              })
            case 'tools/call':
              return reply({ ...modern, content: [{ type: 'text', text: 'found' }] })
            default:
              if (server.ignoresUnknownMethods) return new Response(null, { status: 202 })
              if (server.failsOnUnknownMethods) return new Response('oops', { status: 500 })
              return Response.json({
                jsonrpc: '2.0',
                id: message.id,
                error: { code: -32601, message: 'Method not found' },
              })
          }
        }
        default:
          return new Response('not found', { status: 404 })
      }
    },
  }
  return server
}
