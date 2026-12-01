/**
 * The Test sign-in result in the teammate's language. The server reports each
 * step and the reason a test stopped as a code with its values (a URL, an HTTP
 * status, the provider's own error words); this module words the codes. A
 * step or a hint without a code (a result stored before codes existed) keeps
 * the server's English. Protocol words (OIDC, JWKS, nonce, redirect_uri) and
 * whatever the provider or the network library said stay as sent.
 */
import { defineMessages, type IntlShape, type MessageDescriptor } from 'react-intl'
import type { DiagnosticStep } from '@/lib/server/auth/sso-test-handshake'
import type { SsoTestHintCode, SsoTestStepCode, SsoTestValues } from '@/lib/shared/sso-test-keys'

const STEP_LABELS = defineMessages({
  stateValidated: {
    id: 'admin.settings.workspace.ssoTestWords.step.stateValidated',
    defaultMessage: 'State validated',
  },
  discoveryFetched: {
    id: 'admin.settings.workspace.ssoTestWords.step.discoveryFetched',
    defaultMessage: 'Discovery doc fetched',
  },
  configuredEndpoints: {
    id: 'admin.settings.workspace.ssoTestWords.step.configuredEndpoints',
    defaultMessage: 'Using configured endpoints',
  },
  tokenExchanged: {
    id: 'admin.settings.workspace.ssoTestWords.step.tokenExchanged',
    defaultMessage: 'Token exchange succeeded',
  },
  idTokenDecoded: {
    id: 'admin.settings.workspace.ssoTestWords.step.idTokenDecoded',
    defaultMessage: 'ID token decoded',
  },
  signatureVerified: {
    id: 'admin.settings.workspace.ssoTestWords.step.signatureVerified',
    defaultMessage: 'Signature verified against JWKS',
  },
  nonceNotUsed: {
    id: 'admin.settings.workspace.ssoTestWords.step.nonceNotUsed',
    defaultMessage: 'Nonce not used for this provider',
  },
  nonceNotReturned: {
    id: 'admin.settings.workspace.ssoTestWords.step.nonceNotReturned',
    defaultMessage: 'Provider does not return the nonce',
  },
  nonceMatched: {
    id: 'admin.settings.workspace.ssoTestWords.step.nonceMatched',
    defaultMessage: 'Nonce matched',
  },
  userinfoFailed: {
    id: 'admin.settings.workspace.ssoTestWords.step.userinfoFailed',
    defaultMessage: 'Userinfo failed ({status})',
  },
  userinfoReachable: {
    id: 'admin.settings.workspace.ssoTestWords.step.userinfoReachable',
    defaultMessage: 'Userinfo endpoint reachable',
  },
  userinfoUnreachable: {
    id: 'admin.settings.workspace.ssoTestWords.step.userinfoUnreachable',
    defaultMessage: 'Userinfo unreachable or unsafe to fetch',
  },
  idResolved: {
    id: 'admin.settings.workspace.ssoTestWords.step.idResolved',
    defaultMessage: 'Account identifier resolved',
  },
  emailResolved: {
    id: 'admin.settings.workspace.ssoTestWords.step.emailResolved',
    defaultMessage: 'Email address resolved',
  },
  nameResolved: {
    id: 'admin.settings.workspace.ssoTestWords.step.nameResolved',
    defaultMessage: 'Display name resolved',
  },
  avatarResolved: {
    id: 'admin.settings.workspace.ssoTestWords.step.avatarResolved',
    defaultMessage: 'Avatar resolved',
  },
  noAvatar: {
    id: 'admin.settings.workspace.ssoTestWords.step.noAvatar',
    defaultMessage: 'No avatar released',
  },
  subjectMismatchWarning: {
    id: 'admin.settings.workspace.ssoTestWords.step.subjectMismatch',
    defaultMessage: 'Subject mismatch between ID token and userinfo',
  },
  placeholderEmail: {
    id: 'admin.settings.workspace.ssoTestWords.step.placeholderEmail',
    defaultMessage: 'No email released, so a placeholder address will be created',
  },
} satisfies Record<Exclude<SsoTestStepCode, 'nonceNotSaved'>, MessageDescriptor>)

