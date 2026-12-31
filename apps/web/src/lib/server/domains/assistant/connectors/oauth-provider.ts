/**
 * Interactive OAuth sign-in for a remote MCP connector: start it, and finish it
 * when the browser returns. Using and refreshing the tokens afterwards is in
 * connector-tokens.ts.
 */
import {
  auth,
  computeScopeUnion,
  discoverOAuthServerInfo,
  extractWWWAuthenticateParams,
  LATEST_PROTOCOL_VERSION,
  OAuthError,
  OAuthErrorCode,
  RegistrationRejectedError,
  StreamableHTTPClientTransport,
  type OAuthClientMetadata,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthClientInformation,
} from '@modelcontextprotocol/client'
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
import { oauthGatewayOrigin } from '@/lib/server/integrations/oauth'
import { getBaseUrl } from '@/lib/server/config'
import { checkUrlSafety, safePinnedFetch } from '@/lib/server/content/ssrf-guard'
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
  /** The server says it checks PKCE, which is what protects the code on its way back. */
  supportsPkce(): boolean
}

export interface ConnectorSignIn {
  /** `start` always asks for a new grant; `finish` redeems the one just given. */
  stage: 'start' | 'finish'
  attempt: string
  initiator: Initiator
  /** Use the metadata document with a server that accepts it, instead of registering. */
  preferDocument?: boolean
}

/**
 * Where servers send the browser back. Built from configuration, never from a
 * request: the metadata document repeats it, and must not say what a caller
 * makes it say.
 */
const callbackUrl = () =>
  new URL('/oauth/connector/callback', oauthGatewayOrigin() ?? getBaseUrl()).toString()

const clientMetadataUrl = () =>
  new URL('/oauth/connector/client-metadata.json', getBaseUrl()).toString()

function clientMetadata(): OAuthClientMetadata {
  return {
    client_name: 'Quackback',
    redirect_uris: [callbackUrl()],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  }
}

/**
 * This workspace's Client ID Metadata Document. An authorization server that
 * accepts these uses the document's address as the client ID and reads the
 * rest from it, so no registration is needed.
 */
export function connectorClientMetadataDocument() {
  return { client_id: clientMetadataUrl(), application_type: 'web', ...clientMetadata() }
}

/**
 * Whether an authorization server can use the document. It has to be able to
 * fetch it, and may refuse a callback on another origin than the document's.
 */
async function documentIsUsable(): Promise<boolean> {
  const url = clientMetadataUrl()
  return (
    new URL(url).protocol === 'https:' &&
    new URL(callbackUrl()).origin === new URL(url).origin &&
    (await checkUrlSafety(url)).safe
  )
}

/**
 * Whether the last sign-in used the document and never came back, with nothing
 * to show the document works here. The server may be unable to reach it, which
 * only the person signing in gets to see, so the next try registers instead.
 */
const documentLedNowhere = (oauth: ConnectorOAuthSecrets | undefined) =>
  oauth?.signIn?.client?.client_id === clientMetadataUrl() &&
  oauth.client?.client_id !== clientMetadataUrl()

/**
 * Whether a stored registration can start a sign-in that returns to `callback`.
 * Servers only redirect to addresses they registered, so a workspace that
 * moved to a new address has to register again.
 */
function canSignInWith(client: StoredOAuthClientInformation, callback: string): boolean {
  if (client.client_secret_expires_at && client.client_secret_expires_at * 1000 <= Date.now())
    return false
  return 'redirect_uris' in client && client.redirect_uris.includes(callback)
}

