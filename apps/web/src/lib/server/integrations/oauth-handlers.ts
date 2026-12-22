/**
 * OAuth route handlers for integration connect/callback flows.
 *
 * This module is server-only and uses static imports from the integration registry.
 * Route files should dynamic-import from here to prevent @slack/web-api from
 * leaking into the client bundle via TanStack Router's routeTree.
 */

import type { PrincipalId, UserId } from '@quackback/ids'
import { getIntegration } from '.'
import { verifyOAuthState } from '@/lib/server/auth/oauth-state'
import { auth } from '@/lib/server/auth'
import { toSessionScope } from '@/lib/shared/roles'
import { db, principal, eq } from '@/lib/server/db'
import {
  STATE_EXPIRY_MS,
  isSecureRequest,
  getStateCookieName,
  buildCallbackUri,
  parseCookies,
  redirectResponse,
  clearCookie,
  createCookie,
  isValidWorkspaceDomain,
} from './oauth'
import { logger } from '@/lib/server/logger'
import { assertTierFeature } from '@/lib/server/domains/settings/tier-enforce'
import { TierLimitError } from '@/lib/server/errors/tier-limit-error'
import { getCloudConfig } from '@/lib/server/domains/settings/cloud/cloud.service'
import { PLAN_CATALOGUE } from '@/lib/server/domains/settings/cloud/cloud.types'
import { readTextBodyOr413 } from '@/lib/server/utils/read-body'
import { oauthFragmentBridge } from './oauth-fragment'
import { isSameOriginFormPost } from '@/lib/server/http/same-origin-form'

const log = logger.child({ component: 'oauth' })

const FALLBACK_URL = 'https://quackback.io'

/**
 * The support channel's GitHub page connects through the same OAuth flow. It
 * is a channel, not an integration, and is not gated by the `integrations`
 * plan feature.
 */
const CHANNEL_GITHUB_PATH = '/admin/settings/channels/github'

/**
 * The refusal when the plan does not include integrations, or null when it
 * does. It names the plan when plan billing sets it, and this workspace
 * otherwise.
 */
async function integrationsPlanRefusal(): Promise<TierLimitError | null> {
  try {
    await assertTierFeature('integrations', 'Integrations')
    return null
  } catch (err) {
    if (!(err instanceof TierLimitError)) throw err
    const { plan } = await getCloudConfig()
    const where = plan ? `in the ${PLAN_CATALOGUE[plan].name} plan` : 'for this workspace'
    return new TierLimitError({
      limit: err.limit,
      message: `Integrations are not included ${where}.`,
    })
  }
}

interface OAuthState {
  delegated?: boolean
  type: string
  workspaceId: string
  returnDomain: string
  principalId: PrincipalId
  nonce: string
  ts: number
  /** Pre-auth fields collected before OAuth (e.g. Zendesk subdomain) */
  preAuthFields?: Record<string, string>
  /** Allowlisted path to return to after connect (GitHub channel page). */
  returnPath?: string
}

function buildSettingsUrl(
  baseUrl: string,
  settingsPath: string,
  integration: string,
  status: 'error' | 'connected',
  reason?: string
): string {
  const params = new URLSearchParams({ [integration]: status, ...(reason && { reason }) })
  return `${baseUrl}${settingsPath}?${params}`
}

/**
 * Handle the OAuth connect redirect (GET /oauth/:integration/connect)
 */
export async function handleOAuthConnect(
  request: Request,
  integrationType: string
): Promise<Response> {
  const definition = getIntegration(integrationType)

  if (!definition?.oauth) {
    return Response.json({ error: 'Unknown integration' }, { status: 404 })
  }

  const url = new URL(request.url)
  const state = url.searchParams.get('state')

  if (!state) {
    return Response.json({ error: 'state is required' }, { status: 400 })
  }

  const stateData = verifyOAuthState<OAuthState>(state)
  if (!stateData || stateData.type !== definition.oauth.stateType) {
    return Response.json({ error: 'Invalid state' }, { status: 400 })
  }

  if (Date.now() - stateData.ts > STATE_EXPIRY_MS) {
    return Response.json({ error: 'State expired' }, { status: 400 })
  }

  if (stateData.returnPath !== CHANNEL_GITHUB_PATH) {
    const refusal = await integrationsPlanRefusal()
    if (refusal) return Response.json(refusal.toResponseBody(), { status: refusal.statusCode })
  }

  // Fetch platform credentials from DB
  let credentials: Record<string, string> | undefined
  if (definition.platformCredentials.length > 0) {
    const { getPlatformCredentials } =
      await import('@/lib/server/domains/platform-credentials/platform-credential.service')
    const creds = await getPlatformCredentials(integrationType)
    if (!creds) {
      return Response.json(
        { error: `Platform credentials not configured for ${integrationType}` },
        { status: 400 }
      )
    }
    credentials = creds
  }

  const callbackUri = buildCallbackUri(integrationType, request)
  const authUrl = definition.oauth.buildAuthUrl(
    state,
    callbackUri,
    stateData.preAuthFields,
    credentials
  )
  const isSecure = isSecureRequest(request)
  const cookieName = getStateCookieName(integrationType, request)
  const maxAgeSeconds = STATE_EXPIRY_MS / 1000

  return redirectResponse(authUrl, [createCookie(cookieName, state, isSecure, maxAgeSeconds)])
}

/**
 * Handle the OAuth callback (GET /oauth/:integration/callback)
 */