const STEP_DETAILS: Record<string, MessageDescriptor> = defineMessages({
  nonceNotReturned: {
    id: 'admin.settings.workspace.ssoTestWords.detail.nonceNotReturned',
    defaultMessage: "Sign-in won't send one. The signature, issuer and audience are still checked.",
  },
  nonceNotSaved: {
    id: 'admin.settings.workspace.ssoTestWords.detail.nonceNotSaved',
    defaultMessage:
      'Not saved, because this provider changed during the test. Test again to apply it.',
  },
  resolvedFrom: {
    id: 'admin.settings.workspace.ssoTestWords.detail.resolvedFrom',
    defaultMessage: '{source, select, idToken {from the ID token} other {from {source}}}',
  },
  noAvatar: {
    id: 'admin.settings.workspace.ssoTestWords.detail.noAvatar',
    defaultMessage:
      'The IdP returned no `picture` claim (in the ID token or userinfo). Sign-in works without one; add it to your IdP’s claim/scope mapping to give users an avatar.',
  },
  subjectMismatchWarning: {
    id: 'admin.settings.workspace.ssoTestWords.detail.subjectMismatch',
    defaultMessage:
      'OIDC requires these to agree. Sign-in still works today, but a future release will refuse it. Raise this with your IdP.',
  },
})

const RESOLVED: ReadonlySet<SsoTestStepCode> = new Set([
  'idResolved',
  'emailResolved',
  'nameResolved',
  'avatarResolved',
])

/** A step's label and detail in the teammate's language. */
export function stepWords(
  intl: IntlShape,
  step: Pick<DiagnosticStep, 'code' | 'values' | 'label' | 'detail'>
): { label: string; detail?: string } {
  const code = step.code
  // A nonce finding that could not be saved is the same step with another detail.
  const labelCode = code === 'nonceNotSaved' ? 'nonceNotReturned' : code
  const label = labelCode ? (STEP_LABELS[labelCode] as MessageDescriptor | undefined) : undefined
  if (!code || !label) return { label: step.label, detail: step.detail }
  const values = step.values ?? {}
  const worded = intl.formatMessage(label, values)
  if (RESOLVED.has(code)) {
    const source = String(values.source ?? '')
    return {
      label: worded,
      detail: source ? intl.formatMessage(STEP_DETAILS.resolvedFrom, { source }) : step.detail,
    }
  }
  const detail = STEP_DETAILS[code as keyof typeof STEP_DETAILS] as MessageDescriptor | undefined
  // A detail with no wording of its own (an ID token's alg and kid) is data.
  return { label: worded, detail: detail ? intl.formatMessage(detail) : step.detail }
}

