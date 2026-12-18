import {
  ACCESS_DOMAINS,
  API_KEY_SCOPES,
  MCP_AS_SCOPES,
  MCP_FIRST_CONNECT_SCOPES,
  domainAccessLevels,
  expandWriteGrants,
  type DomainAccessLevels,
} from '@/lib/shared/api-key-scopes'

/**
 * Preserved on `/oauth2/authorize` so the consent page can default to what
 * the client actually asked for (MCP first-connect or a step-up union).
 * Better Auth's authorize schema is `.passthrough()`, so this survives
 * signing and is copied onto `/oauth/consent`.
 */
export const CLIENT_REQUESTED_SCOPE_PARAM = 'qb_requested_scope'

/** Identity scopes implicit in signing in — granted, never shown as toggles. */
export const MCP_IDENTITY_SCOPES = ['openid', 'profile', 'email'] as const

export function parseScopeList(raw: string | null | undefined): string[] {
  if (!raw) return []
  return raw.split(/[+\s]+/).filter(Boolean)
}

/** True when `raw` is the whole AS allow-list: what the consent page needs on offer. */
export function isFullAsCatalogue(raw: string): boolean {
  const held = new Set(parseScopeList(raw))
  return held.size === MCP_AS_SCOPES.length && MCP_AS_SCOPES.every((scope) => held.has(scope))
}

/** The AS allow-list, in catalogue order — what consent is allowed to grant. */
export function expandAuthorizeScopes(): string {
  return MCP_AS_SCOPES.join(' ')
}

/**
 * What the client asked for, used only to prefill the page. The authorize
 * route writes it on `qb_requested_scope`. If a consent URL has the full
 * catalogue and no such param, the catalogue reads as a plain connect.
 */
export function clientRequestedFromConsentSearch(params: {
  requested?: string
  scope?: string
}): string[] {
  if (params.requested !== undefined) return parseScopeList(params.requested)
  if (isFullAsCatalogue(params.scope ?? '')) return [...MCP_FIRST_CONNECT_SCOPES]
  return parseScopeList(params.scope)
}

/**
 * The scopes a request named that this server knows, in catalogue order. A
 * scope from elsewhere (some clients send their own) is dropped rather than
 * refused, so the request still goes through.
 */
function knownScopes(raw: string | null | undefined): string[] {
  const asked = new Set(parseScopeList(raw))
  return MCP_AS_SCOPES.filter((scope) => asked.has(scope))
}

/** A request's scopes as a token carries them: a write brings its own read. */
function withImpliedReads(scopes: readonly string[]): string {
  const held = new Set<string>([...scopes, ...expandWriteGrants(scopes)])
  return MCP_AS_SCOPES.filter((scope) => held.has(scope)).join(' ')
}

/**
 * What a request is given when no page can be shown. One that names no
 * capability gets the reads beside whatever else it named: never a write, and
 * a refresh token only if it asked for one.
 */
function silentScope(requested: readonly string[]): string {
  const namesCapability = API_KEY_SCOPES.some((scope) => requested.includes(scope))
  if (namesCapability) return withImpliedReads(requested)
  const held = new Set<string>([...requested, ...MCP_IDENTITY_SCOPES, ...MCP_FIRST_CONNECT_SCOPES])
  return MCP_AS_SCOPES.filter((scope) => held.has(scope)).join(' ')
}

/**
 * True when the consent page would offer this request a write it did not
 * name: a plain connect (see {@link defaultSelectedScopes}) that stops short
 * of every capability. Only the page can give such a client the access it is
 * expected to have, so it is shown each time rather than answering from a
 * stored consent with less than the person chose.
 */
function defaultExceedsRequest(requested: readonly string[]): boolean {
  const named = new Set(requested)
  return defaultSelectedScopes(requested).some(
    (scope) => scope.startsWith('write:') && !named.has(scope)
  )
}

/**
 * Shapes the parameters of one authorize request before Better Auth reads
 * them. Better Auth answers a request without a consent page whenever the
 * person's stored consent covers its `scope`, and refuses any consent grant
 * that was not on the request. So the two cases are kept apart:
 *
 * - The consent page is going to be shown (`prompt` has `consent`: the client
 *   asked, the page's start route sent the request back here, or the request
 *   is a plain connect whose default is wider than it asked). `scope` becomes
 *   the whole allow-list, so the person can grant any of it, and the request
 *   itself is kept on `qb_requested_scope` for the page's defaults.
 * - Anything else goes on with the client's own scope, so an answer without
 *   the page carries what was asked for and no more. `prompt=none` is always
 *   this case: it is never widened, and with no capability named it gets the
 *   reads.
 *
 * Better Auth never sees a request with no `scope`: it would read that as
 * every scope the client is registered for. A repeated `scope` or `prompt`
 * collapses to its first value. `qb_requested_scope` is always written here; a
 * value the client sent is ignored.
 */
