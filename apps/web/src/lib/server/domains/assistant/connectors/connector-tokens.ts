/**
 * Access tokens for requests to a connector's MCP server.
 *
 * The MCP transport asks `connectorRequests` for a token before every request, and to replace it when the server answers 401, after which it
 * retries that request once. It is not given the sign-in provider, which could
 * start an authorization nobody is there to approve.
 *
 * Refreshes take a lease per connector. Authorization servers rotate refresh
 * tokens, and may revoke the whole grant when one is presented twice, so two
 * turns must never spend the same one.
 */
import {
  computeScopeUnion,
  discoverOAuthServerInfo,
  refreshAuthorization,
  type AuthProvider,
  type FetchLike,
  type OAuthDiscoveryState,
} from '@modelcontextprotocol/client'
import { AsyncLocalStorage } from 'node:async_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { db as defaultDb } from '@/lib/server/db'
import type { Executor } from '@/lib/server/domains/principals/principal.factory'
import { safePinnedFetch } from '@/lib/server/content/ssrf-guard'
import { kvDel, kvSetNx } from '@/lib/server/kv/pg-kv'
import { logger } from '@/lib/server/logger'
import { CONNECTOR_REQUEST_TIMEOUT_MS } from '@/lib/shared/assistant/connectors'
import { ConflictError } from '@/lib/shared/errors'
import {
  readSecrets,
  REFRESH_BUFFER_MS,
  storedClient,
  updateOAuthSecrets,
  withTokens,
  type ConnectorOAuthSecrets,
} from './connector-secrets'
import { getConnector, type ConnectorRow } from './connectors.service'

const log = logger.child({ component: 'assistant-connectors-oauth' })

/** How long a request waits to replace a token that still works. */
const EARLY_REFRESH_WAIT_MS = 3 * 1000
/** Outlives the slowest refresh: a few discovery requests and the token request. */
const LEASE_SECONDS = 90
/** Nobody is waiting for the request once its caller has timed out. */
const LEASE_WAIT_MS = CONNECTOR_REQUEST_TIMEOUT_MS
const LEASE_POLL_MS = 200

/** Only a person signing in again can make this connector work. */
export class ConnectorReconnectRequiredError extends Error {
  constructor() {
    super('connector_reconnect_required')
    this.name = 'ConnectorReconnectRequiredError'
  }
}

/** The authorization server will not accept this refresh token again. */
class RefreshRefusedError extends Error {
  constructor(public readonly invalidClient: boolean) {
    super('connector_refresh_refused')
    this.name = 'RefreshRefusedError'
  }
}

/** Take over credentials another request or sign-in saved since `row` was read. */
async function adoptCurrent(
  row: ConnectorRow,
  execDb: Executor
): Promise<ConnectorOAuthSecrets | null> {
  const current = await getConnector(row.id, execDb)
  if (!current || current.authMode !== 'oauth' || current.url !== row.url) return null
  row.secrets = current.secrets
  return readSecrets(row).oauth ?? null
}

/**
 * The server to refresh with, for credentials that do not say. Discovery falls
 * back to the MCP server's own address when it finds no metadata, so that
 * answer counts only if looking for the metadata did not fail.
 */
async function rediscover(serverUrl: string): Promise<OAuthDiscoveryState> {
  const inDoubt = { resource: false, server: false }
  const found = await discoverOAuthServerInfo(serverUrl, {
    fetchFn: async (input, init) => {
      const document = new URL(String(input)).pathname.includes('/oauth-protected-resource')
        ? 'resource'
        : 'server'
      const response = await safePinnedFetch(input, init).catch((err: unknown) => {
        inDoubt[document] = true
        throw err
      })
      // An answer that turns out not to be the document, such as a maintenance
      // page, says no more about where it is than an outage does.
      if (response.ok || response.status >= 500 || [408, 425, 429].includes(response.status))
        inDoubt[document] = true
      return response
    },
  })
  if (
    (inDoubt.resource && !found.resourceMetadata) ||
    (inDoubt.server && !found.authorizationServerMetadata)
  )
    throw new Error('connector discovery is unavailable')
  return found
}