const HINTS = defineMessages({
  missingStateOrCode: {
    id: 'admin.settings.workspace.ssoTestWords.hint.missingStateOrCode',
    defaultMessage:
      'The IdP redirect did not include a state or code parameter. Check that your authorization-code grant is enabled on the IdP application.',
  },
  stateMismatch: {
    id: 'admin.settings.workspace.ssoTestWords.hint.stateMismatch',
    defaultMessage:
      'State mismatch. Possible CSRF, replay, or expired test session. Start the test again.',
  },
  discoveryUnsafe: {
    id: 'admin.settings.workspace.ssoTestWords.hint.discoveryUnsafe',
    defaultMessage: 'Discovery URL ({url}) is not safe to fetch ({reason}). Use a public IdP URL.',
  },
  discoveryUnreachable: {
    id: 'admin.settings.workspace.ssoTestWords.hint.discoveryUnreachable',
    defaultMessage:
      'Discovery URL could not be reached{hasDetail, select, yes {: {detail}} other {: network error}}. Check the URL, your DNS/firewall, and IdP availability.',
  },
  discoveryStatus: {
    id: 'admin.settings.workspace.ssoTestWords.hint.discoveryStatus',
    defaultMessage: 'Discovery URL returned {status}. Check the URL and IdP availability.',
  },
  discoveryNotJson: {
    id: 'admin.settings.workspace.ssoTestWords.hint.discoveryNotJson',
    defaultMessage:
      'Discovery URL returned non-JSON response{hasDetail, select, yes {: {detail}} other {: parse error}}. Check that the URL points at a valid OIDC discovery document.',
  },
  noTokenEndpoint: {
    id: 'admin.settings.workspace.ssoTestWords.hint.noTokenEndpoint',
    defaultMessage: 'Provider has no discovery URL and is missing a token endpoint.',
  },
  tokenUnsafe: {
    id: 'admin.settings.workspace.ssoTestWords.hint.tokenUnsafe',
    defaultMessage:
      "The IdP's token endpoint ({url}) is not safe to fetch ({reason}). The discovery document may be misconfigured or hostile.",
  },
  tokenUnreachable: {
    id: 'admin.settings.workspace.ssoTestWords.hint.tokenUnreachable',
    defaultMessage:
      'Token endpoint could not be reached{hasDetail, select, yes {: {detail}} other {: network error}}.',
  },
  tokenNotJson: {
    id: 'admin.settings.workspace.ssoTestWords.hint.tokenNotJson',
    defaultMessage:
      'Token endpoint returned non-JSON success response{hasDetail, select, yes {: {detail}} other {: parse error}}. The IdP responded 2xx but the body could not be parsed as JSON.',
  },
  idTokenMalformed: {
    id: 'admin.settings.workspace.ssoTestWords.hint.idTokenMalformed',
    defaultMessage:
      'ID token is not a well-formed JWT (cannot decode header){hasDetail, select, yes {: {detail}} other {: decode error}}. The IdP returned an id_token that is not a valid compact JWS.',
  },
  noJwks: {
    id: 'admin.settings.workspace.ssoTestWords.hint.noJwks',
    defaultMessage:
      'An ID token was returned but this provider has no JWKS URI / issuer to verify it against.',
  },
  jwksStatus: {
    id: 'admin.settings.workspace.ssoTestWords.hint.jwksStatus',
    defaultMessage:
      "JWKS endpoint returned {status}. The IdP's jwks_uri must serve the signing key set.",
  },
  jwksUnsafe: {
    id: 'admin.settings.workspace.ssoTestWords.hint.jwksUnsafe',
    defaultMessage:
      "The IdP's JWKS URI ({url}) is not safe to fetch ({reason}). The discovery document may be misconfigured or hostile.",
  },
  signatureFailed: {
    id: 'admin.settings.workspace.ssoTestWords.hint.signatureFailed',
    defaultMessage:
      "ID token signature verification failed{hasDetail, select, yes {: {detail}} other {: unknown error}}. Likely causes: JWKS rotation, wrong issuer, or 'aud' claim does not include your client_id.",
  },
  nonceMismatch: {
    id: 'admin.settings.workspace.ssoTestWords.hint.nonceMismatch',
    defaultMessage: 'Nonce mismatch in ID token. Possible replay attack or IdP not honoring nonce.',
  },
  subjectMismatch: {
    id: 'admin.settings.workspace.ssoTestWords.hint.subjectMismatch',
    defaultMessage:
      "Your IdP's userinfo endpoint reported a different 'sub' than its ID token. OIDC requires these to match, and mixing them could attach the wrong account, so sign-in is refused.",
  },
  noAccountId: {
    id: 'admin.settings.workspace.ssoTestWords.hint.noAccountId',
    defaultMessage:
      "Couldn't resolve an account identifier. The IdP must return a stable subject in the ID token, userinfo, or (when configured) the access token.",
  },
  missingEmail: {
    id: 'admin.settings.workspace.ssoTestWords.hint.missingEmail',
    defaultMessage:
      "No email address was released, in the ID token or from the userinfo endpoint. Either configure your IdP's claim mapper to release it, or, if this provider has no email addresses to give, enable the placeholder-address option on the provider.",
  },
} satisfies Record<Exclude<SsoTestHintCode, 'authorize' | 'token'>, MessageDescriptor>)

