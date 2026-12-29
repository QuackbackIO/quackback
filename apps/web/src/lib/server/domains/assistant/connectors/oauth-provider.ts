/**
 * Interactive OAuth sign-in for a remote MCP connector: start it, and finish it
 * when the browser returns. Using and refreshing the tokens afterwards is in
 * connector-tokens.ts.
 */
import {
  auth,
  discoverOAuthServerInfo,
  extractWWWAuthenticateParams,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
} from '@modelcontextprotocol/sdk/client/auth.js'
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { OAuthClientInformationMixed } from '@modelcontextprotocol/sdk/shared/auth.js'
import { randomBytes } from 'node:crypto'
import type { ConnectorId } from '@quackback/ids'
import type { Initiator } from '../../api-keys/continued-authority'
import type { ConnectorGuard } from './connector-access'
import {
  checkInitiator,
  claimConsent,
  ConnectorSignInRefusedError,
  rememberConsent,
  type SignInRefusal,
} from './connector-grant'
import { signOAuthState, verifyOAuthState } from '@/lib/server/auth/oauth-state'
import { buildCallbackUri } from '@/lib/server/integrations/oauth'
import { getBaseUrl } from '@/lib/server/config'
import { safePinnedFetch } from '@/lib/server/content/ssrf-guard'
import { logger } from '@/lib/server/logger'
import { DomainException, ValidationError } from '@/lib/shared/errors'
import {
  readSecrets,
  storedClient,
  updateOAuthSecrets,
  withTokens,
  type ConnectorOAuthSecrets,
  type PendingSignIn,
} from './connector-secrets'
import { getConnector, type ConnectorRow } from './connectors.service'

const log = logger.child({ component: 'assistant-connectors-oauth' })

export interface ConnectorOAuthProvider extends OAuthClientProvider {
  /** Where to send the browser, once `auth` answers `REDIRECT`. */
  authorizationUrl?: URL
  /** The server was found, but offers no way to get a client for this sign-in. */
  cannotRegister(): boolean
}

export interface ConnectorSignIn {
  /** `start` always asks for a new grant; `finish` redeems the one just given. */
  stage: 'start' | 'finish'
  attempt: string
  initiator: Initiator
}

/**
 * Whether a stored registration can start a sign-in that returns to `callback`.
 * Servers only redirect to addresses they registered, so a workspace that
 * moved to a new address has to register again.
 */
function canSignInWith(client: OAuthClientInformationMixed, callback: string): boolean {
  if (client.client_secret_expires_at && client.client_secret_expires_at * 1000 <= Date.now())
    return false
  return 'redirect_uris' in client && client.redirect_uris.includes(callback)
}

