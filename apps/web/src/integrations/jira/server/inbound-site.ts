/**
 * Which Jira site a delivery names, compared with the connected one.
 *
 * The bearer token on a delivery proves the sender holds the app secret. It
 * does not say which site sent the event. The payload's `self` links do: each
 * one is a URL on the site the event came from, either on the site's own host
 * or on the API gateway with the site id in the path.
 *
 * Everything here is observation for the logs. Nothing is rejected.
 */

/** Why a delivery could or could not be compared with the connected site. */
export type JiraSiteCheck =
  /** Every site the delivery names is the connected one. */
  | 'match'
  /** The delivery names a site other than the connected one. */
  | 'mismatch'
  /** The connection holds no usable site id, so there is nothing to compare with. */
  | 'skipped'
  /** The delivery names no site, or only in a form the connection cannot be compared with. */
  | 'no_evidence'

export interface JiraSiteObservation {
  check: JiraSiteCheck
  /** The forms in which the delivery named a site. Names only, no values. */
  evidence: Array<'cloud_id' | 'host'>
  /** The first site named that is not the connected one. Set on a mismatch only. */
  deliveredSite?: string
}

/** The value stored when the site lookup fails at connect time. */
const UNKNOWN_CLOUD_ID = 'unknown'

const GATEWAY_HOST = 'api.atlassian.com'
const GATEWAY_SITE_PATH = /^\/ex\/jira\/([^/]+)\//

/** Payload objects whose `self` link is a URL on the sending site. */
const SELF_LINK_HOLDERS = ['issue', 'user', 'comment', 'project'] as const

function hostOf(url: unknown): string | null {
  if (typeof url !== 'string' || !url) return null
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return null
  }
}

function selfLinks(body: string): string[] {
  let payload: unknown
  try {
    payload = JSON.parse(body)
  } catch {
    return []
  }
  if (!payload || typeof payload !== 'object') return []
  const links: string[] = []
  for (const holder of SELF_LINK_HOLDERS) {
    const value = (payload as Record<string, unknown>)[holder]
    if (!value || typeof value !== 'object') continue
    const self = (value as Record<string, unknown>).self
    if (typeof self === 'string' && self) links.push(self)
  }
  return links
}

/**
 * Compare the sites a delivery names with the connected site. Never throws.
 */
export function observeJiraDeliverySite(
  body: string,
  config: Record<string, unknown>
): JiraSiteObservation {
  const cloudIds = new Set<string>()
  const hosts = new Set<string>()
  for (const link of selfLinks(body)) {
    let url: URL
    try {
      url = new URL(link)
    } catch {
      continue
    }
    const host = url.hostname.toLowerCase()
    if (host === GATEWAY_HOST) {
      const siteId = GATEWAY_SITE_PATH.exec(url.pathname)?.[1]
      if (siteId) cloudIds.add(siteId.toLowerCase())
    } else if (host) {
      hosts.add(host)
    }
  }

  const evidence: JiraSiteObservation['evidence'] = []
  if (cloudIds.size > 0) evidence.push('cloud_id')
  if (hosts.size > 0) evidence.push('host')

  const storedCloudId =
    typeof config.cloudId === 'string' && config.cloudId && config.cloudId !== UNKNOWN_CLOUD_ID
      ? config.cloudId.toLowerCase()
      : null
  if (!storedCloudId) return { check: 'skipped', evidence }

  const storedHost = hostOf(config.siteUrl)
  let compared = false

  if (cloudIds.size > 0) {
    compared = true
    for (const id of cloudIds) {
      if (id !== storedCloudId) return { check: 'mismatch', evidence, deliveredSite: id }
    }
  }
  if (hosts.size > 0 && storedHost) {
    compared = true
    for (const host of hosts) {
      if (host !== storedHost) return { check: 'mismatch', evidence, deliveredSite: host }
    }
  }

  return { check: compared ? 'match' : 'no_evidence', evidence }
}

/**
 * The claim names a bearer token carries, sorted. Names only: a claim value can
 * identify a site or a person and has no place in a log line.
 */
export function jwtClaimNames(token: string): string[] {
  const payload = token.split('.')[1]
  if (!payload) return []
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString())
    if (!claims || typeof claims !== 'object' || Array.isArray(claims)) return []
    return Object.keys(claims).sort()
  } catch {
    return []
  }
}
