import { createFileRoute } from '@tanstack/react-router'
import { isSsoTestCallbackPath } from '@/lib/shared/sso-test-keys'
import {
  mcpDcrRedirectUrisToRestore,
  mcpDcrRegistrationBody,
  restoreMcpDcrRegisteredRedirectUris,
} from '@/lib/server/auth/mcp-dcr-scopes'
import { WorkspaceKeyedCache } from '@/lib/server/workspaces/workspace-keyed'
import { getClientIp } from '@/lib/server/domains/api/rate-limit'

/**
 * Simple rate limiter for OAuth client registration.
 * Limits registrations per IP per hour to prevent spam/abuse. Hosted MCP
 * clients register a new client on every connection from a small set of
 * shared egress addresses, and a server without a proxy sees every caller as
 * one address, so the ceiling has to cover a whole team connecting at once.
 *
 * Per workspace: the budget is a per-workspace resource, so a shared counter lets
 * one address exhaust every workspace's registration allowance at once, and
 * lets a legitimate registration be refused because of traffic aimed elsewhere.
 */
const registrationAttempts = new WorkspaceKeyedCache<{ count: number; windowStart: number }>()
const REG_WINDOW_MS = 60 * 60 * 1000 // 1 hour
export const REG_MAX = 100

export function isRegistrationRateLimited(request: Request): boolean {
  const ip = getClientIp(request)
  const now = Date.now()
  const entry = registrationAttempts.get(ip)

  if (!entry || now - entry.windowStart > REG_WINDOW_MS) {
    registrationAttempts.set(ip, { count: 1, windowStart: now })
    return false
  }

  entry.count++
  return entry.count > REG_MAX
}

export const Route = createFileRoute('/api/auth/$')({
  server: {
    handlers: {
      /**
       * GET /api/auth/* — Better-Auth catch-all. Intercepts the SSO
       * callback for admin Test sign-in (state-keyed dispatch in
       * `handleSsoTestCallback`); everything else delegates.
       */
      GET: async ({ request }) => {
        const url = new URL(request.url)
        // Intercept any genericOAuth callback before Better-Auth: a hit on
        // `sso-test:<state>` in the KV store means this is an admin test sign-in;
        // a miss returns null and falls through to the real OAuth handler.
        if (isSsoTestCallbackPath(url.pathname)) {
          const { handleSsoTestCallback, renderSsoTestCallbackHtml } =
            await import('@/lib/server/auth/sso-test-callback')
          const handled = await handleSsoTestCallback({
            state: url.searchParams.get('state'),
            code: url.searchParams.get('code'),
            error: url.searchParams.get('error'),
            errorDescription: url.searchParams.get('error_description'),
          })
          if (handled) {
            // The opener is the admin tab at BASE_URL, which is also where
            // the test's redirect URI was built from. Behind a TLS-terminating
            // proxy `request.url` can be plain http, and postMessage to that
            // origin is rejected, leaving only the slower poll to finish.
            const { getBaseUrl } = await import('@/lib/server/config')
            const baseUrl = getBaseUrl()
            return renderSsoTestCallbackHtml({
              testId: handled.testId,
              result: handled.result,
              origin: baseUrl ? new URL(baseUrl).origin : url.origin,
              identityMatched: handled.identityMatched,
            })
          }
        }

        const { rewriteLegacyOAuthCallback } =
          await import('@/lib/server/auth/legacy-oauth-callback')
        const { rewriteMcpAuthorizeRequest } = await import('@/lib/shared/mcp-consent-scopes')
        const { auth } = await import('@/lib/server/auth/index')
        const response = await auth.handler(
          await rewriteMcpAuthorizeRequest(rewriteLegacyOAuthCallback(request))
        )
        // The consent screen needs to know what the server can vouch for
        // about the client, not only what the client says about itself.
        if (url.pathname.endsWith('/oauth2/public-client')) {
          const { withConsentClientIdentity } =
            await import('@/lib/server/auth/consent-client-identity')
          return withConsentClientIdentity(request, response)
        }
        return response
      },

      /**
       * POST /api/auth/*
       * Better-auth catch-all route handler
       */
      POST: async ({ request }) => {
        const url = new URL(request.url)
        let restoreRedirectUris: string[] | null = null

        // Rate-limit OAuth dynamic client registration to prevent spam/phishing
        if (url.pathname.endsWith('/oauth2/register')) {
          if (isRegistrationRateLimited(request)) {
            return Response.json(
              { error: 'Too many client registrations. Try again later.' },
              { status: 429 }
            )
          }
          // Persist the full AS allow-list on the client row so a later
          // step-up authorize can request writes without `invalid_scope`.
          // Also coerce MCP DCR to native and swap Cursor's `cursor://`
          // callback for a Better Auth 1.7-accepted loopback, then restore
          // the real URIs after registration (authorize exact-matches).
          const contentType = request.headers.get('content-type') ?? ''
          if (contentType.includes('application/json')) {
            const body = (await request.json()) as Record<string, unknown>
            restoreRedirectUris = mcpDcrRedirectUrisToRestore(body)
            request = new Request(request.url, {
              method: request.method,
              headers: request.headers,
              body: JSON.stringify(mcpDcrRegistrationBody(body)),
            })
          }
        }

        // A device authorization request gets the MCP `resource` by default (as
        // the token exchange below does) and loses any `user_id` pre-binding.
        const { isDeviceCodeRequest, prepareDeviceCodeRequest } =
          await import('@/lib/server/auth/device-request')
        if (isDeviceCodeRequest(request)) {
          const { config } = await import('@/lib/server/config')
          request = await prepareDeviceCodeRequest(request, `${config.baseUrl}/api/mcp`)
        }

        // Ensure `resource` is present in token exchange requests.
        // Without it, better-auth issues opaque tokens instead of JWTs,
        // breaking `verifyAccessTokenRequest` in the MCP handler.
        // Reading the body consumes the stream, so we always reconstruct
        // the request to avoid passing a consumed body to better-auth.
        if (url.pathname.endsWith('/oauth2/token')) {
          const contentType = request.headers.get('content-type') ?? ''
          if (contentType.includes('application/x-www-form-urlencoded')) {
            const body = await request.text()
            const params = new URLSearchParams(body)
            if (!params.has('resource')) {
              const { config } = await import('@/lib/server/config')
              params.set('resource', `${config.baseUrl}/api/mcp`)
            }
            request = new Request(request.url, {
              method: request.method,
              headers: request.headers,
              body: params.toString(),
            })
          }
        }

        const { rewriteLegacyOAuthCallback } =
          await import('@/lib/server/auth/legacy-oauth-callback')
        const { rewriteMcpAuthorizeRequest } = await import('@/lib/shared/mcp-consent-scopes')
        const { auth } = await import('@/lib/server/auth/index')
        const response = await auth.handler(
          await rewriteMcpAuthorizeRequest(rewriteLegacyOAuthCallback(request))
        )
        if (restoreRedirectUris && response.ok) {
          return restoreMcpDcrRegisteredRedirectUris(response, restoreRedirectUris)
        }
        return response
      },
    },
  },
})
