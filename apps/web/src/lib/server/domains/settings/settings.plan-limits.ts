/**
 * The `settings.plan_limits_state` column: the only reader and writer.
 *
 * The column holds the plan limits state as JSON (its shape is owned by
 * `domains/plan-limits/plan-limits.rules.ts`). These helpers move raw values;
 * the plan-limits domain parses and validates them.
 */
import { db, eq, settings, sql } from '@/lib/server/db'
import type {
  StoredCloudConfig,
  StoredCloudIdentityProjection,
  StoredPlanLimitsState,
} from '@/lib/shared/db-types'
import { configuredBaseUrl } from '@/lib/server/config'
import {
  effectiveSectionDomains,
  hostOfOrigin,
  normalizeHost,
  portalSectionsEnabled,
  PORTAL_SECTIONS,
  routableSectionHost,
  type SectionDomainMap,
} from '@/lib/shared/section-domains'
import { CACHE_KEYS } from '@/lib/server/cache'
import { derivedMemoKey, memoizePerRequest } from '@/lib/server/request-memo'
import { isPortalChatStartEnabled, isWidgetMessengerEnabled } from '@/lib/shared/support-surfaces'
import { parseIdentityProjection } from './cloud/identity-projection'
import { hostingOf, routableSectionDomains } from './section-domains.hosting'
import { customHostnamesOf } from './settings.custom-hostnames'
import {
  deriveFromSettingsCached,
  findSettingsCached,
  invalidateSettingsCache,
  parseJsonConfig,
  parsePortalConfig,
  parseWidgetConfig,
  type SettingsRecord,
} from './settings.helpers'
import { automaticTranslationsOf, supportedLanguagesOf } from './settings.languages'
import { resolveStatusSettings } from './settings.status'
import { assistantDeploymentState } from '@/lib/shared/assistant/deployment'
import {
  DEFAULT_HELP_CENTER_CONFIG,
  DEFAULT_MESSENGER_CONFIG,
  resolveFeatureFlags,
} from './settings.types'

/** What the plan limits state is computed from, off the cached settings row. */
export interface PlanLimitsSources {
  /** The stored state, raw. Null when there is none. */
  planLimitsState: unknown
  tierLimits: string | null
  cloud: StoredCloudConfig | null
  /** Bumped on every accepted billing projection. */
  cloudRevision: number
  /** Bumped on every tier limits write (and other auth config writes). */
  authConfigVersion: number
  cloudIdentity: StoredCloudIdentityProjection | null
  customCss: string | null
  /**
   * Every hostname a portal section names (help.acme.com), verified or not,
   * from the section map every reader uses: never the primary domain.
   */
  sectionHostnames: string[]
  /**
   * Every custom hostname that serves visitors now: a section's host while
   * routing sends visitors there (verified, and the section on), and a ready
   * custom domain that is primary or not parked on a section that is off.
   * Never the primary domain BASE_URL names.
   */
  liveCustomDomains: string[]
  /** AI translation is on: posts, or articles or the changelog with a language to go into. */
  autoTranslate: boolean
  /** The agent is switched on and replying (the turn's own deployment rule). */
  assistantResponds: boolean
  /** A visitor can start a chat the assistant answers: the widget Messages tab or portal chats. */
  visitorChatLive: boolean
}

/** The configured origin, never a paused custom domain's override; '' when there is none. */
function configuredOrigin(): string {
  try {
    return configuredBaseUrl()
  } catch {
    return ''
  }
}

/** The section map every reader uses, from the help center and portal configs. */
function sectionDomainsOf(
  row: Pick<SettingsRecord, 'helpCenterConfig' | 'portalConfig'>,
  primaryHost: string | null
): SectionDomainMap {
  const helpCenter = parseJsonConfig(row.helpCenterConfig, DEFAULT_HELP_CENTER_CONFIG)
  const portal = parsePortalConfig(row.portalConfig)
  return effectiveSectionDomains({
    sectionDomains: portal.sectionDomains,
    legacyHelpDomain: helpCenter.domain,
    primaryHost,
  })
}

/** Every hostname a portal section names, lower-case: never the primary domain. */
function sectionHostnamesIn(sectionDomains: SectionDomainMap): string[] {
  return PORTAL_SECTIONS.flatMap((section) => {
    const hostname = sectionDomains[section]?.hostname
    return hostname ? [hostname.toLowerCase()] : []
  })
}

/** Read once per request; a settings write forgets it with the settings row. */
const SOURCES_MEMO_KEY = derivedMemoKey(CACHE_KEYS.WORKSPACE_SETTINGS, 'plan-limits-sources')

/** The sources off the cached settings row, read once per request. Callers must not change them. */
export function readPlanLimitsSources(): Promise<PlanLimitsSources | null> {
  return memoizePerRequest(SOURCES_MEMO_KEY, loadPlanLimitsSources)
}