/** What a token endpoint's refusal says about the token and the client, if it is one. */
async function readRefusal(response: Response): Promise<RefreshRefusedError | undefined> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null
  const error = typeof body?.error === 'string' ? body.error : undefined
  // Some servers name the error in a 200. Without a name to go by, these are the two statuses a refusal comes with.
  // Every other answer, such as `temporarily_unavailable`, may pass.
  if (error === 'invalid_grant' || (!error && response.status === 400))
    return new RefreshRefusedError(false)
  if (
    error === 'invalid_client' ||
    error === 'unauthorized_client' ||
    (!error && response.status === 401)
  )
    return new RefreshRefusedError(true)
  return undefined
}

async function requestRefresh(oauth: ConnectorOAuthSecrets, serverUrl: string) {
  const client = storedClient(oauth)
  if (!client || !oauth.refreshToken) throw new ConnectorReconnectRequiredError()
  const discovery = oauth.discovery ?? (await rediscover(serverUrl))
  let refusal: RefreshRefusedError | undefined
  try {
    const tokens = await refreshAuthorization(discovery.authorizationServerUrl, {
      metadata: discovery.authorizationServerMetadata,
      clientInformation: client,
      refreshToken: oauth.refreshToken,
      resource: discovery.resourceMetadata?.resource,
      fetchFn: async (input, init) => {
        const response = await safePinnedFetch(input, init)
        refusal = await readRefusal(response.clone())
        return response
      },
    })
    return { tokens, discovery }
  } catch (err) {
    throw refusal ?? err
  }
}

/** Spend the refresh token in `oauth` and save what it returns. */
async function replaceTokens(
  row: ConnectorRow,
  oauth: ConnectorOAuthSecrets,
  execDb: Executor
): Promise<string> {
  // A sign-in that finishes meanwhile brings its own refresh token, and wins.
  const save = (change: (current: ConnectorOAuthSecrets) => ConnectorOAuthSecrets) =>
    updateOAuthSecrets(
      row,
      (current) => (current.refreshToken === oauth.refreshToken ? change(current) : undefined),
      { execDb }
    )
  try {
    const { tokens, discovery } = await requestRefresh(oauth, row.url)
    await save((current) => withTokens({ ...current, discovery }, tokens))
    return tokens.access_token
  } catch (err) {
    if (err instanceof RefreshRefusedError) {
      log.warn({ id: row.id, invalidClient: err.invalidClient }, 'connector refresh token refused')
      // Do not present it again on the next request, nor a client the server
      // does not know at the next sign-in.
      await save(({ client, clientId, clientSecret, ...current }) => ({
        ...current,
        ...(err.invalidClient ? {} : { client, clientId, clientSecret }),
        refreshToken: undefined,
      })).catch((conflict) => {
        if (!(conflict instanceof ConflictError)) throw conflict
      })
    } else if (!(err instanceof ConflictError)) throw err
    const current = await adoptCurrent(row, execDb)
    if (current?.accessToken && current.accessToken !== oauth.accessToken)
      return current.accessToken
    throw new ConnectorReconnectRequiredError()
  }
}

/**
 * Replace `stale`, or return the token that already replaced it.
 *
 * Throws `ConnectorReconnectRequiredError` when there is nothing left to
 * refresh with, and any other error when trying again later could work.
 */
async function refreshAccessToken(
  row: ConnectorRow,
  stale: string | undefined,
  execDb: Executor
): Promise<string> {
  const lease = `connector:refresh:${row.id}`
  const deadline = Date.now() + LEASE_WAIT_MS
  for (;;) {
    const held = await kvSetNx(lease, true, LEASE_SECONDS)
    try {
      const oauth = await adoptCurrent(row, execDb)
      if (oauth?.accessToken && oauth.accessToken !== stale) return oauth.accessToken
      if (!oauth?.refreshToken) throw new ConnectorReconnectRequiredError()
      if (held) return await replaceTokens(row, oauth, execDb)
    } finally {
      if (held) await kvDel(lease)
    }
    if (Date.now() >= deadline) throw new Error('connector refresh is still in progress')
    await delay(LEASE_POLL_MS)
  }
}

