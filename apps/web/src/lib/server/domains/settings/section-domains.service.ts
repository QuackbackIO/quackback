/**
 * The hostname each portal section is served at (help.acme.com for the help
 * center), kept in `portalConfig.sectionDomains`.
 *
 * On Cloud a section's hostname must be one of the workspace's custom domains,
 * and it is verified while that domain is ready. On a self-hosted server any
 * public name may be given, and it is verified once DNS resolves and this
 * server answers on it, then checked again daily (`section-domains-watch.ts`).
 * A later check that cannot reach it while the workspace's verification
 * record still covers it only warns (`section-domain-check.ts`).
 * Either way the section choice is kept here; the
 * control plane only knows the hostname routes to the workspace.
 *
 * Refusals are returned as values so the settings page can show them.
 */
import { db, settings } from '@/lib/server/db'
import { getBaseUrl } from '@/lib/server/config'
import { logger } from '@/lib/server/logger'
import { normalizeDomain } from '@/lib/server/auth/normalize-domain'
import {
  hostingOf,
  readyOnCloud,
  routableSectionDomains,
  type Hosting,
} from './section-domains.hosting'
import {
  getHelpCenterConfig,
  getPortalConfig,
  getWorkspaceSettings,
  updateHelpCenterConfig,
  updatePortalConfig,
} from './settings.service'
import { parsePortalConfig, writeLockedSettings, type SettingsFreshness } from './settings.helpers'
import { parseHelpCenterConfig } from './settings.languages'
import {
  effectiveSectionDomains,
  helpDomainConfig,
  hostOfOrigin,
  normalizeHost,
  sectionOfHost,
  storedSectionDomains,
  withoutPrimaryHost,
  type SectionDomain,
  type SectionDomainMap,
  type SectionDomainReachWarning,
} from '@/lib/shared/section-domains'
import type { SectionDomainRefusalCode } from '@/lib/shared/section-domains'
import type { PortalSection } from '@/lib/shared/custom-domains'
import type { HelpCenterDomainStatus } from '@/lib/server/domains/domain-proof/reachability-probe'

const log = logger.child({ component: 'section-domains' })

export type { SectionDomainRefusalCode }

export interface SectionDomainRefusal {
  ok: false
  code: SectionDomainRefusalCode
  message: string
}

export type SetSectionDomainResult =
  { ok: true; sectionDomains: SectionDomainMap } | SectionDomainRefusal

export type VerifySectionDomainResult =
  | { ok: true; sectionDomains: SectionDomainMap; status: HelpCenterDomainStatus | null }
  | SectionDomainRefusal

function refuse(code: SectionDomainRefusalCode, message: string): SectionDomainRefusal {
  return { ok: false, code, message }
}

/**
 * The map as stored, or the help center's own domain before the map was first
 * written. Only for a write to start from: it keeps an entry that names the
 * primary domain, which every reader leaves out (`getSectionDomains`), so an
 * unrelated change never drops it.
 */
export async function readStoredSectionDomains(
  freshness: SettingsFreshness = 'cached'
): Promise<SectionDomainMap> {
  const [portalConfig, helpCenterConfig] = await Promise.all([
    getPortalConfig(freshness),
    getHelpCenterConfig(freshness),
  ])
  return storedSectionDomains({
    sectionDomains: portalConfig.sectionDomains,
    legacyHelpDomain: helpCenterConfig.domain,
  })
}

/** The primary domain's host now: the one routing sends the primary domain's paths to. */
function currentPrimaryHost(): string | null {
  return hostOfOrigin(getBaseUrl())
}

/** The map as every reader takes it: without a hostname that is the primary domain. */
export async function getSectionDomains(
  freshness: SettingsFreshness = 'cached'
): Promise<SectionDomainMap> {
  return withoutPrimaryHost(await readStoredSectionDomains(freshness), currentPrimaryHost())
}

/** What the Custom domains tab shows: each section's hostname as visitors are routed, and the primary domain. */
export interface SectionDomainsView {
  /**
   * The map as routing reads it: on Cloud a hostname whose custom domain is
   * not ready shows unverified, and on a self-hosted server so does a kept
   * verification past its grace (still marked `unconfirmedSince`).
   */
  sectionDomains: SectionDomainMap
  /** The host every section without its own is served at. */
  primaryHost: string | null
}

/** Read from the workspace settings the request already holds, so the page adds no query. */
export async function getSectionDomainsView(): Promise<SectionDomainsView> {
  const workspace = await getWorkspaceSettings()
  const hosting = hostingOf(
    (workspace?.settings as { cloud?: unknown; cloudIdentity?: unknown } | undefined) ?? null
  )
  const map = effectiveSectionDomains({
    sectionDomains: workspace?.portalConfig?.sectionDomains,
    legacyHelpDomain: workspace?.helpCenterConfig?.domain,
    primaryHost: currentPrimaryHost(),
  })
  return { sectionDomains: routableSectionDomains(map, hosting), primaryHost: primaryHost(hosting) }
}

