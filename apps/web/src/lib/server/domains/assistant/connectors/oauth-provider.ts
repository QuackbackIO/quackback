/**
 * OAuth client for a remote MCP connector. Tokens live on the connector row
 * (encrypted, purpose connector-secrets). Refresh uses a 5-minute buffer and
 * flips the row to "needs attention" when it fails.
 */
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js'
import type { ConnectorId } from '@quackback/ids'
import { eq, and, isNull } from 'drizzle-orm'
import type { Initiator } from '../../api-keys/continued-authority'
import type { ConnectorGuard } from './connector-access'
import { db as defaultDb, connectors } from '@/lib/server/db'
import { encrypt, decrypt } from '@/lib/server/encryption'
import { signOAuthState, verifyOAuthState } from '@/lib/server/auth/oauth-state'
import { createHash, randomBytes } from 'node:crypto'
import { buildCallbackUri } from '@/lib/server/integrations/oauth'
import { getBaseUrl } from '@/lib/server/config'
import { safePinnedFetch } from '@/lib/server/content/ssrf-guard'
import { logger } from '@/lib/server/logger'
import { ConflictError, ValidationError } from '@/lib/shared/errors'
import { CONNECTOR_SECRETS_PURPOSE, getConnector, type ConnectorRow } from './connectors.service'

const log = logger.child({ component: 'assistant-connectors-oauth' })
const REFRESH_BUFFER_MS = 5 * 60 * 1000

function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

export interface ConnectorOAuthSecrets {
  accessToken?: string
  refreshToken?: string
  expiresAt?: string
  clientId?: string
  clientSecret?: string
  tokenEndpoint?: string
  codeVerifier?: string
}

export class ConnectorOAuthRedirect extends Error {
  constructor(public readonly authorizationUrl: URL) {
    super('connector_oauth_redirect')
    this.name = 'ConnectorOAuthRedirect'
  }
}

function readSecrets(row: ConnectorRow): {
  bearerToken?: string
  oauth?: ConnectorOAuthSecrets
} {
  if (!row.secrets) return {}
  try {
    return JSON.parse(decrypt(row.secrets, CONNECTOR_SECRETS_PURPOSE)) as {
      bearerToken?: string
      oauth?: ConnectorOAuthSecrets
    }
  } catch (err) {
    log.error({ err }, 'connector secrets decryption failed')
    return {}
  }
}

async function writeSecrets(
  row: ConnectorRow,
  next: { bearerToken?: string; oauth?: ConnectorOAuthSecrets },
  execDb = defaultDb
): Promise<void> {
  const ciphertext = encrypt(JSON.stringify(next), CONNECTOR_SECRETS_PURPOSE)
  // Neither an old callback nor a background refresh can restore a retired
  // token or overwrite a newer authorization attempt.
  const [saved] = await execDb
    .update(connectors)
    .set({ secrets: ciphertext, updatedAt: new Date() })
    .where(
      and(
        eq(connectors.id, row.id),
        eq(connectors.url, row.url),
        eq(connectors.authMode, 'oauth'),
        eq(connectors.assignments, row.assignments),
        row.secrets === null ? isNull(connectors.secrets) : eq(connectors.secrets, row.secrets)
      )
    )
    .returning({ id: connectors.id })
  if (!saved)
    throw new ConflictError('CONFLICT', 'Connector changed during authorization. Start again.')
  row.secrets = ciphertext
}