/** What a provider's authorize error means, by its OAuth error code. */
const AUTHORIZE_ERRORS: Record<string, MessageDescriptor> = defineMessages({
  invalid_request: {
    id: 'admin.settings.workspace.ssoTestWords.authorize.invalidRequest',
    defaultMessage:
      "Most often this is a redirect_uri mismatch. The redirect URI in the IdP's allowed-redirect list must match exactly, including the trailing slash and path.",
  },
  unauthorized_client: {
    id: 'admin.settings.workspace.ssoTestWords.authorize.unauthorizedClient',
    defaultMessage:
      'Your IdP application is not authorized to use the authorization_code grant. Enable it in the IdP application settings.',
  },
  access_denied: {
    id: 'admin.settings.workspace.ssoTestWords.authorize.accessDenied',
    defaultMessage:
      'The IdP refused the request. Either the user clicked Deny, or an IdP policy (geo, MFA, device) blocked sign-in.',
  },
  unsupported_response_type: {
    id: 'admin.settings.workspace.ssoTestWords.authorize.unsupportedResponseType',
    defaultMessage:
      'The IdP rejected response_type=code. Enable authorization code flow on the IdP application.',
  },
  invalid_scope: {
    id: 'admin.settings.workspace.ssoTestWords.authorize.invalidScope',
    defaultMessage:
      "Your IdP rejected at least one of the scopes requested{hasScopes, select, yes { ({scopes})} other {}}. Either add the missing scope to the IdP application's allowed scopes, or edit Scopes on this provider to match what it supports. Its discovery document lists them under scopes_supported.",
  },
  server_error: {
    id: 'admin.settings.workspace.ssoTestWords.authorize.serverError',
    defaultMessage:
      "The IdP reported an internal or configuration error. Retry the test; if persistent, check your IdP's status page.",
  },
  temporarily_unavailable: {
    id: 'admin.settings.workspace.ssoTestWords.authorize.temporarilyUnavailable',
    defaultMessage: 'The IdP is temporarily refusing requests. Retry in a minute.',
  },
  unknown: {
    id: 'admin.settings.workspace.ssoTestWords.authorize.unknown',
    defaultMessage: 'Unrecognized authorize error from IdP: {error}.',
  },
  prompt: {
    id: 'admin.settings.workspace.ssoTestWords.authorize.prompt',
    defaultMessage:
      'This request also sent prompt={prompt}. Some providers answer a prompt they do not implement with exactly this error and name nothing. If the failure persists, set this provider\'s sign-in prompt to "Don\'t send a prompt".',
  },
})

