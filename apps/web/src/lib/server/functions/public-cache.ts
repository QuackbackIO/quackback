import { createServerFn } from '@tanstack/react-start'
import { getRequestHeaders, setResponseHeader } from '@tanstack/react-start/server'

/**
 * Shared-cache policy for public responses served to anonymous visitors.
 * A CDN in front revalidates after a minute, serves the previous copy while
 * it refetches, and keeps serving the last good copy for a day while the
 * origin is down or erroring, so public pages outlive an outage.
 */
export const PUBLIC_CACHE_CONTROL =
  'public, s-maxage=60, stale-while-revalidate=600, stale-if-error=86400'

/**
 * Whether a request carries no credentials, so its response is the same for
 * every anonymous visitor and may sit in a shared cache. Identity comes from a
 * cookie session or a Bearer token, so either one keeps the response private.
 */
export function isAnonymousRequest(headers: Headers): boolean {
  return !headers.get('cookie') && !headers.get('authorization')
}

/**
 * Mark a public document response as shared-cacheable when the request
 * carries no credentials (anonymous visitors and crawlers). Credentialed
 * requests stay uncached so personalized SSR is never served from a shared
 * cache; the root bootstrap already emits the matching `Vary` set
 * (Cookie, Accept-Language, Sec-CH-Prefers-Color-Scheme, Host).
 *
 * Call from a route loader under an SSR-only guard, mirroring
 * setPortalFrameHeaders:
 *
 *   if (typeof window === 'undefined') await setPublicDocumentCacheHeaders()
 */
export const setPublicDocumentCacheHeaders = createServerFn({ method: 'GET' }).handler(async () => {
  if (!isAnonymousRequest(getRequestHeaders())) return
  setResponseHeader('Cache-Control', PUBLIC_CACHE_CONTROL)
})