export function createConnectorOAuthProvider(
  row: ConnectorRow,
  request?: Request,
  flow?: { attempt: string; initiator: Initiator }
): OAuthClientProvider {
  const stored = readSecrets(row)
  const oauth: ConnectorOAuthSecrets = { ...(stored.oauth ?? {}) }
  const persist = async () => {
    if (flow) {
      const { checkInitiator } = await import('./connector-grant')
      await checkInitiator(row, flow.initiator)
    }
    await writeSecrets(row, { ...stored, oauth })
  }
  const callback = request ? buildCallbackUri('connector', request) : '/oauth/connector/callback'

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
      if (!flow)
        throw new ValidationError(
          'CONNECTOR_OAUTH_REQUIRED',
          'Reconnect this server to authorize it.'
        )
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
    clientInformation(): OAuthClientInformationMixed | undefined {
      if (!oauth.clientId) return undefined
      return { client_id: oauth.clientId, client_secret: oauth.clientSecret }
    },
    async saveClientInformation(info) {
      oauth.clientId = info.client_id
      oauth.clientSecret = 'client_secret' in info ? info.client_secret : oauth.clientSecret
      await persist()
    },
    tokens(): OAuthTokens | undefined {
      if (!oauth.accessToken) return undefined
      const expiresIn = oauth.expiresAt
        ? Math.max(0, Math.floor((new Date(oauth.expiresAt).getTime() - Date.now()) / 1000))
        : undefined
      return {
        access_token: oauth.accessToken,
        refresh_token: oauth.refreshToken,
        expires_in: expiresIn,
        token_type: 'Bearer',
      }
    },
    async saveTokens(tokens) {
      oauth.accessToken = tokens.access_token
      if (tokens.refresh_token) oauth.refreshToken = tokens.refresh_token
      if (typeof tokens.expires_in === 'number') {
        oauth.expiresAt = new Date(Date.now() + tokens.expires_in * 1000).toISOString()
      }
      await persist()
    },
    async redirectToAuthorization(authorizationUrl) {
      throw new ConnectorOAuthRedirect(authorizationUrl)
    },
    async saveCodeVerifier(codeVerifier) {
      oauth.codeVerifier = codeVerifier
      await persist()
    },
    async codeVerifier() {
      if (!oauth.codeVerifier) {
        const pair = createPkcePair()
        oauth.codeVerifier = pair.verifier
        await persist()
      }
      return oauth.codeVerifier
    },
    async invalidateCredentials(scope) {
      if (scope === 'tokens' || scope === 'all') {
        delete oauth.accessToken
        delete oauth.refreshToken
        delete oauth.expiresAt
      }
      if (scope === 'verifier' || scope === 'all') delete oauth.codeVerifier
      if (scope === 'client' || scope === 'all') {
        delete oauth.clientId
        delete oauth.clientSecret
      }
      await persist()
    },
  }
}

export async function getValidConnectorAccessToken(
  row: ConnectorRow,
  execDb = defaultDb
): Promise<string | null> {
  const stored = readSecrets(row)
  const oauth = stored.oauth
  if (row.authMode === 'bearer') return stored.bearerToken ?? null
  if (row.authMode !== 'oauth' || !oauth?.accessToken) return null
  if (!oauth.refreshToken || !oauth.expiresAt || !oauth.tokenEndpoint) return oauth.accessToken

  const expiresAt = new Date(oauth.expiresAt).getTime()
  if (Date.now() < expiresAt - REFRESH_BUFFER_MS) return oauth.accessToken

  try {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: oauth.refreshToken,
    })
    if (oauth.clientId) body.set('client_id', oauth.clientId)
    const response = await safePinnedFetch(oauth.tokenEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    })
    if (!response.ok) throw new Error(`refresh failed (${response.status})`)
    const json = (await response.json()) as {
      access_token?: string
      refresh_token?: string
      expires_in?: number
    }
    if (!json.access_token) throw new Error('refresh returned no access_token')
    const next: ConnectorOAuthSecrets = {
      ...oauth,
      accessToken: json.access_token,
      refreshToken: json.refresh_token ?? oauth.refreshToken,
      expiresAt:
        typeof json.expires_in === 'number'
          ? new Date(Date.now() + json.expires_in * 1000).toISOString()
          : oauth.expiresAt,
    }
    await writeSecrets(row, { ...stored, oauth: next }, execDb)
    return next.accessToken ?? null
  } catch (err) {
    if (err instanceof ConflictError) throw err
    log.warn({ id: row.id }, 'connector oauth refresh failed')
    await execDb
      .update(connectors)
      .set({
        status: 'error',
        lastError: 'Authorization expired',
        lastErrorAt: new Date(),
        errorCount: row.errorCount + 1,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(connectors.id, row.id),
          eq(connectors.authMode, 'oauth'),
          row.secrets === null ? isNull(connectors.secrets) : eq(connectors.secrets, row.secrets)
        )
      )

    return oauth.accessToken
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
  const provider = createConnectorOAuthProvider(row, request, { attempt, initiator })
  try {
    await auth(provider, { serverUrl: row.url, fetchFn: safePinnedFetch })
    throw new ValidationError('CONNECTOR_OAUTH_READY', 'This connector is already authorized.')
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
    const initiator = await claimConsent(row, parsed.attempt)
    const provider = createConnectorOAuthProvider(row, request, {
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
