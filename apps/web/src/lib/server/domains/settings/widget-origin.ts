const LOOPBACK_IPV4_RE = /^127(?:\.\d{1,3}){3}$/

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/\.$/, '')
  return (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    LOOPBACK_IPV4_RE.test(normalized) ||
    normalized === '::1' ||
    normalized === '[::1]'
  )
}

function hostnameFromHttpUrl(raw: string, originShaped: boolean): string | null {
  try {
    const url = new URL(raw)
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password)
      return null
    if (originShaped && (url.pathname !== '/' || url.search || url.hash)) return null
    const hostname = url.hostname.toLowerCase().replace(/\.$/, '')
    if (!hostname || hostname.length > 253) return null
    return hostname
  } catch {
    return null
  }
}

function endpointHostname(request: Request): string | null {
  const forwarded = request.headers.get('x-forwarded-host') ?? request.headers.get('host')
  if (forwarded && !forwarded.includes(',')) {
    return hostnameFromHttpUrl(`http://${forwarded.trim()}`, false)
  }
  try {
    return new URL(request.url).hostname.toLowerCase().replace(/\.$/, '') || null
  } catch {
    return null
  }
}

/**
 * Return a normalized external hostname, or null for requests that must not
 * count as installation evidence. Prefers Origin (fetch/XHR). Classic script
 * tags often send no Origin, so Referer is the fallback — path/query/hash on
 * Referer are ignored. Malformed, opaque, same-host, and same-origin preview
 * requests are ignored.
 */
export function externalWidgetOriginHostname(request: Request): string | null {
  if (request.headers.get('sec-fetch-site') === 'same-origin') return null

  const originHeader = request.headers.get('origin')
  const fromOrigin =
    originHeader && originHeader !== 'null' && !originHeader.includes(',')
      ? hostnameFromHttpUrl(originHeader, true)
      : null
  const refererHeader = request.headers.get('referer')
  const hostname =
    fromOrigin ??
    (refererHeader && !refererHeader.includes(',')
      ? hostnameFromHttpUrl(refererHeader, false)
      : null)
  if (!hostname) return null

  const endpoint = endpointHostname(request)
  if (!endpoint || hostname === endpoint) return null
  return hostname
}