/** Where the workspace is hosted, read fresh from its settings row. */
export async function readHosting(): Promise<Hosting> {
  return (await readHostingIfSetUp()) ?? hostingOf(null)
}

/** As `readHosting`, or null before the workspace is set up and has no settings row. */
export async function readHostingIfSetUp(): Promise<Hosting | null> {
  const [row] = await db
    .select({ cloud: settings.cloud, cloudIdentity: settings.cloudIdentity })
    .from(settings)
    .limit(1)
  return row ? hostingOf(row) : null
}

/** Whether two entries say the same thing. */
export function sameSectionDomain(a: SectionDomain | undefined, b: SectionDomain): boolean {
  return (
    !!a &&
    a.hostname === b.hostname &&
    a.verifiedAt === b.verifiedAt &&
    (a.unconfirmedSince ?? null) === (b.unconfirmedSince ?? null) &&
    (a.unconfirmedReason ?? null) === (b.unconfirmedReason ?? null) &&
    (a.missedAt ?? null) === (b.missedAt ?? null) &&
    (a.reachWarning?.reason ?? null) === (b.reachWarning?.reason ?? null) &&
    (a.reachWarning?.since ?? null) === (b.reachWarning?.since ?? null)
  )
}

/**
 * Change the locked map, or return null to skip a stale check or refused edit.
 * Keep the legacy help center domain in the same transaction for rollbacks.
 */
export async function writeSectionDomains<T extends SectionDomainMap | null>(
  hosting: Hosting,
  change: (current: SectionDomainMap) => T
): Promise<T> {
  return writeLockedSettings({}, async (tx, row) => {
    const current = storedSectionDomains({
      sectionDomains: parsePortalConfig(row.portalConfig).sectionDomains,
      legacyHelpDomain: parseHelpCenterConfig(row).domain,
    })
    const next = change(current)
    if (next) {
      const options = { executor: tx }
      await updatePortalConfig({ sectionDomains: next }, options)
      if (!hosting.cloud) await updateHelpCenterConfig({ domain: helpDomainConfig(next) }, options)
    }
    return next
  })
}

function primaryHost(hosting: Hosting): string | null {
  const origin = hosting.projection?.canonicalOrigin ?? getBaseUrl()
  try {
    return normalizeHost(new URL(origin).host)
  } catch {
    return null
  }
}

/** Set (or, with null, clear) one section's hostname. */
export async function setSectionDomain(
  section: PortalSection,
  hostnameInput: string | null
): Promise<SetSectionDomainResult> {
  const hosting = await readHosting()

  if (hostnameInput === null || hostnameInput.trim() === '') {
    // Clearing is always allowed, so a downgraded workspace is never stuck.
    const next = await writeSectionDomains(hosting, (current) => {
      const map = { ...current }
      delete map[section]
      return map
    })
    log.info({ section }, 'section domain cleared')
    return { ok: true, sectionDomains: withoutPrimaryHost(next, currentPrimaryHost()) }
  }

  const hostname = normalizeDomain(hostnameInput)
  if (!hostname) {
    return refuse('SECTION_DOMAIN_INVALID', 'Enter a domain name, such as help.acme.com.')
  }
  if (hostname === primaryHost(hosting) || hostname === currentPrimaryHost()) {
    return refuse('SECTION_DOMAIN_PRIMARY', `${hostname} is the primary domain.`)
  }

  let verifiedAt: string | null = null
  if (hosting.cloud) {
    if (!hosting.projection) {
      return refuse(
        'SECTION_DOMAIN_CLOUD_UNAVAILABLE',
        'Custom domains cannot be read right now. Try again shortly.'
      )
    }
    const { hasEntitlement } = await import('./cloud/entitlements')
    if (!(await hasEntitlement('customDomain'))) {
      return refuse('SECTION_DOMAIN_NOT_ENTITLED', 'Your plan does not include custom domains.')
    }
    const domain = hosting.projection.customDomains.find((d) => d.hostname === hostname)
    if (domain?.isPrimary) {
      return refuse('SECTION_DOMAIN_PRIMARY', `${hostname} is the primary domain.`)
    }
    if (!domain) {
      return refuse('SECTION_DOMAIN_NOT_CUSTOM', `Add ${hostname} as a custom domain first.`)
    }
    verifiedAt = domain.readiness === 'ready' ? new Date().toISOString() : null
  }

  const next = await writeSectionDomains(hosting, (current) => {
    const owner = sectionOfHost(hostname, current)
    if (owner && owner !== section) return null
    const stored = current[section]
    if (!hosting.cloud && stored?.hostname === hostname) {
      verifiedAt = stored.verifiedAt
      // Saving again is no check: a failed one stays on record.
      return current
    }
    return { ...current, [section]: { hostname, verifiedAt } }
  })
  if (!next) {
    return refuse('SECTION_DOMAIN_TAKEN', `${hostname} is already used for another section.`)
  }
  log.info({ section, hostname, verified: verifiedAt !== null }, 'section domain set')
  // The same domain on Settings > Domains; never a reason to report this write as failed.
  const { ensureDomainForCustomDomain } =
    await import('@/lib/server/domains/domain-proof/ensure-domain')
  await ensureDomainForCustomDomain(hostname)
  return { ok: true, sectionDomains: withoutPrimaryHost(next, currentPrimaryHost()) }
}

