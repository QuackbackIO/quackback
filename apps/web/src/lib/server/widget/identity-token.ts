import { createHmac, timingSafeEqual } from 'crypto'

const DEFAULT_WIDGET_TOKEN_TTL_SECONDS = 5 * 60

export interface WidgetIdentityTokenClaims {
  id?: string
  sub?: string
  email: string
  name?: string
  avatarURL?: string
  avatarUrl?: string
  /** Segment slugs the customer wants this user enrolled in. */
  segments?: string[]
}

function encodeBase64Url(value: string): string {
  return Buffer.from(value).toString('base64url')
}

function signHS256JWT(payload: Record<string, unknown>, secret: string): string {
  const header = encodeBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const body = encodeBase64Url(JSON.stringify(payload))
  const signature = createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url')
  return `${header}.${body}.${signature}`
}

export function createWidgetIdentityToken(
  claims: WidgetIdentityTokenClaims,
  secret: string,
  expiresInSeconds = DEFAULT_WIDGET_TOKEN_TTL_SECONDS
): string {
  const now = Math.floor(Date.now() / 1000)
  const subject = claims.sub ?? claims.id ?? claims.email

  return signHS256JWT(
    {
      sub: subject,
      id: claims.id ?? subject,
      email: claims.email,
      ...(claims.name ? { name: claims.name } : {}),
      ...(claims.avatarURL
        ? { avatarURL: claims.avatarURL }
        : claims.avatarUrl
          ? { avatarURL: claims.avatarUrl }
          : {}),
      ...(claims.segments && claims.segments.length > 0 ? { segments: claims.segments } : {}),
      iat: now,
      exp: now + expiresInSeconds,
    },
    secret
  )
}

/** The longest an identity token should stay valid after it is signed. */
export const MAX_WIDGET_TOKEN_LIFETIME_SECONDS = 24 * 60 * 60

/**
 * What a verified token says about when it stops being valid.
 *
 * - `ok`: it carries an `exp` no more than a day ahead.
 * - `missing`: it carries no usable `exp`, so it stays valid until the signing
 *   secret is regenerated.
 * - `too_long`: its `exp` is more than a day ahead. A backend that writes `exp`
 *   in milliseconds lands here.
 */
export type WidgetTokenExpiry = 'ok' | 'missing' | 'too_long'

export interface VerifiedWidgetIdentityToken {
  payload: Record<string, unknown>
  expiry: WidgetTokenExpiry
}

/**
 * `exp` as seconds since the epoch: a positive number, or a string holding
 * one. Anything else is no expiry at all.
 */
function parseExpiry(exp: unknown): number | null {
  const seconds =
    typeof exp === 'number'
      ? exp
      : typeof exp === 'string' && /^\d+(\.\d+)?$/.test(exp.trim())
        ? Number(exp)
        : NaN
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null
}

/**
 * Verify an HS256 identity token against the signing secret. Returns null for
 * a token that is malformed, signed with another secret, or past its `exp`.
 * A token without a usable `exp` still verifies: the caller decides what to do
 * with it from `expiry`.
 */
export function verifyWidgetIdentityToken(
  token: string,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000)
): VerifiedWidgetIdentityToken | null {
  const parts = token.split('.')
  if (parts.length !== 3) return null

  const [headerB64, payloadB64, signatureB64] = parts

  try {
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString())
    if (header.alg !== 'HS256') return null
  } catch {
    return null
  }

  const expected = createHmac('sha256', secret)
    .update(`${headerB64}.${payloadB64}`)
    .digest('base64url')

  const sigBuf = Buffer.from(signatureB64, 'base64url')
  const expBuf = Buffer.from(expected, 'base64url')
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return null
  }

  let payload: unknown
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString())
  } catch {
    return null
  }
  // Signed JSON that is not an object carries no claims to read.
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null
  const claims = payload as Record<string, unknown>

  const exp = parseExpiry(claims.exp)
  if (exp === null) return { payload: claims, expiry: 'missing' }
  if (nowSeconds > exp) return null
  return {
    payload: claims,
    expiry: exp - nowSeconds > MAX_WIDGET_TOKEN_LIFETIME_SECONDS ? 'too_long' : 'ok',
  }
}

/** The claims of a token that verifies, or null. See {@link verifyWidgetIdentityToken}. */
export function verifyHS256JWT(token: string, secret: string): Record<string, unknown> | null {
  return verifyWidgetIdentityToken(token, secret)?.payload ?? null
}
