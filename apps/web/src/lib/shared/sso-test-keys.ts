/**
 * Shared cache-key and postMessage-source constants for the admin
 * "Test sign-in" flow.
 *
 * Three call sites reach into the same key space: the server function
 * that mints sessions and reads diagnostics, the callback route that
 * persists the handshake result, and the client button that polls and
 * listens for postMessage. Centralising the strings keeps them in sync
 * and gives `grep` a single point of truth.
 */

export const SSO_TEST_CACHE_PREFIX = 'sso-test:'

export function ssoTestSessionKey(state: string): string {
  return `${SSO_TEST_CACHE_PREFIX}${state}`
}

export function ssoTestResultKey(testId: string): string {
  return `${SSO_TEST_CACHE_PREFIX}result:${testId}`
}

/**
 * Source tag the callback page stamps on its postMessage and the
 * Test-sign-in button screens for. Origin check still happens at the
 * listener; this exists only to filter unrelated messages on the same
 * origin (browser extensions, devtools, other tabs).
 */
export const SSO_TEST_POSTMESSAGE_SOURCE = 'quackback-sso-test' as const

/**
 * Legacy generic OAuth callback, still sent by providers on the `legacy`
 * redirect style (see oidc-redirect.ts). The catch-all intercepts it so a
 * return here can finish a test or be rewritten onto Better Auth.
 */
export const SSO_OAUTH_CALLBACK_PREFIX = '/api/auth/oauth2/callback/' as const

/**
 * Callback for social providers and OIDC providers on the `current`
 * redirect style. Test sign-in sends whichever the provider uses, so one IdP
 * registration covers both.
 */
export const SSO_SOCIAL_CALLBACK_PREFIX = '/api/auth/callback/' as const

export function isSsoTestCallbackPath(pathname: string): boolean {
  return (
    pathname.startsWith(SSO_OAUTH_CALLBACK_PREFIX) ||
    pathname.startsWith(SSO_SOCIAL_CALLBACK_PREFIX)
  )
}

/**
 * Label of the Test sign-in step reporting a provider that leaves the nonce
 * out. The callback rewrites that step's detail when the finding could not be
 * saved, so both sides name it here.
 */
export const SSO_TEST_NONCE_NOT_RETURNED_LABEL = 'Provider does not return the nonce'

/**
 * What a Test sign-in step reports, as a code the admin words in the
 * teammate's language. The server keeps its English `label` beside it for the
 * popup page and for results stored before codes existed.
 */
export type SsoTestStepCode =
  | 'stateValidated'
  | 'discoveryFetched'
  | 'configuredEndpoints'
  | 'tokenExchanged'
  | 'idTokenDecoded'
  | 'signatureVerified'
  | 'nonceNotUsed'
  | 'nonceNotReturned'
  | 'nonceNotSaved'
  | 'nonceMatched'
  | 'userinfoFailed'
  | 'userinfoReachable'
  | 'userinfoUnreachable'
  | 'idResolved'
  | 'emailResolved'
  | 'nameResolved'
  | 'avatarResolved'
  | 'noAvatar'
  | 'subjectMismatchWarning'
  | 'placeholderEmail'

/**
 * Why a Test sign-in stopped, as a code the admin words. `authorize` and
 * `token` carry the provider's OAuth error code in their values, and the
 * admin words the codes it knows.
 */
export type SsoTestHintCode =
  | 'authorize'
  | 'missingStateOrCode'
  | 'stateMismatch'
  | 'discoveryUnsafe'
  | 'discoveryUnreachable'
  | 'discoveryStatus'
  | 'discoveryNotJson'
  | 'noTokenEndpoint'
  | 'tokenUnsafe'
  | 'tokenUnreachable'
  | 'token'
  | 'tokenNotJson'
  | 'idTokenMalformed'
  | 'noJwks'
  | 'jwksStatus'
  | 'jwksUnsafe'
  | 'signatureFailed'
  | 'nonceMismatch'
  | 'subjectMismatch'
  | 'noAccountId'
  | 'missingEmail'

/** Values a step or a hint names: a URL, a status, a provider's own words. */
export type SsoTestValues = Record<string, string | number>