/** The token to send now, refreshed first when it is close to expiring. */
export async function getValidConnectorAccessToken(
  row: ConnectorRow,
  execDb: Executor = defaultDb
): Promise<string | null> {
  const stored = readSecrets(row)
  if (row.authMode === 'bearer') return stored.bearerToken ?? null
  const oauth = stored.oauth
  if (row.authMode !== 'oauth' || !oauth?.accessToken) return null
  const current = oauth.accessToken
  if (!oauth.refreshToken || !oauth.expiresAt) return current
  const refreshAt = oauth.refreshAt
    ? new Date(oauth.refreshAt).getTime()
    : new Date(oauth.expiresAt).getTime() - REFRESH_BUFFER_MS
  if (Date.now() < refreshAt) return current
  // The current token may have a moment left, so a slow or failed refresh is
  // no reason to hold the request back. If it has not, the server says so.
  return Promise.race([
    refreshAccessToken(row, current, execDb).catch((err: Error) => {
      log.warn({ id: row.id, code: err.name }, 'connector early refresh failed')
      return current
    }),
    delay(EARLY_REFRESH_WAIT_MS, current, { ref: false }),
  ])
}

/**
 * Note that a server wants scopes the current grant lacks. Nobody is here to
 * approve them, so the next sign-in asks for them, and so do later ones.
 */
export async function requestScopeAtNextSignIn(
  row: ConnectorRow,
  scope: string,
  execDb: Executor = defaultDb
): Promise<void> {
  await updateOAuthSecrets(
    row,
    (current) => {
      const stepUpScope = computeScopeUnion(current.stepUpScope, scope)
      return stepUpScope === current.stepUpScope ? undefined : { ...current, stepUpScope }
    },
    { execDb }
  ).catch((conflict) => {
    // Noted already, or the connector changed. The server will ask again.
    if (!(conflict instanceof ConflictError)) throw conflict
  })
}

const callDeadline = new AsyncLocalStorage<number>()

/**
 * Give up on a tool call's requests when its caller does. The caller may ask
 * again, so a request still waiting for its token must not be carried out
 * later. The transport is not told when a call times out.
 */
export const withCallDeadline = <T>(call: () => Promise<T>): Promise<T> =>
  callDeadline.run(Date.now() + CONNECTOR_REQUEST_TIMEOUT_MS, call)

const isNotification = (body: unknown) =>
  typeof body === 'string' && (JSON.parse(body) as { id?: unknown }).id === undefined

/** How a connector's MCP transport sends its requests and signs them. */
export function connectorRequests(
  row: ConnectorRow,
  execDb: Executor = defaultDb
): { fetch: FetchLike; authProvider?: AuthProvider } {
  if (row.authMode === 'none') return { fetch: safePinnedFetch }
  const token = async () => (await getValidConnectorAccessToken(row, execDb)) ?? undefined
  if (row.authMode === 'bearer') return { fetch: safePinnedFetch, authProvider: { token } }
  // Requests run side by side, so each answer keeps the token it was sent with.
  const sentWith = new WeakMap<Response, string | undefined>()
  return {
    async fetch(input, init) {
      init?.signal?.throwIfAborted()
      // The notice that a call is cancelled goes out once its time is up.
      const late = Date.now() >= (callDeadline.getStore() ?? Infinity)
      if (late && !isNotification(init?.body))
        throw new Error('connector request waited too long for its token')
      const response = await safePinnedFetch(input, init)
      const authorization = new Headers(init?.headers).get('authorization')
      sentWith.set(response, authorization?.replace(/^Bearer /, ''))
      return response
    },
    authProvider: {
      token,
      async onUnauthorized({ response }) {
        await refreshAccessToken(row, sentWith.get(response), execDb)
      },
    },
  }
}