/**
 * Check one section's hostname again and keep the result.
 *
 * On a self-hosted server a hostname already verified keeps its verification
 * when the check could not tell that it stopped being this workspace's
 * (`section-domain-check.ts`): a lookup that went unanswered, or a server that
 * cannot reach itself through a hostname the workspace's verification record
 * still covers. Either leaves a warning on the Custom domains card, never a
 * grace. A check that says the hostname has no address, that something else
 * answers there, or that the record is gone marks it (`unconfirmedSince`):
 * sign-in stops there at once, routing keeps the grace, and the daily run
 * takes the verification away if it still fails once the grace is over.
 * A hostname never verified is verified only by a check that reaches it.
 */
export async function verifySectionDomain(
  section: PortalSection
): Promise<VerifySectionDomainResult> {
  const hosting = await readHosting()
  const current = await readStoredSectionDomains('fresh')
  // A hostname that is the primary domain is not a section's to verify.
  const entry = withoutPrimaryHost(current, currentPrimaryHost())[section]
  if (!entry) return refuse('SECTION_DOMAIN_NOT_SET', 'Set a domain before verifying it.')

  // A person's check stands in for the daily run's: its first miss is forgotten.
  const {
    unconfirmedSince: _previous,
    unconfirmedReason: previousReason,
    missedAt: _missed,
    reachWarning: previousWarning,
    ...rest
  } = entry
  let checked: SectionDomain
  let status: HelpCenterDomainStatus | null = null
  if (hosting.cloud) {
    const ready = readyOnCloud(hosting.projection, entry.hostname)
    checked = { ...rest, verifiedAt: ready ? (entry.verifiedAt ?? new Date().toISOString()) : null }
  } else {
    const { probeCustomDomain } =
      await import('@/lib/server/domains/domain-proof/reachability-probe')
    const { judgeSectionDomainProbe } = await import('./section-domain-check')
    // A hairpin install, which cannot reach itself through the hostname, is
    // verified by the hostname resolving to the primary domain's address.
    const probe = await probeCustomDomain(entry.hostname, { primaryOrigin: getBaseUrl() })
    status = probe.status
    const judged = await judgeSectionDomainProbe(entry.hostname, probe)
    const warning = (reason: SectionDomainReachWarning['reason']): SectionDomainReachWarning => ({
      reason,
      since: previousWarning?.reason === reason ? previousWarning.since : new Date().toISOString(),
    })
    if (judged === 'reaches') {
      checked = { ...rest, verifiedAt: new Date().toISOString() }
    } else if (!entry.verifiedAt) {
      checked = { ...rest, verifiedAt: null }
    } else if (judged === 'failed-dns' || judged === 'failed-record') {
      // One check never takes a verified hostname down: it is marked, so sign-in
      // stops there at once (it may be someone else's now) while routing keeps
      // the grace, and the daily run ends it if it still fails then.
      checked = {
        ...rest,
        unconfirmedSince: entry.unconfirmedSince ?? new Date().toISOString(),
        unconfirmedReason: entry.unconfirmedSince
          ? (previousReason ?? 'dns')
          : judged === 'failed-record'
            ? 'record'
            : 'dns',
      }
    } else if (judged === 'unreachable') {
      // The verification record says the hostname is still ours: a mark ends too.
      checked = { ...rest, reachWarning: warning('unreachable') }
    } else {
      // Unanswered, or no record to say either way: a mark and its grace stay
      // as they were; otherwise a warning, and no grace.
      const reason = judged === 'unverified' ? 'unverified' : 'dns'
      checked = entry.unconfirmedSince ? entry : { ...rest, reachWarning: warning(reason) }
    }
    log.info(
      {
        section,
        hostname: entry.hostname,
        status,
        dns: probe.dns,
        instance: probe.instance,
        judged,
      },
      'section domain verify check'
    )
  }

  const next = await writeSectionDomains(hosting, (stored) => {
    if (stored[section]?.hostname !== entry.hostname) return null
    // A check saved since this one started wins.
    return sameSectionDomain(stored[section], entry) ? { ...stored, [section]: checked } : stored
  })
  if (!next) return refuse('SECTION_DOMAIN_NOT_SET', 'That domain is no longer set.')
  return { ok: true, sectionDomains: withoutPrimaryHost(next, currentPrimaryHost()), status }
}