export function shapeMcpAuthorizeParams(params: URLSearchParams): void {
  const requested = knownScopes(params.get('scope'))
  const prompt = new Set(parseScopeList(params.get('prompt')))
  params.set(CLIENT_REQUESTED_SCOPE_PARAM, requested.join(' '))

  if (prompt.has('none')) {
    params.set('prompt', [...prompt].join(' '))
    params.set('scope', silentScope(requested))
    return
  }

  if (prompt.has('consent') || defaultExceedsRequest(requested)) {
    prompt.add('consent')
    params.set('prompt', [...prompt].join(' '))
    params.set('scope', expandAuthorizeScopes())
    return
  }

  if (prompt.size > 0) params.set('prompt', [...prompt].join(' '))
  else params.delete('prompt')
  params.set('scope', withImpliedReads(requested))
}

function isFormEncoded(request: Request): boolean {
  return (request.headers.get('content-type') ?? '')
    .toLowerCase()
    .startsWith('application/x-www-form-urlencoded')
}

/**
 * Applies {@link shapeMcpAuthorizeParams} to an `/oauth2/authorize` request:
 * to the query of a GET, and to the form body of a POST, which is where Better
 * Auth reads a POST's parameters from. A POST in any other encoding is handed
 * an empty form, so nothing in it or in its address can stand in for a
 * request. Any other request is returned untouched.
 */
export async function rewriteMcpAuthorizeRequest(request: Request): Promise<Request> {
  const url = new URL(request.url)
  if (!/\/oauth2\/authorize\/*$/.test(url.pathname)) return request

  if (request.method === 'POST') {
    const form = isFormEncoded(request)
    const params = new URLSearchParams(form ? await request.text() : '')
    if (form) shapeMcpAuthorizeParams(params)
    const headers = new Headers(request.headers)
    headers.set('content-type', 'application/x-www-form-urlencoded')
    headers.delete('content-length')
    return new Request(request.url, { method: 'POST', headers, body: params.toString() })
  }

  shapeMcpAuthorizeParams(url.searchParams)
  return new Request(url, request)
}

/** The reads every MCP challenge has asked for since scoped OAuth shipped. */
const MCP_CONNECT_READS = ['read:feedback', 'read:article', 'read:chat'] as const

/**
 * Prefill. A plain MCP connect defaults to full access: most people connecting
 * an assistant want it to act, and a reads-only grant fails on the first write
 * in every client that cannot step up. A plain connect is a request for every
 * capability (today's 401 challenge), for the connect reads (a client holding
 * the older reads-only challenge), or for no capability at all.
 *
 * Anything narrower is a deliberate ask and is not widened to writes: a
 * request that names some writes (a step-up) prefills the reads plus exactly
 * those, and one that names only some reads prefills the reads.
 * `offline_access` is on when the client asked — MCP clients add it
 * themselves; we do not force it.
 */
export function defaultSelectedScopes(clientRequested: readonly string[]): string[] {
  const requested = new Set(clientRequested)
  const capabilities = API_KEY_SCOPES.filter((scope) => requested.has(scope))
  const namesWrite = capabilities.some((scope) => scope.startsWith('write:'))
  const plainConnect =
    !namesWrite &&
    (capabilities.length === 0 || MCP_CONNECT_READS.every((scope) => requested.has(scope)))
  const selected = new Set<string>(plainConnect ? API_KEY_SCOPES : MCP_FIRST_CONNECT_SCOPES)
  for (const scope of capabilities) selected.add(scope)
  if (requested.has('offline_access')) selected.add('offline_access')
  return [...selected]
}

/** The one-click choices on the consent page; `custom` is any other selection. */
export type ConsentPreset = 'full' | 'read' | 'custom'

/** Picker levels for a one-click choice. */
export function consentPresetLevels(preset: Exclude<ConsentPreset, 'custom'>): DomainAccessLevels {
  return domainAccessLevels(
    preset === 'full' ? API_KEY_SCOPES : API_KEY_SCOPES.filter((s) => s.startsWith('read:'))
  )
}

/** Which choice a selection amounts to. */
export function consentPreset(levels: DomainAccessLevels): ConsentPreset {
  for (const preset of ['full', 'read'] as const) {
    const target = consentPresetLevels(preset)
    if (ACCESS_DOMAINS.every((d) => levels[d.domain] === target[d.domain])) return preset
  }
  return 'custom'
}

/** Space-separated grant: identity + the user's toggles, in AS catalogue order. */
export function consentGrantScope(selected: Iterable<string>): string {
  const chosen = new Set<string>([...selected, ...expandWriteGrants(selected)])
  for (const scope of MCP_IDENTITY_SCOPES) chosen.add(scope)
  return MCP_AS_SCOPES.filter((scope) => chosen.has(scope)).join(' ')
}

export function hasCapabilityGrant(selected: Iterable<string>): boolean {
  const chosen = new Set(selected)
  return API_KEY_SCOPES.some((scope) => chosen.has(scope))
}