export function createConnectorOAuthProvider(
  row: ConnectorRow,
  request: Request,
  flow: ConnectorSignIn
): ConnectorOAuthProvider {
  const stored = readSecrets(row).oauth
  let signIn: PendingSignIn =
    flow.stage === 'finish' && stored?.signIn?.attempt === flow.attempt
      ? stored.signIn
      : { attempt: flow.attempt }
  /** Save, unless the sign-in being finished has been replaced or used. */
  const save = async (change: (current: ConnectorOAuthSecrets) => ConnectorOAuthSecrets) => {
    await checkInitiator(row, flow.initiator)
    await updateOAuthSecrets(
      row,
      (current) =>
        flow.stage === 'finish' && current.signIn?.attempt !== flow.attempt
          ? undefined
          : change(current),
      { sameAssignments: true }
    )
  }
  const saveSignIn = () => save((current) => ({ ...current, signIn }))
  const callback = buildCallbackUri('connector', request)
  const clientInformation = () => {
    if (signIn.client || flow.stage === 'finish') return signIn.client
    const client = stored && storedClient(stored)
    return client && canSignInWith(client, callback) ? client : undefined
  }

  return {
    authorizationUrl: undefined,
    cannotRegister() {
      const server = signIn.discovery?.authorizationServerMetadata
      return !!server && !server.registration_endpoint && !clientInformation()
    },
    get redirectUrl() {
      return callback
    },
    get clientMetadata() {
      return {
        client_name: 'Quackback',
        redirect_uris: [callback],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }
    },
    state() {
      // An OAuth callback gateway is shared between workspaces, so it reads
      // `returnDomain` to pick the one to hand the callback to. The workspace
      // itself trusts only the signature.
      return signOAuthState({
        connectorId: row.id,
        attempt: flow.attempt,
        createdAt: Date.now(),
        returnDomain: new URL(getBaseUrl()).host,
      })
    },
    clientInformation,
    async saveClientInformation(client) {
      signIn = { ...signIn, client }
      await saveSignIn()
    },
    // The person asked to sign in, so stored tokens never answer for them. They
    // stay in place until the new grant replaces them.
    tokens: () => undefined,
    async saveTokens(tokens) {
      const { client, discovery } = signIn
      await save((current) =>
        withTokens(
          {
            ...current,
            client,
            clientId: undefined,
            clientSecret: undefined,
            discovery,
            signIn: undefined,
          },
          tokens
        )
      )
    },
    redirectToAuthorization(authorizationUrl) {
      this.authorizationUrl = authorizationUrl
    },
    async saveCodeVerifier(codeVerifier) {
      signIn = { ...signIn, client: clientInformation(), codeVerifier }
      await saveSignIn()
    },
    codeVerifier() {
      if (!signIn.codeVerifier) throw new Error('connector sign-in has no code verifier')
      return signIn.codeVerifier
    },
    discoveryState: () => signIn.discovery,
    saveDiscoveryState(discovery) {
      // Saved with the code verifier, before the browser leaves.
      signIn = { ...signIn, discovery }
    },
    async invalidateCredentials(scope) {
      if (scope !== 'client' && scope !== 'all') return
      const refused = signIn.client?.client_id
      signIn = { ...signIn, client: undefined }
      // The next sign-in must not offer it again. Tokens it may still have
      // answer for themselves.
      await save(({ client, clientId, clientSecret, ...current }) => ({
        ...current,
        ...((client?.client_id ?? clientId) === refused ? {} : { client, clientId, clientSecret }),
        signIn,
      }))
    },
  }
}

/**
 * Ask the server for its sign-in challenge. A 401 can name the metadata
 * document and the scopes to request, and both take precedence over what the
 * well-known addresses say.
 */
async function readChallenge(
  serverUrl: string
): Promise<{ resourceMetadataUrl?: URL; scope?: string }> {
  try {
    const response = await safePinnedFetch(serverUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 0,
        method: 'initialize',
        params: {
          protocolVersion: LATEST_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'quackback-connectors', version: '1.0.0' },
        },
      }),
    })
    await response.body?.cancel()
    if (response.status !== 401) return {}
    const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(response)
    return { resourceMetadataUrl, scope }
  } catch {
    // Discovery from the well-known addresses reports what is wrong.
    return {}
  }
}

/**
 * Find the authorization server. A challenge can name a metadata address that
 * only works from inside the server's own network, so the well-known addresses
 * are still tried after it.
 */
async function discoverServer(
  serverUrl: string,
  resourceMetadataUrl?: URL
): Promise<OAuthDiscoveryState> {
  if (resourceMetadataUrl) {
    const named = await discoverOAuthServerInfo(serverUrl, {
      resourceMetadataUrl,
      fetchFn: safePinnedFetch,
    }).catch(() => undefined)
    if (named?.resourceMetadata) return named
  }
  return discoverOAuthServerInfo(serverUrl, { fetchFn: safePinnedFetch })
}

/**
 * A challenge lists what a request needs, which leaves out staying signed in.
 * Ask for that too where it is offered, or the sign-in ends with its first token.
 */
function withOfflineAccess(scope: string | undefined, discovery: OAuthDiscoveryState) {
  const offered = [
    discovery.resourceMetadata?.scopes_supported,
    discovery.authorizationServerMetadata?.scopes_supported,
  ].some((scopes) => scopes?.includes('offline_access'))
  if (!scope || !offered || scope.split(' ').includes('offline_access')) return scope
  return `${scope} offline_access`
}

