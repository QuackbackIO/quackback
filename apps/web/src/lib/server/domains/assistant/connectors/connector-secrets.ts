/**
 * The encrypted credentials on a connector row. Everything that reads or
 * writes `connectors.secrets` for sign-in or refresh goes through here.
 */
import type {
  OAuthDiscoveryState,
  OAuthTokens,
  StoredOAuthClientInformation,
} from '@modelcontextprotocol/client'
import { and, eq, isNull } from 'drizzle-orm'
import { db as defaultDb, connectors } from '@/lib/server/db'
import type { Executor } from '@/lib/server/domains/principals/principal.factory'
import { decrypt, encrypt } from '@/lib/server/encryption'
import { logger } from '@/lib/server/logger'
import { ConflictError } from '@/lib/shared/errors'
import { CONNECTOR_SECRETS_PURPOSE, getConnector, type ConnectorRow } from './connectors.service'

const log = logger.child({ component: 'assistant-connectors-oauth' })

/** A sign-in that has started and not finished. */
export interface PendingSignIn {
  attempt: string
  client?: StoredOAuthClientInformation
  /** The scopes it asks for. */
  scope?: string
  codeVerifier?: string
  /** Where it started, so the code goes back to the same server. */
  discovery?: OAuthDiscoveryState
}

export interface ConnectorOAuthSecrets {
  accessToken?: string
  refreshToken?: string
  expiresAt?: string
  /** When to replace the access token, if it has a lifetime. */
  refreshAt?: string
  /**
   * The registration as the authorization server returned it, which decides
   * how the client authenticates and which callback address it may use. It
   * names its issuer, so it is never offered to another authorization server.
   */
  client?: StoredOAuthClientInformation
  /** A registration stored as its two credentials only. Read through `storedClient`. */
  clientId?: string
  clientSecret?: string
  /** The scopes these tokens were granted, or asked for if the server did not say. */
  scope?: string
  /** What servers have refused requests for want of. Every sign-in adds it. */
  stepUpScope?: string
  /** The server that issued these tokens, and the only one to send them back to. */
  discovery?: OAuthDiscoveryState
  /**
   * Kept apart from everything above, which stays in use until the sign-in
   * finishes. A refresh token only works with the client it was issued to.
   */
  signIn?: PendingSignIn
}

export interface ConnectorSecrets {
  bearerToken?: string
  oauth?: ConnectorOAuthSecrets
}

export function readSecrets(row: Pick<ConnectorRow, 'secrets'>): ConnectorSecrets {
  if (!row.secrets) return {}
  try {
    return JSON.parse(decrypt(row.secrets, CONNECTOR_SECRETS_PURPOSE)) as ConnectorSecrets
  } catch (err) {
    log.error({ err }, 'connector secrets decryption failed')
    return {}
  }
}

export function storedClient(
  oauth: ConnectorOAuthSecrets
): StoredOAuthClientInformation | undefined {
  if (oauth.client) return oauth.client
  if (!oauth.clientId) return undefined
  return { client_id: oauth.clientId, client_secret: oauth.clientSecret }
}

/** Refresh this long before expiry. */
export const REFRESH_BUFFER_MS = 60 * 1000

/**
 * Replace the stored tokens as a set. A token response without a refresh token
 * or a lifetime must not inherit them from the grant it replaces.
 */
export function withTokens(
  oauth: ConnectorOAuthSecrets,
  tokens: OAuthTokens
): ConnectorOAuthSecrets {
  // Some servers send null or 0 for a token that does not expire.
  const lifetime = tokens.expires_in && tokens.expires_in > 0 ? tokens.expires_in * 1000 : undefined
  const after = (ms: number) => new Date(Date.now() + ms).toISOString()
  return {
    ...oauth,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    scope: tokens.scope ?? oauth.scope,
    expiresAt: lifetime ? after(lifetime) : undefined,
    // A token that lives for a minute still has to serve more than one request.
    refreshAt: lifetime ? after(Math.max(lifetime - REFRESH_BUFFER_MS, lifetime / 2)) : undefined,
  }
}

const changedMeanwhile = () =>
  new ConflictError('CONFLICT', 'Connector changed during authorization. Start again.')

/**
 * Save only if the row still holds what `row` was read with, then update `row`
 * in place so its holder keeps writing against the current value. Neither an
 * old callback nor a background refresh can restore a retired token or
 * overwrite a newer sign-in.
 */
export async function writeSecrets(
  row: ConnectorRow,
  next: ConnectorSecrets,
  {
    execDb = defaultDb,
    sameAssignments = false,
  }: { execDb?: Executor; sameAssignments?: boolean } = {}
): Promise<void> {
  const ciphertext = encrypt(JSON.stringify(next), CONNECTOR_SECRETS_PURPOSE)
  const [saved] = await execDb
    .update(connectors)
    .set({ secrets: ciphertext, updatedAt: new Date() })
    .where(
      and(
        eq(connectors.id, row.id),
        eq(connectors.url, row.url),
        eq(connectors.authMode, 'oauth'),
        sameAssignments ? eq(connectors.assignments, row.assignments) : undefined,
        row.secrets === null ? isNull(connectors.secrets) : eq(connectors.secrets, row.secrets)
      )
    )
    .returning({ id: connectors.id })
  if (!saved) throw changedMeanwhile()
  row.secrets = ciphertext
}

const SAVE_ATTEMPTS = 5

/**
 * Change the stored OAuth credentials, starting from what is stored now. Runs
 * `change` again when something else saved in between, so a refresh and a
 * sign-in keep each other's work. `change` returns nothing when its own reason
 * to save is gone, which is a conflict.
 */
export async function updateOAuthSecrets(
  row: ConnectorRow,
  change: (current: ConnectorOAuthSecrets) => ConnectorOAuthSecrets | undefined,
  options: { execDb?: Executor; sameAssignments?: boolean } = {}
): Promise<ConnectorOAuthSecrets> {
  for (let attempt = 1; ; attempt += 1) {
    const stored = await getConnector(row.id, options.execDb)
    // Everything but the secrets still has to match what the caller read.
    const target = { ...row, secrets: stored?.secrets ?? null }
    const secrets = readSecrets(target)
    const next = change(secrets.oauth ?? {})
    if (!next) throw changedMeanwhile()
    try {
      await writeSecrets(target, { ...secrets, oauth: next }, options)
      row.secrets = target.secrets
      return next
    } catch (err) {
      if (!(err instanceof ConflictError) || attempt === SAVE_ATTEMPTS) throw err
    }
  }
}
