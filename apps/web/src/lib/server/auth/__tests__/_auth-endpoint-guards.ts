/**
 * How each HTTP endpoint of the auth instance is guarded.
 *
 * `auth-endpoint-guards.db.test.ts` reads the endpoints the production auth
 * instance routes and fails when one is missing here, so an endpoint that a
 * library upgrade or a new plugin adds is looked at before it ships. Add the
 * endpoint with the guard it actually has. When it has none and needs one,
 * close it to HTTP (`http-disabled-paths.ts`) or gate it in `hooks.ts` first.
 *
 * Keys are `METHOD path`, with the path as the library routes it.
 */
export type AuthEndpointGuard =
  | 'closed'
  | 'session'
  | 'handler-session'
  | 'sign-in-policy'
  | 'proof'
  | 'mail-request'
  | 'oauth-server'
  | 'open'

export const AUTH_ENDPOINT_GUARDS: Record<string, AuthEndpointGuard> = {
  // Closed to HTTP (`HTTP_DISABLED_AUTH_PATHS`). Either not used at all, or
  // reached in process only, through server functions that apply this app's
  // own checks first.
  'GET /device': 'closed',
  'POST /device/approve': 'closed',
  'POST /device/deny': 'closed',
  'POST /device/token': 'closed',
  'POST /email-otp/change-email': 'closed',
  'POST /email-otp/request-email-change': 'closed',
  'POST /email-otp/request-password-reset': 'closed',
  'POST /email-otp/reset-password': 'closed',
  'POST /forget-password/email-otp': 'closed',
  'GET /token': 'closed',

  // The library's session middleware runs before the handler.
  'POST /change-email': 'session',
  'POST /change-password': 'session',
  'POST /delete-anonymous-user': 'session',
  'POST /delete-user': 'session',
  'POST /link-social': 'session',
  'GET /list-accounts': 'session',
  'GET /list-sessions': 'session',
  'POST /oauth2/client/rotate-secret': 'session',
  'POST /oauth2/consent': 'session',
  'POST /oauth2/continue': 'session',
  'POST /oauth2/create-client': 'session',
  'POST /oauth2/delete-client': 'session',
  'POST /oauth2/delete-consent': 'session',
  'GET /oauth2/get-client': 'session',
  'GET /oauth2/get-clients': 'session',
  'GET /oauth2/get-consent': 'session',
  'GET /oauth2/get-consents': 'session',
  'GET /oauth2/public-client': 'session',
  'POST /oauth2/update-client': 'session',
  'POST /oauth2/update-consent': 'session',
  'GET /one-time-token/generate': 'session',
  'POST /revoke-other-sessions': 'session',
  'POST /revoke-session': 'session',
  'POST /revoke-sessions': 'session',
  'POST /two-factor/disable': 'session',
  'POST /two-factor/enable': 'session',
  'POST /two-factor/generate-backup-codes': 'session',
  'POST /two-factor/get-totp-uri': 'session',
  'POST /unlink-account': 'session',
  'POST /update-session': 'session',
  'POST /update-user': 'session',
  'POST /verify-password': 'session',

  // No session middleware, but the handler resolves the caller's session
  // itself and answers 401 without one.
  'GET /account-info': 'handler-session',
  'POST /get-access-token': 'handler-session',
  'POST /refresh-token': 'handler-session',

  // Where a sign-in starts or completes. Unauthenticated by nature, and held
  // to the workspace's sign-in rules by `hooks.before` and `hooks.after`.
  'GET /callback/:id': 'sign-in-policy',
  'POST /callback/:id': 'sign-in-policy',
  'POST /email-otp/send-verification-otp': 'sign-in-policy',
  'GET /magic-link/verify': 'sign-in-policy',
  'POST /sign-in/anonymous': 'sign-in-policy',
  'POST /sign-in/email': 'sign-in-policy',
  'POST /sign-in/email-otp': 'sign-in-policy',
  'POST /sign-in/magic-link': 'sign-in-policy',
  'POST /sign-in/social': 'sign-in-policy',
  'POST /sign-up/email': 'sign-in-policy',

  // Needs something only its recipient holds: an emailed code or token, a
  // one-time token, or the challenge a password sign-in left in progress.
  'GET /delete-user/callback': 'proof',
  'POST /email-otp/check-verification-otp': 'proof',
  'POST /email-otp/verify-email': 'proof',
  'POST /one-time-token/verify': 'proof',
  'POST /reset-password': 'proof',
  'GET /reset-password/:token': 'proof',
  'POST /two-factor/send-otp': 'proof',
  'POST /two-factor/verify-backup-code': 'proof',
  'POST /two-factor/verify-otp': 'proof',
  'POST /two-factor/verify-totp': 'proof',
  'GET /verify-email': 'proof',

  // Asks for a message to an account's own address and grants nothing by
  // itself. The library meters these paths.
  'POST /request-password-reset': 'mail-request',
  'POST /send-verification-email': 'mail-request',

  // The authorization server's protocol endpoints. Each authenticates its
  // caller the way its specification says: client credentials, a signed
  // request, an access token, or the signed-in person at the consent step.
  'POST /device/code': 'oauth-server',
  'GET /oauth2/authorize': 'oauth-server',
  'POST /oauth2/authorize': 'oauth-server',
  'POST /oauth2/client/rotate-keys': 'oauth-server',
  'GET /oauth2/end-session': 'oauth-server',
  'POST /oauth2/end-session': 'oauth-server',
  'POST /oauth2/end-session/confirm': 'oauth-server',
  'POST /oauth2/introspect': 'oauth-server',
  'POST /oauth2/public-client-prelogin': 'oauth-server',
  'POST /oauth2/register': 'oauth-server',
  'POST /oauth2/revoke': 'oauth-server',
  'POST /oauth2/token': 'oauth-server',
  'GET /oauth2/userinfo': 'oauth-server',
  'POST /oauth2/userinfo': 'oauth-server',

  // Answers anyone, by design: health, the error page, public keys, reading
  // or ending the caller's own session.
  'GET /error': 'open',
  'GET /get-session': 'open',
  'POST /get-session': 'open',
  'GET /jwks': 'open',
  'GET /ok': 'open',
  'POST /sign-out': 'open',
}

/**
 * A well-formed request for each `handler-session` endpoint, so the test can
 * show it answers 401 with no session instead of failing validation first.
 */
export const HANDLER_SESSION_PROBES: Record<
  string,
  { query?: Record<string, string>; body?: Record<string, unknown> }
> = {
  'GET /account-info': { query: { accountId: 'account-1' } },
  'POST /get-access-token': { body: { accountId: 'account-1' } },
  'POST /refresh-token': { body: { accountId: 'account-1' } },
}
