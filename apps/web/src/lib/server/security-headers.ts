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
 *  - A document the router rendered carries a report-only content policy
 *    whose script rule names the document's nonce. Report-only: the browser
 *    logs what the policy would refuse and refuses nothing.
 */
import { config, isProduction } from '@/lib/server/config'
import { takeDocumentNonce } from '@/lib/server/document-nonce'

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

export interface DocumentPolicyOptions {
  nonce: string
  /** Origins scripts load from besides this one (the analytics SDK's host). */
  scriptOrigins?: readonly string[]
  /** Origins stored files are read from and uploaded to besides this one. */
  contentOrigins?: readonly string[]
}

/**
 * The content policy for a rendered document. Scripts: this origin, the
 * document's nonce and the configured script origins, never an inline script
 * without the nonce. String evaluation is allowed: the schema validation
 * library compiles its parsers at run time, and so does the document viewer's
 * WebAssembly. Styles may be inline (theme variables, custom CSS). Styles,
 * images, media, fonts, frames and requests may go to any https origin, since
 * content and custom CSS load them from anywhere.
 */
export function documentContentPolicy({
  nonce,
  scriptOrigins = [],
  contentOrigins = [],
}: DocumentPolicyOptions): string {
  const content = contentOrigins.join(' ')
  const directives: [string, string][] = [
    ['default-src', "'self'"],
    ['script-src', ["'self'", `'nonce-${nonce}'`, "'unsafe-eval'", ...scriptOrigins].join(' ')],
    ['style-src', "'self' 'unsafe-inline' https:"],
    ['img-src', `'self' data: blob: https: ${content}`],
    ['media-src', `'self' data: blob: https: ${content}`],
    ['font-src', `'self' data: https: ${content}`],
    ['connect-src', `'self' https: wss: ${content}`],
    ['frame-src', `'self' blob: https: ${content}`],
    ['worker-src', "'self' blob:"],
    ['object-src', "'none'"],
    ['base-uri', "'self'"],
  ]
  return directives.map(([name, value]) => `${name} ${value.trim()}`).join('; ')
}

export interface SecurityHeaderOptions {
  pathname: string
  /** The response's Content-Type, or null when it has none. */
  contentType: string | null
  /** Whether BASE_URL is https. */
  https: boolean
  /** The rendered document's policy, when the response is one. */
  documentPolicy?: DocumentPolicyOptions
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
  if (isHtml(options.contentType)) {
    if (!isFramedPath(options.pathname)) headers['Content-Security-Policy'] = SELF_FRAMING_POLICY
    if (options.documentPolicy) {
      headers['Content-Security-Policy-Report-Only'] = documentContentPolicy(options.documentPolicy)
    }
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

/** The origin of `url`, or null when it is not an http(s) URL. */
function originOf(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.origin : null
  } catch {
    return null
  }
}

function distinct(origins: (string | null)[]): string[] {
  return [...new Set(origins.filter((origin): origin is string => origin !== null))]
}

/**
 * Where the analytics SDK loads its extra scripts from: the configured host
 * and, for a host with a regional assets twin, that twin.
 */
export function analyticsScriptOrigins(host: string | null | undefined): string[] {
  const origin = originOf(host)
  if (!origin) return []
  const twin = /^https:\/\/([a-z]+)\.i\.([a-z0-9.-]+)$/.exec(origin)
  return twin ? [origin, `https://${twin[1]}-assets.i.${twin[2]}`] : [origin]
}

/**
 * Origins the app's own code loads scripts from: the hosted feedback widget on
 * cloud admin pages, and the Zendesk app framework in the Zendesk sidebar. The
 * loaders name them too; a test keeps the two in step.
 */
export const APP_SCRIPT_ORIGINS: readonly string[] = [
  'https://feedback.quackback.io',
  'https://static.zdassets.com',
]

/**
 * The document policy's origins: the ones the app loads scripts from, and the
 * ones read from the environment.
 */
function configuredDocumentPolicy(nonce: string): DocumentPolicyOptions {
  return {
    nonce,
    scriptOrigins: [
      ...APP_SCRIPT_ORIGINS,
      ...analyticsScriptOrigins(config.productAnalytics?.host),
    ],
    contentOrigins: distinct([
      originOf(config.s3Endpoint),
      originOf(config.s3PublicUrl),
      originOf(config.userContentUrl),
    ]),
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

/**
 * `response` with the default security headers for `request`. The report-only
 * document policy is sent by a production build only: a development server
 * injects scripts of its own that carry no nonce.
 */
export function withSecurityHeaders(request: Request, response: Response): Response {
  const nonce = takeDocumentNonce(response)
  const defaults = defaultSecurityHeaders({
    pathname: new URL(request.url).pathname,
    contentType: response.headers.get('content-type'),
    https: baseUrlIsHttps(),
    documentPolicy: nonce && isProduction() ? configuredDocumentPolicy(nonce) : undefined,
  })
  return withDefaultHeaders(response, defaults)
}
