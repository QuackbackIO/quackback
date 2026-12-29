/**
 * Interactive OAuth sign-in for a remote MCP connector: start it, and finish it
 * when the browser returns. Using and refreshing the tokens afterwards is in
 * connector-tokens.ts.
 */
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { OAuthClientInformationMixed } from '@modelcontextprotocol/sdk/shared/auth.js'
import { randomBytes } from 'node:crypto'
import type { ConnectorId } from '@quackback/ids'
import type { Initiator } from '../../api-keys/continued-authority'
import type { ConnectorGuard } from './connector-access'
import { signOAuthState, verifyOAuthState } from '@/lib/server/auth/oauth-state'
import { buildCallbackUri } from '@/lib/server/integrations/oauth'
import { getBaseUrl } from '@/lib/server/config'
import { safePinnedFetch } from '@/lib/server/content/ssrf-guard'
import { logger } from '@/lib/server/logger'
import { ValidationError } from '@/lib/shared/errors'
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

export class ConnectorOAuthRedirect extends Error {
  constructor(public readonly authorizationUrl: URL) {
    super('connector_oauth_redirect')
    this.name = 'ConnectorOAuthRedirect'
  }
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
): OAuthClientProvider {
  const stored = readSecrets(row).oauth
  let signIn: PendingSignIn =
    flow.stage === 'finish' && stored?.signIn?.attempt === flow.attempt
      ? stored.signIn
      : { attempt: flow.attempt }
  /** Save, unless the sign-in being finished has been replaced or used. */
  const save = async (change: (current: ConnectorOAuthSecrets) => ConnectorOAuthSecrets) => {
    const { checkInitiator } = await import('./connector-grant')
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
    async redirectToAuthorization(authorizationUrl) {
      throw new ConnectorOAuthRedirect(authorizationUrl)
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

export async function startConnectorOAuth(
  id: ConnectorId,
  request: Request,
  initiator: Initiator,
  authorize: ConnectorGuard
): Promise<{ authorizationUrl: string }> {
  const row = await getConnector(id)
  if (!row) throw new ValidationError('CONNECTOR_NOT_FOUND', 'Connector not found')
  authorize(row.assignments)
  const { checkInitiator, rememberConsent } = await import('./connector-grant')
  await checkInitiator(row, initiator)
  const attempt = randomBytes(24).toString('hex')
  const provider = createConnectorOAuthProvider(row, request, {
    stage: 'start',
    attempt,
    initiator,
  })
  try {
    await auth(provider, { serverUrl: row.url, fetchFn: safePinnedFetch })
    throw new Error('connector sign-in did not ask for authorization')
  } catch (err) {
    if (err instanceof ConnectorOAuthRedirect) {
      const target = err.authorizationUrl
      if (target.protocol !== 'https:' || target.username || target.password)
        throw new ValidationError('VALIDATION_ERROR', 'A secure authorization URL is required.')
      await rememberConsent(row, initiator, attempt)
      return { authorizationUrl: target.toString() }
    }
    throw err
  }
}

/**
 * Where the browser goes once the callback is handled. Built from the
 * workspace's configured address: behind a proxy the request's own host can be
 * an internal one that serves no workspace.
 */
function connectorResultRedirect(result: 'connected' | 'error', id?: ConnectorId): Response {
  const target = new URL(`/admin/settings/ai/actions${id ? `/${id}` : ''}`, getBaseUrl())
  target.searchParams.set('oauth', result)
  return Response.redirect(target, 302)
}

export async function finishConnectorOAuth(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const error = url.searchParams.get('error')
  if (error) {
    log.warn({ error }, 'connector oauth callback error')
    return connectorResultRedirect('error')
  }
  const state = url.searchParams.get('state')
  const code = url.searchParams.get('code')
  const parsed = state
    ? verifyOAuthState<{ connectorId?: string; attempt?: string; createdAt?: number }>(state)
    : null
  if (
    !parsed?.connectorId ||
    !parsed.attempt ||
    !/^[0-9a-f]{48}$/.test(parsed.attempt) ||
    typeof parsed.createdAt !== 'number' ||
    Date.now() - parsed.createdAt > 600_000 ||
    !code
  ) {
    return connectorResultRedirect('error')
  }
  const row = await getConnector(parsed.connectorId as ConnectorId)
  if (!row) {
    return connectorResultRedirect('error')
  }
  try {
    const { claimConsent, checkInitiator } = await import('./connector-grant')
    const initiator = await claimConsent(row, parsed.attempt, request.headers)
    const provider = createConnectorOAuthProvider(row, request, {
      stage: 'finish',
      attempt: parsed.attempt,
      initiator,
    })
    const transport = new StreamableHTTPClientTransport(new URL(row.url), {
      authProvider: provider,
      fetch: safePinnedFetch,
    })
    await transport.finishAuth(code)
    const { refreshConnector } = await import('./connectors.health')
    await refreshConnector(row.id, await checkInitiator(row, initiator))
    return connectorResultRedirect('connected', row.id)
  } catch {
    log.warn({ id: row.id }, 'connector oauth finish failed')
    return connectorResultRedirect('error', row.id)
  }
}
