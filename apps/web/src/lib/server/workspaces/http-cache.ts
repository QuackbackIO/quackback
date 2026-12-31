/**
 * Cache headers for responses whose body depends on which workspace asked.
 *
 * Under pooled tenancy the `Host` header chooses the database, so these
 * responses are per-workspace content on a URL path that every workspace
 * shares. `/api/widget/config.json` is the same path for all of them and
 * returns a different body for each.
 *
 * A browser cache keys on the full URL, authority included, so it is safe to
 * let browsers keep these for a while. A shared cache does not have to: cache
 * keys are configurable, host-agnostic keys are a common default for
 * single-origin sites, and when several workspace hostnames reach one origin
 * through a proxy, a cache in between may see only the origin's own hostname.
 * Any of those would serve workspace A's branding, widget configuration or
 * sitemap to workspace B, with nothing erroring and nothing in the logs.
 *
 * So these responses are `private`: browsers cache them, shared caches must
 * not. `Vary: Host` stays as well, as the declaration that the body depends on
 * the authority, for any cache that ignores `private`.
 *
 * Deliberately one helper rather than a literal at each call site: the guard in
 * `__tests__/host-vary.test.ts` scans the route tree for cacheable responses
 * that do not vary on Host, and a scanner is only as good as the consistency
 * of what it scans.
 */

/**
 * `Cache-Control: private, max-age=<maxAge>` plus a `Vary` that includes `Host`.
 *
 * @param maxAge seconds
 * @param alsoVaryOn additional `Vary` values (`Accept-Encoding`, …)
 */
export function privateWorkspaceCacheHeaders(
  maxAge: number,
  ...alsoVaryOn: string[]
): { 'Cache-Control': string; Vary: string } {
  return {
    'Cache-Control': `private, max-age=${maxAge}`,
    Vary: ['Host', ...alsoVaryOn].join(', '),
  }
}