export async function handleOAuthCallback(
  request: Request,
  integrationType: string
): Promise<Response> {
  const definition = getIntegration(integrationType)

  if (!definition?.oauth) {
    return Response.json({ error: 'Unknown integration' }, { status: 404 })
  }

  const settingsPath = definition.catalog.settingsPath
  const errorUrl = (base: string, reason: string, path = settingsPath) =>
    `${buildSettingsUrl(base, path, integrationType, 'error', reason)}#`

  const url = new URL(request.url)
  const fragment = definition.oauth.callbackMode === 'fragment'
  let code = fragment ? null : url.searchParams.get('code')
  if (request.method === 'POST') {
    if (!fragment) return new Response(null, { status: 405 })
    if (!isSameOriginFormPost(request)) return new Response(null, { status: 403 })
    const body = await readTextBodyOr413(request, 16_384)
    if (body instanceof Response) return body
    try {
      const data = JSON.parse(body)
      code = typeof data.token === 'string' && data.token.length > 0 ? data.token : null
    } catch {
      return new Response(null, { status: 400 })
    }
  }
  const state = url.searchParams.get('state')
  const errorParam = definition.oauth.errorParam ?? 'error'
  const providerError = url.searchParams.get(errorParam)

  const stateData = verifyOAuthState<OAuthState>(state || '')
  if (!stateData || stateData.type !== definition.oauth.stateType) {
    return redirectResponse(errorUrl(FALLBACK_URL, 'invalid_state'))
  }

  if (Date.now() - stateData.ts > STATE_EXPIRY_MS) {
    return redirectResponse(errorUrl(FALLBACK_URL, 'state_expired'))
  }

  const { returnDomain, principalId } = stateData
  const workspaceUrl = `https://${returnDomain}`
  const returnPath =
    stateData.returnPath === CHANNEL_GITHUB_PATH ? stateData.returnPath : settingsPath
  const fail = (reason: string) => errorUrl(workspaceUrl, reason, returnPath)

  if (!isValidWorkspaceDomain(returnDomain)) {
    return redirectResponse(errorUrl(FALLBACK_URL, 'invalid_workspace'))
  }

  if (returnPath !== CHANNEL_GITHUB_PATH && (await integrationsPlanRefusal())) {
    return redirectResponse(fail('plan_required'))
  }

  if (providerError) {
    return redirectResponse(fail(`${integrationType}_denied`))
  }

  if (!code && !(fragment && request.method === 'GET')) {
    return redirectResponse(fail('invalid_request'))
  }

  const cookieName = getStateCookieName(integrationType, request)
  const cookies = parseCookies(request.headers.get('cookie') || '')
  if (cookies[cookieName] !== state) {
    return redirectResponse(fail('state_mismatch'))
  }

  // Verify the current session matches the member who initiated the flow
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session?.user) {
      return redirectResponse(fail('auth_required'))
    }
    // Credential-linking is dashboard-only.
    if (toSessionScope(session.session.scope) !== 'dashboard') {
      return redirectResponse(fail('auth_required'))
    }
    const principalRecord = await db.query.principal.findFirst({
      where: eq(principal.userId, session.user.id as UserId),
    })
    if (!principalRecord || (principalRecord.id as PrincipalId) !== principalId) {
      return redirectResponse(fail('session_mismatch'))
    }
  } catch {
    return redirectResponse(fail('auth_required'))
  }

  if (fragment && request.method === 'GET') return oauthFragmentBridge()

  const { claimIntegrationApproval } = await import('./oauth-grant')
  const approval = await claimIntegrationApproval(stateData, integrationType).catch(() => null)
  if (!approval) return redirectResponse(fail('auth_required'))

  // Fetch platform credentials from DB for exchange
  let credentials: Record<string, string> | undefined
  if (definition.platformCredentials.length > 0) {
    const { getPlatformCredentials } =
      await import('@/lib/server/domains/platform-credentials/platform-credential.service')
    const creds = await getPlatformCredentials(integrationType)
    if (!creds) {
      return redirectResponse(fail('credentials_not_configured'))
    }
    credentials = creds
  }

  let accessToken: string | undefined
  try {
    const callbackUri = buildCallbackUri(integrationType, request)
    const exchangeResult = await definition.oauth.exchangeCode(
      code!,
      callbackUri,
      stateData.preAuthFields,
      credentials
    )
    accessToken = exchangeResult.accessToken

    const { saveIntegration } = await import('./save')
    // Verify once more after the provider request. Failure also enters
    // the existing token cleanup path.
    if (!(await approval.stillPermitted())) throw new Error('Integration permission changed')
    await saveIntegration(integrationType, {
      ...exchangeResult,
      principalId,
      ...(approval.expectedInstallation !== undefined
        ? { expectedInstallation: approval.expectedInstallation }
        : {}),
    })

    const successUrl = buildSettingsUrl(workspaceUrl, returnPath, integrationType, 'connected')
    return redirectResponse(successUrl, [clearCookie(cookieName, isSecureRequest(request))])
  } catch (err) {
    log.error({ err, integration_type: integrationType }, 'oauth exchange/save failed')

    // If we got a token but failed to save, attempt to revoke it
    if (accessToken && definition.onDisconnect) {
      try {
        await definition.onDisconnect({ accessToken } as Record<string, unknown>, {})
      } catch (revokeErr) {
        log.error(
          { err: revokeErr, integration_type: integrationType },
          'token revocation after save failure failed'
        )
      }
    }

    const { InstallBoundElsewhereError } = await import('./install-registry')
    return redirectResponse(
      fail(
        err instanceof InstallBoundElsewhereError
          ? 'already_connected_elsewhere'
          : 'exchange_failed'
      )
    )
  }
}