export function createConnectorOAuthProvider(
  row: ConnectorRow,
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
  const callback = callbackUrl()
  const server = () => signIn.discovery?.authorizationServerMetadata
  /**
   * The document comes first where it can work. A server that takes no
   * registrations is offered it regardless, as the only way in.
   */
  const documentUrl = () => {
    const url = clientMetadataUrl()
    if (!url.startsWith('https:')) return undefined
    return flow.preferDocument || (server() && !server()?.registration_endpoint) ? url : undefined
  }
  const clientInformation = () => {
    if (signIn.client || flow.stage === 'finish') return signIn.client
    const client = stored && storedClient(stored)
    if (!client) return undefined
    // The document always lists the current callback.
    const usable =
      client.client_id === clientMetadataUrl()
        ? documentUrl() !== undefined && server()?.client_id_metadata_document_supported === true
        : canSignInWith(client, callback)
    return usable ? client : undefined
  }

  return {
    // The SDK's warnings can quote a server's response. Failures are logged here.
    sdkLogger: {},
    authorizationUrl: undefined,
    cannotRegister() {
      return !!server() && !server()?.registration_endpoint && !clientInformation()
    },
    supportsPkce() {
      return !!server()?.code_challenge_methods_supported?.includes('S256')
    },
    get clientMetadataUrl() {
      return documentUrl()
    },
    get redirectUrl() {
      return callback
    },
    get clientMetadata() {
      return clientMetadata()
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
      const { client, discovery, scope } = signIn
      await save((current) =>
        withTokens(
          {
            ...current,
            client,
            clientId: undefined,
            clientSecret: undefined,
            discovery,
            scope,
            signIn: undefined,
          },
          tokens
        )
      )
    },
    async redirectToAuthorization(authorizationUrl) {
      this.authorizationUrl = authorizationUrl
      signIn = { ...signIn, scope: authorizationUrl.searchParams.get('scope') ?? undefined }
      await saveSignIn()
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
 * The scopes to ask for, or nothing to leave it to the server's metadata.
 *
 * A challenge lists what one request needs. That leaves out staying signed in,
 * without which the sign-in ends with its first token. When a call was refused
 * for want of a scope, that one is added to the ones held, or to all the server
 * lists if it never said what it granted.
 */
function scopeToAskFor(
  challenged: string | undefined,
  oauth: ConnectorOAuthSecrets | undefined,
  { resourceMetadata, authorizationServerMetadata }: OAuthDiscoveryState
): string | undefined {
  const listed = resourceMetadata?.scopes_supported
  const scope = oauth?.stepUpScope
    ? computeScopeUnion(oauth.scope || listed?.join(' '), challenged, oauth.stepUpScope)
    : challenged
  const offline = [listed, authorizationServerMetadata?.scopes_supported].some((scopes) =>
    scopes?.includes('offline_access')
  )
  return scope && offline ? computeScopeUnion(scope, 'offline_access') : scope
}

export async function startConnectorOAuth(
  id: ConnectorId,
  initiator: Initiator,
  authorize: ConnectorGuard
): Promise<{ authorizationUrl: string }> {
  const row = await getConnector(id)
  if (!row) throw new ValidationError('CONNECTOR_NOT_FOUND', 'Connector not found')
  authorize(row.assignments)
  await checkInitiator(row, initiator)
  const attempt = randomBytes(24).toString('hex')
  const provider = createConnectorOAuthProvider(row, {
    stage: 'start',
    attempt,
    initiator,
    preferDocument: !documentLedNowhere(readSecrets(row).oauth) && (await documentIsUsable()),
  })
  try {
    const challenge = await readChallenge(row.url)
    const discovery = await discoverServer(row.url, challenge.resourceMetadataUrl)
    await provider.saveDiscoveryState?.(discovery)
    await auth(provider, {
      serverUrl: row.url,
      fetchFn: safePinnedFetch,
      scope: scopeToAskFor(challenge.scope, readSecrets(row).oauth, discovery),
    })
  } catch (err) {
    if (err instanceof DomainException) throw err
    if (
      provider.cannotRegister() ||
      (err instanceof RegistrationRejectedError && [401, 403, 404, 405].includes(err.status))
    )
      throw new ValidationError(
        'CONNECTOR_REGISTRATION_UNSUPPORTED',
        'This server does not let apps register automatically. If it offers an access token, connect with a bearer token instead.'
      )
    // The message can quote the server's response, so only the kind is logged.
    log.warn({ id: row.id, code: (err as Error).name }, 'connector oauth start failed')
    throw new ValidationError('CONNECTOR_DISCOVER_FAILED', 'Could not connect to that MCP server.')
  }
  if (!provider.supportsPkce()) {
    log.warn({ id: row.id }, 'connector oauth start refused, server does not advertise PKCE')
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
  try {
    const initiator = await claimConsent(row, attempt, request.headers)
    const provider = createConnectorOAuthProvider(row, {
      stage: 'finish',
      attempt,
      initiator,
    })
    const transport = new StreamableHTTPClientTransport(new URL(row.url), {
      authProvider: provider,
      fetch: safePinnedFetch,
    })
    // Checks which server answered (`iss`) before using its code or its error.
    await transport.finishAuth(params)
    const { refreshConnector } = await import('./connectors.health')
    await refreshConnector(row.id, await checkInitiator(row, initiator))
    return connectorResultRedirect({ oauth: 'connected' }, row.id)
  } catch (err) {
    const answer = err instanceof OAuthError ? err.code : undefined
    const denied = answer === OAuthErrorCode.AccessDenied
    // The server may have dropped a scope it once wanted. Without this, every
    // later sign-in would ask for it and be refused.
    if (answer === OAuthErrorCode.InvalidScope)
      await updateOAuthSecrets(row, (current) => ({ ...current, stepUpScope: undefined }))
    const reason =
      err instanceof ConnectorSignInRefusedError
        ? err.reason
        : denied
          ? 'oauth_denied'
          : 'exchange_failed'
    // The message can quote the token response, so only the kind is logged.
    log.warn({ id: row.id, reason, code: (err as Error).name }, 'connector oauth finish failed')
    return connectorResultRedirect({ oauth: 'error', reason }, row.id)
  }
}