/** What a provider's token error means, by its OAuth error code. */
const TOKEN_ERRORS: Record<string, MessageDescriptor> = defineMessages({
  invalid_grant: {
    id: 'admin.settings.workspace.ssoTestWords.token.invalidGrant',
    defaultMessage:
      'Authorization code rejected.{hasDescription, select, yes { ({description})} other {}} Common causes: PKCE code_verifier mismatch (your IdP may not support PKCE for confidential clients, so check IdP settings), authorization code already used, code expired (>10 min between authorize and callback), or redirect_uri differs between authorize and token requests.',
  },
  invalid_client: {
    id: 'admin.settings.workspace.ssoTestWords.token.invalidClient',
    defaultMessage:
      "Client authentication failed.{hasDescription, select, yes { ({description})} other {}} Either the client_secret is wrong, or the IdP expects a different client authentication method (basic auth vs POST body vs JWT). Re-paste the secret and check the IdP's 'Token Endpoint Authentication Method' setting.",
  },
  invalid_request: {
    id: 'admin.settings.workspace.ssoTestWords.token.invalidRequest',
    defaultMessage:
      'Malformed token request.{hasDescription, select, yes { ({description})} other {}} If the test sign-in is the only path producing this, file a bug. Otherwise check that your redirect_uri exactly matches the value used at authorize time.',
  },
  unauthorized_client: {
    id: 'admin.settings.workspace.ssoTestWords.token.unauthorizedClient',
    defaultMessage:
      'The client is not authorized to use authorization_code.{hasDescription, select, yes { ({description})} other {}} Enable that grant type on the IdP application.',
  },
  unsupported_grant_type: {
    id: 'admin.settings.workspace.ssoTestWords.token.unsupportedGrantType',
    defaultMessage:
      "The IdP does not support authorization_code grant.{hasDescription, select, yes { ({description})} other {}} This is unusual for OIDC providers; verify you're configured for OIDC, not pure OAuth.",
  },
  unknown: {
    id: 'admin.settings.workspace.ssoTestWords.token.unknown',
    defaultMessage:
      'Unrecognized token error from IdP ({error}, HTTP {status}).{hasDescription, select, yes { ({description})} other {}}',
  },
  status: {
    id: 'admin.settings.workspace.ssoTestWords.token.status',
    defaultMessage:
      "Token endpoint returned HTTP {status}.{hasDescription, select, yes { ({description})} other {}} Check the IdP application's logs for details.",
  },
})

function text(values: SsoTestValues, key: string): string {
  const value = values[key]
  return value === undefined ? '' : String(value)
}

function authorizeHint(intl: IntlShape, values: SsoTestValues): string {
  const error = text(values, 'error')
  const description = text(values, 'description')
  const prompt = text(values, 'prompt')
  const scopes = text(values, 'scopes')
  const known =
    error === 'invalid_configuration'
      ? AUTHORIZE_ERRORS.server_error
      : (AUTHORIZE_ERRORS[error as keyof typeof AUTHORIZE_ERRORS] as MessageDescriptor | undefined)
  if (!known || error === 'unknown' || error === 'prompt') {
    const unknown = intl.formatMessage(AUTHORIZE_ERRORS.unknown, { error })
    return description ? `${unknown} ${description}` : unknown
  }
  const parts = [
    description,
    intl.formatMessage(known, { hasScopes: scopes ? 'yes' : 'no', scopes }),
  ]
  if (prompt && known === AUTHORIZE_ERRORS.server_error) {
    parts.push(intl.formatMessage(AUTHORIZE_ERRORS.prompt, { prompt }))
  }
  return parts.filter(Boolean).join(' ')
}

function tokenHint(intl: IntlShape, values: SsoTestValues): string {
  const error = text(values, 'error')
  const description = text(values, 'description')
  const words = {
    error,
    status: text(values, 'status'),
    description,
    hasDescription: description ? 'yes' : 'no',
  }
  const known =
    error === 'unknown' || error === 'status'
      ? undefined
      : (TOKEN_ERRORS[error as keyof typeof TOKEN_ERRORS] as MessageDescriptor | undefined)
  if (known) return intl.formatMessage(known, words)
  return intl.formatMessage(error ? TOKEN_ERRORS.unknown : TOKEN_ERRORS.status, words)
}

/** Why a test stopped, in the teammate's language; the server's English when it sent no code. */
export function hintText(
  intl: IntlShape,
  result: { hint: string; hintCode?: SsoTestHintCode; hintValues?: SsoTestValues }
): string {
  const code = result.hintCode
  if (!code) return result.hint
  const values = result.hintValues ?? {}
  if (code === 'authorize') return authorizeHint(intl, values)
  if (code === 'token') return tokenHint(intl, values)
  const words = HINTS[code] as MessageDescriptor | undefined
  if (!words) return result.hint
  const detail = text(values, 'detail')
  return intl.formatMessage(words, { ...values, detail, hasDetail: detail ? 'yes' : 'no' })
}
