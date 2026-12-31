/**
 * The security headers every response carries unless its route set its own.
 *
 * Applied once, by the server entry (finish-response.ts), to the framework's
 * final response. A header a route already set is left alone: a download's
 * content policy, the widget's framing rule and a sign-in leg's
 * `Referrer-Policy: no-referrer` all win over the defaults here.
 *
 *  - `X-Content-Type-Options` and `Referrer-Policy` go on every response.
 *  - `Strict-Transport-Security` only when BASE_URL is https. It names no
 *    subdomains and asks for no preload: other hosts on the same domain may
 *    not be served over https.
 *  - An HTML page may be framed by its own origin only, except the pages made
 *    to be embedded elsewhere (FRAMED_PATHS), which set their own rule.
 */
import { config } from '@/lib/server/config'

export const REFERRER_POLICY = 'strict-origin-when-cross-origin'

/**
 * One day. The header binds the hostname on every port, so a short lifetime
 * keeps a mistaken https BASE_URL recoverable.
 */
export const STRICT_TRANSPORT_SECURITY = 'max-age=86400'

export const SELF_FRAMING_POLICY = "frame-ancestors 'self'"

/**
 * Pages made to be framed by other sites: the widget's frame and the apps
 * embedded in other products. They set their own framing rule, and a second
 * policy here would narrow it to this origin.
 */
const FRAMED_PATHS = ['/widget', '/apps']

export function isFramedPath(pathname: string): boolean {
  return FRAMED_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`))
}

export interface SecurityHeaderOptions {
  pathname: string
  /** The response's Content-Type, or null when it has none. */
  contentType: string | null
  /** Whether BASE_URL is https. */
  https: boolean
}

function isHtml(contentType: string | null): boolean {
  return contentType !== null && /^text\/html\b/i.test(contentType.trim())
}

/** The default headers for a response, before any the route set are honoured. */
export function defaultSecurityHeaders(options: SecurityHeaderOptions): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': REFERRER_POLICY,
  }
  if (options.https) headers['Strict-Transport-Security'] = STRICT_TRANSPORT_SECURITY
  if (isHtml(options.contentType) && !isFramedPath(options.pathname)) {
    headers['Content-Security-Policy'] = SELF_FRAMING_POLICY
  }
  return headers
}

/**
 * `response` with each of `defaults` it does not already carry. The headers
 * are set in place; a response whose headers cannot be changed is rebuilt
 * around the same body.
 */
export function withDefaultHeaders(response: Response, defaults: Record<string, string>): Response {
  const missing = Object.entries(defaults).filter(([name]) => !response.headers.has(name))
  if (missing.length === 0) return response
  try {
    for (const [name, value] of missing) response.headers.set(name, value)
    return response
  } catch {
    const headers = new Headers(response.headers)
    for (const [name, value] of missing) headers.set(name, value)
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  }
}

/** Whether BASE_URL is https. False while the configuration cannot be read. */
function baseUrlIsHttps(): boolean {
  try {
    return config.baseUrl.startsWith('https://')
  } catch {
    return false
  }
}

/** `response` with the default security headers for `request`. */
export function withSecurityHeaders(request: Request, response: Response): Response {
  const defaults = defaultSecurityHeaders({
    pathname: new URL(request.url).pathname,
    contentType: response.headers.get('content-type'),
    https: baseUrlIsHttps(),
  })
  return withDefaultHeaders(response, defaults)
}