export async function startConnectorOAuth(
  id: ConnectorId,
  request: Request,
  initiator: Initiator,
  authorize: ConnectorGuard
): Promise<{ authorizationUrl: string }> {
  const row = await getConnector(id)
  if (!row) throw new ValidationError('CONNECTOR_NOT_FOUND', 'Connector not found')
  authorize(row.assignments)
  await checkInitiator(row, initiator)
  const attempt = randomBytes(24).toString('hex')
  const provider = createConnectorOAuthProvider(row, request, {
    stage: 'start',
    attempt,
    initiator,
  })
  try {
    const challenge = await readChallenge(row.url)
    const discovery = await discoverServer(row.url, challenge.resourceMetadataUrl)
    await provider.saveDiscoveryState?.(discovery)
    await auth(provider, {
      serverUrl: row.url,
      fetchFn: safePinnedFetch,
      scope: withOfflineAccess(challenge.scope, discovery),
    })
  } catch (err) {
    if (err instanceof DomainException) throw err
    if (provider.cannotRegister())
      throw new ValidationError(
        'CONNECTOR_REGISTRATION_UNSUPPORTED',
        'This server does not let apps register automatically. If it offers an access token, connect with a bearer token instead.'
      )
    // The message can quote the server's response, so only the kind is logged.
    log.warn({ id: row.id, code: (err as Error).name }, 'connector oauth start failed')
    throw new ValidationError('CONNECTOR_DISCOVER_FAILED', 'Could not connect to that MCP server.')
  }
  const target = provider.authorizationUrl
  if (target?.protocol !== 'https:' || target.username || target.password)
    throw new ValidationError('VALIDATION_ERROR', 'A secure authorization URL is required.')
  await rememberConsent(row, initiator, attempt)
  return { authorizationUrl: target.toString() }
}

type SignInResult =
  | { oauth: 'connected' }
  | {
      oauth: 'error'
      reason: SignInRefusal | 'invalid_state' | 'oauth_denied' | 'exchange_failed'
    }

/**
 * Where the browser goes once the callback is handled. Built from the
 * workspace's configured address: behind a proxy the request's own host can be
 * an internal one that serves no workspace.
 */
function connectorResultRedirect(result: SignInResult, id?: ConnectorId): Response {
  const target = new URL(`/admin/settings/ai/actions${id ? `/${id}` : ''}`, getBaseUrl())
  target.search = new URLSearchParams(result).toString()
  return Response.redirect(target, 302)
}

/** The connector and attempt a callback belongs to, if its state is ours and recent. */
async function readCallbackState(state: string | null) {
  const parsed = state
    ? verifyOAuthState<{ connectorId?: string; attempt?: string; createdAt?: number }>(state)
    : null
  if (
    !parsed?.connectorId ||
    !parsed.attempt ||
    !/^[0-9a-f]{48}$/.test(parsed.attempt) ||
    typeof parsed.createdAt !== 'number' ||
    Date.now() - parsed.createdAt > 600_000
  )
    return null
  const row = await getConnector(parsed.connectorId as ConnectorId)
  return row && { row, attempt: parsed.attempt }
}

export async function finishConnectorOAuth(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams
  const callback = await readCallbackState(params.get('state'))
  if (!callback) return connectorResultRedirect({ oauth: 'error', reason: 'invalid_state' })
  const { row, attempt } = callback
  const code = params.get('code')
  if (!code) {
    const denied = params.get('error') === 'access_denied'
    log.warn({ id: row.id, denied }, 'connector oauth returned without a code')
    return connectorResultRedirect(
      { oauth: 'error', reason: denied ? 'oauth_denied' : 'exchange_failed' },
      row.id
    )
  }
  try {
    const initiator = await claimConsent(row, attempt, request.headers)
    const provider = createConnectorOAuthProvider(row, request, {
      stage: 'finish',
      attempt,
      initiator,
    })
    const transport = new StreamableHTTPClientTransport(new URL(row.url), {
      authProvider: provider,
      fetch: safePinnedFetch,
    })
    await transport.finishAuth(code)
    const { refreshConnector } = await import('./connectors.health')
    await refreshConnector(row.id, await checkInitiator(row, initiator))
    return connectorResultRedirect({ oauth: 'connected' }, row.id)
  } catch (err) {
    const reason = err instanceof ConnectorSignInRefusedError ? err.reason : 'exchange_failed'
    // The message can quote the token response, so only the kind is logged.
    log.warn({ id: row.id, reason, code: (err as Error).name }, 'connector oauth finish failed')
    return connectorResultRedirect({ oauth: 'error', reason }, row.id)
  }
}