async function loadPlanLimitsSources(): Promise<PlanLimitsSources | null> {
  const row = await findSettingsCached()
  if (!row) return null
  const automatic = automaticTranslationsOf(row)
  const portal = parsePortalConfig(row.portalConfig)
  const widget = parseWidgetConfig(row.widgetConfig)
  const flags = resolveFeatureFlags(row.featureFlags)
  const messenger = { ...DEFAULT_MESSENGER_CONFIG, ...(widget.messenger ?? {}) }
  const sectionDomains = sectionDomainsOf(row, hostOfOrigin(configuredOrigin()))
  const sectionOn = portalSectionsEnabled({
    featureFlags: flags,
    statusConfig: resolveStatusSettings(row.metadata),
    portalConfig: portal,
  })
  return {
    planLimitsState: row.planLimitsState ?? null,
    tierLimits: row.tierLimits ?? null,
    cloud: row.cloud ?? null,
    cloudRevision: row.cloudRevision ?? 0,
    authConfigVersion: row.authConfigVersion ?? 0,
    cloudIdentity: row.cloudIdentity ?? null,
    customCss: row.customCss ?? null,
    sectionHostnames: sectionHostnamesIn(sectionDomains),
    liveCustomDomains: liveCustomDomains(
      row.cloudIdentity,
      routableSectionDomains(sectionDomains, hostingOf(row)),
      sectionOn
    ),
    autoTranslate:
      automatic.posts ||
      ((automatic.articles || automatic.changelog) && supportedLanguagesOf(row).extra.length > 0),
    assistantResponds: assistantDeploymentState(messenger.assistant) === 'on',
    visitorChatLive:
      isWidgetMessengerEnabled(flags, widget) || isPortalChatStartEnabled(flags, portal),
  }
}

/** See {@link PlanLimitsSources.liveCustomDomains}. */
function liveCustomDomains(
  cloudIdentity: unknown,
  routable: SectionDomainMap,
  sectionOn: ReturnType<typeof portalSectionsEnabled>
): string[] {
  const live = new Set<string>()
  const parked = new Set<string>()
  for (const section of PORTAL_SECTIONS) {
    const entry = routable[section]
    if (!entry) continue
    const host = routableSectionHost(section, routable, sectionOn)
    if (host) live.add(host)
    else parked.add(normalizeHost(entry.hostname) ?? entry.hostname)
  }
  for (const domain of parseIdentityProjection(cloudIdentity)?.customDomains ?? []) {
    if (domain.readiness !== 'ready') continue
    const host = normalizeHost(domain.hostname) ?? domain.hostname
    if (domain.isPrimary || !parked.has(host)) live.add(host)
  }
  return [...live]
}

const NO_HOSTNAMES: ReadonlySet<string> = new Set()

/**
 * Every custom hostname set up (`customHostnamesOf`), derived once per cached
 * copy of the settings: the cheap check every request makes before anything
 * reads the plan state. Empty before the workspace has a settings row.
 */
export async function readCustomHostnames(): Promise<ReadonlySet<string>> {
  const primaryHost = hostOfOrigin(configuredOrigin())
  const hostnames = await deriveFromSettingsCached(`custom-hostnames:${primaryHost ?? ''}`, (row) =>
    customHostnamesOf(
      row.cloudIdentity ?? null,
      sectionHostnamesIn(sectionDomainsOf(row, primaryHost))
    )
  )
  return hostnames ?? NO_HOSTNAMES
}

/** The stored state straight from the database, for a caller that lost a race. */
export async function readPlanLimitsStateFresh(): Promise<unknown> {
  const [row] = await db.select({ state: settings.planLimitsState }).from(settings).limit(1)
  return row?.state ?? null
}

/**
 * Write `next` only if the column still holds `expected`, so two processes
 * detecting the same drop at once cannot both start a grace and move its
 * dates. Returns whether this write won.
 */
export async function compareAndSetPlanLimitsState(
  expected: unknown,
  next: StoredPlanLimitsState | null
): Promise<boolean> {
  const expectedJson = expected === null || expected === undefined ? null : JSON.stringify(expected)
  const nextValue = next === null ? null : sql`${JSON.stringify(next)}::jsonb`
  const updated = await db
    .update(settings)
    .set({ planLimitsState: nextValue as unknown as StoredPlanLimitsState | null })
    .where(
      expectedJson === null
        ? sql`${settings.planLimitsState} IS NULL`
        : sql`${settings.planLimitsState} = ${expectedJson}::jsonb`
    )
    .returning({ id: settings.id })
  if (updated.length > 0) await invalidateSettingsCache()
  return updated.length > 0
}

/**
 * Change the stored state under the row lock. `change` gets the current raw
 * value and returns the next one, or undefined to leave it as it is.
 */
export async function updatePlanLimitsState(
  change: (current: unknown) => StoredPlanLimitsState | null | undefined
): Promise<boolean> {
  const wrote = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: settings.id, state: settings.planLimitsState })
      .from(settings)
      .limit(1)
      .for('update')
    if (!row) return false
    const next = change(row.state ?? null)
    if (next === undefined) return false
    await tx.update(settings).set({ planLimitsState: next }).where(eq(settings.id, row.id))
    return true
  })
  if (wrote) await invalidateSettingsCache()
  return wrote
}
