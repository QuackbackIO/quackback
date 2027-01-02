import { widgetReview } from './widget-review'
import { randomBytes } from 'crypto'
import { db, and, eq, lte, or, isNull, sql, settings, type Transaction } from '@/lib/server/db'
import {
  CURRENT_WIDGET_SDK_VERSION,
  sdkVersionFromWidgetRequest,
} from '@/lib/shared/widget/sdk-version'
import { logger } from '@/lib/server/logger'
import { absolutizeOffHostAssetUrl } from '@/lib/server/storage/asset-url'
import { deleteObject, getPublicUrlOrNull } from '@/lib/server/storage/s3'
import type {
  WidgetConfig,
  WidgetHomeConfig,
  PublicWidgetConfig,
  PublicMessengerConfig,
  UpdateWidgetConfigInput,
  MessengerConfig,
} from './settings.types'
import { DEFAULT_MESSENGER_CONFIG, resolveFeatureFlags } from './settings.types'
import { ConflictError, NotFoundError, ValidationError } from '@/lib/shared/errors'
import type { AssistantConfigAuditActor } from './settings.assistant'
import { storeFirstWidgetSecret } from './widget-token-expiry'
import { recordAuditEventInTransaction } from '@/lib/server/audit/log'
import {
  assistantConfigSchema,
  DEFAULT_ASSISTANT_CONFIG,
  type AssistantIdentity,
} from '@/lib/shared/assistant/config'
import { isWidgetMessengerEnabled } from '@/lib/shared/support-surfaces'

import { logSettingsReadError } from './settings-log'
import { externalWidgetOriginHostname, isLoopbackHostname } from './widget-origin'
import { recordWidgetConfigChange } from './widget-config-audit'
import { readStoredWidgetSecret } from './widget-secret-encryption'

export { externalWidgetOriginHostname, isLoopbackHostname }

const log = logger.child({ component: 'settings-widget' })
export const WIDGET_OBSERVATION_THROTTLE_MS = 15 * 60 * 1000

/**
 * Record external widget installation evidence without touching the workspace
 * settings cache. The conditional update makes first/last-seen behavior and
 * the 15-minute throttle atomic under concurrent public requests.
 */
export async function observeExternalWidgetRequest(
  request: Request,
  now = new Date()
): Promise<boolean> {
  const hostname = externalWidgetOriginHostname(request)
  if (!hostname) return false
  const org = await db.query.settings.findFirst({
    columns: { id: true, widgetInstalledOriginHost: true },
  })
  if (!org) return false

  // Local development / launcher views should count for initial onboarding when no
  // production host is recorded yet, without overwriting an established non-loopback host.
  if (
    isLoopbackHostname(hostname) &&
    org.widgetInstalledOriginHost &&
    !isLoopbackHostname(org.widgetInstalledOriginHost)
  ) {
    return false
  }

  const sdkVersion = sdkVersionFromWidgetRequest(request, CURRENT_WIDGET_SDK_VERSION)
  const staleBefore = new Date(now.getTime() - WIDGET_OBSERVATION_THROTTLE_MS)
  const updated = await db
    .update(settings)
    .set({
      widgetInstalledFirstSeenAt: sql`coalesce(${settings.widgetInstalledFirstSeenAt}, now())`,
      widgetInstalledLastSeenAt: now,
      widgetInstalledOriginHost: hostname,
      widgetInstalledSdkVersion: sdkVersion,
    })
    .where(
      and(
        eq(settings.id, org.id),
        or(
          isNull(settings.widgetInstalledFirstSeenAt),
          isNull(settings.widgetInstalledLastSeenAt),
          lte(settings.widgetInstalledLastSeenAt, staleBefore),
          // A newly reported (or newly missing) version is recorded immediately
          // so the admin "SDK update" hint does not wait out the 15-minute throttle.
          sql`${settings.widgetInstalledSdkVersion} is distinct from ${sdkVersion}`
        )
      )
    )
    .returning({ id: settings.id })
  return updated.length > 0
}

/**
 * Client-safe projection of the Home config: the stored S3 key is swapped for
 * its resolved public URL so clients never see (or depend on) raw keys.
 * The widget iframe may run off this origin, so the hero is absolutized from
 * the immutable system host.
 */
export function publicHomeConfig(home: WidgetHomeConfig | undefined): WidgetHomeConfig | undefined {
  if (!home) return undefined
  const { heroImageKey, ...rest } = home
  const stored = getPublicUrlOrNull(heroImageKey)
  return { ...rest, heroImageUrl: stored ? absolutizeOffHostAssetUrl(stored) : stored }
}

/** Drop agent-only fields (routing) from a messenger config for public
 *  exposure. Allowlist projection: new fields are excluded unless added here.
 *  Office hours are NOT projected here — the widget reads availability from the
 *  presence snapshot (getConversationPresenceFn), which resolves the one canonical
 *  schedule via `@/lib/shared/office-hours`. */
export function publicMessengerConfig(
  messenger: MessengerConfig,
  identity: AssistantIdentity = DEFAULT_ASSISTANT_CONFIG.identity
): PublicMessengerConfig {
  return {
    // Callers override this with the `supportInbox` flag. Stored
    // `messenger.enabled` is ignored at the gate.
    enabled: messenger.enabled,
    welcomeMessage: messenger.welcomeMessage,
    offlineMessage: messenger.offlineMessage,
    teamName: messenger.teamName,
    replyTime: messenger.replyTime,
    // Absent or unknown reads as a preview.
    replyAlerts: ['badge', 'full'].includes(messenger.replyAlerts ?? '')
      ? messenger.replyAlerts
      : 'preview',
    titleAlerts: messenger.titleAlerts === true,
    assistant: messenger.assistant
      ? {
          enabled: messenger.assistant.enabled,
          respond: messenger.assistant.respond,
          name: identity.name,
          avatarUrl: identity.avatarUrl
            ? absolutizeOffHostAssetUrl(identity.avatarUrl)
            : identity.avatarUrl,
        }
      : undefined,
  }
}
import {
  requireSettings,
  type SettingsWriteOptions,
  requireSettingsCached,
  readSettingsRow,
  type SettingsFreshness,
  wrapDbError,
  parseWidgetConfig,
  deepMerge,
  invalidateSettingsCache,
  writeLockedSettings,
} from './settings.helpers'

export async function getWidgetConfig(
  freshness: SettingsFreshness = 'cached'
): Promise<WidgetConfig> {
  try {
    // Public hot paths (sdk.js, identify) read the cached row.
    const org = await readSettingsRow(freshness)
    return parseWidgetConfig(org.widgetConfig)
  } catch (error) {
    logSettingsReadError(log, error, 'get widget config failed')
    wrapDbError('fetch widget config', error)
  }
}

/** With `auditActor`, the changed values are audited in the same transaction. */
export async function updateWidgetConfig(
  input: UpdateWidgetConfigInput,
  options: SettingsWriteOptions & {
    expectedRevision?: string
    auditActor?: AssistantConfigAuditActor
  } = {}
): Promise<WidgetConfig> {
  log.info('update widget config')
  try {
    // Merged into the stored config under the row lock: overlapping saves both land.
    return await writeLockedSettings(options, async (tx, org) => {
      if (options.expectedRevision && options.expectedRevision !== widgetReview(org).revision)
        throw new ConflictError(
          'STALE_REVIEW',
          'The widget or its languages changed. Read its current settings and try again.'
        )
      const incoming = { ...input } as Partial<WidgetConfig>
      if (incoming.messenger && 'routing' in incoming.messenger) {
        const { routing: _routing, ...messenger } = incoming.messenger
        incoming.messenger = messenger
      }
      const stored = parseWidgetConfig(org.widgetConfig)
      const updated = deepMerge(stored, incoming)
      // The translations map replaces wholesale — deepMerge would union locale
      // keys, so a removed locale or a cleared field could never disappear.
      if (input.translations !== undefined) updated.translations = input.translations
      await tx
        .update(settings)
        .set({ widgetConfig: JSON.stringify(updated) })
        .where(eq(settings.id, org.id))
      if (options.auditActor) {
        await recordWidgetConfigChange(
          tx as Transaction,
          org.id,
          stored,
          updated,
          options.auditActor
        )
      }
      return updated
    })
  } catch (error) {
    log.error({ err: error }, 'update widget config failed')
    wrapDbError('update widget config', error)
  }
}

export type WidgetActivationMode = 'messenger' | 'feedback'

export function widgetActivationConfig(
  existing: WidgetConfig,
  mode: WidgetActivationMode,
  publicBoardSlug?: string
): WidgetConfig {
  if (mode === 'feedback' && !publicBoardSlug) {
    throw new ValidationError(
      'PUBLIC_BOARD_REQUIRED',
      'Create a public feedback board before connecting the widget'
    )
  }
  if (mode === 'messenger') {
    return {
      ...existing,
      enabled: true,
      tabs: { ...existing.tabs, messenger: true },
      messenger: {
        ...DEFAULT_MESSENGER_CONFIG,
        ...existing.messenger,
        enabled: true,
      },
    }
  }
  return {
    ...existing,
    enabled: true,
    defaultBoard: publicBoardSlug,
    tabs: { ...existing.tabs, feedback: true },
  }
}

/** Update only the web-widget deployment flags; behavior config is never touched. */
export async function updateWidgetAssistantDeployment(
  input: { enabled: boolean; respond: boolean },
  actor: AssistantConfigAuditActor,
  expected?: { enabled: boolean; respond: boolean }
): Promise<{ enabled: boolean; respond: boolean }> {
  const result = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: settings.id, widgetConfig: settings.widgetConfig })
      .from(settings)
      .limit(1)
      .for('update')
    if (!row) throw new NotFoundError('SETTINGS_NOT_FOUND', 'Settings not found')

    const config = parseWidgetConfig(row.widgetConfig)
    const current = config.messenger?.assistant ?? {}
    if (
      expected &&
      ((current.enabled ?? true) !== expected.enabled ||
        (current.respond ?? true) !== expected.respond)
    ) {
      throw new ConflictError(
        'CONFLICT',
        'The widget deployment changed. Read the current deployment and try again.'
      )
    }
    const messenger = {
      ...(config.messenger ?? DEFAULT_MESSENGER_CONFIG),
      assistant: { enabled: input.enabled, respond: input.respond },
    }
    await tx
      .update(settings)
      .set({ widgetConfig: JSON.stringify({ ...config, messenger }) })
      .where(eq(settings.id, row.id))

    const { headers, ...auditActor } = actor
    await recordAuditEventInTransaction(tx, {
      event: 'assistant.deployment.changed',
      actor: auditActor,
      headers,
      target: { type: 'settings', id: row.id },
      metadata: {
        changedPaths: ['widget.assistant.enabled', 'widget.assistant.respond'],
        transitions: [
          { path: 'widget.assistant.enabled', from: current.enabled ?? true, to: input.enabled },
          { path: 'widget.assistant.respond', from: current.respond ?? true, to: input.respond },
        ],
      },
    })
    return input
  })
  await invalidateSettingsCache()
  return result
}

/**
 * Client-safe widget projection. Shared by `getPublicWidgetConfig` and the
 * workspace-settings payload so the iframe and `/api/widget/config.json`
 * cannot drift.
 */
export function projectPublicWidgetConfig(
  config: WidgetConfig,
  flags: ReturnType<typeof resolveFeatureFlags>,
  identity: AssistantIdentity = DEFAULT_ASSISTANT_CONFIG.identity
): PublicWidgetConfig {
  const tabs = {
    feedback: (config.tabs?.feedback ?? true) && flags.feedback,
    changelog: (config.tabs?.changelog ?? true) && flags.changelog,
    help: (config.tabs?.help ?? false) && flags.helpCenter,
    messenger: (config.tabs?.messenger ?? true) && flags.supportInbox,
    tickets: (config.tabs?.tickets ?? true) && flags.supportTickets,
    home: config.tabs?.home,
  }
  return {
    enabled:
      config.enabled &&
      [tabs.feedback, tabs.changelog, tabs.help, tabs.messenger, tabs.tickets].some(Boolean),
    defaultBoard: config.defaultBoard,
    position: config.position,
    launcherGreeting: config.launcherGreeting,
    launcherLabel: config.launcherLabel,
    tabs,
    // The card above the launcher announces changelog entries, so it never
    // shows without the changelog tab it opens.
    changelog: {
      announceOnLauncher: config.changelog?.announceOnLauncher === true && tabs.changelog,
    },
    // Identify is verified-only (backend-signed ssoToken; GH issue #300).
    hmacRequired: true,
    // Home customisation is client-safe (greeting, hero style, quick links);
    // the stored hero-image key is resolved to a public URL.
    home: publicHomeConfig(config.home),
    // Project only client-safe messenger fields; routing is agent-only.
    // `enabled` mirrors the module flag — there is no separate messenger
    // master switch; widget visibility is `tabs.messenger`.
    messenger: {
      ...publicMessengerConfig(config.messenger ?? DEFAULT_MESSENGER_CONFIG, identity),
      enabled: flags.supportInbox,
    },
    // Per-locale messenger welcome/offline copy — client-safe.
    translations: config.translations,
  }
}

export async function getPublicWidgetConfig(): Promise<PublicWidgetConfig> {
  try {
    // Read-only + on public hot paths (config.json, widget SSR): cached row.
    const org = await requireSettingsCached()
    const config = parseWidgetConfig(org.widgetConfig)
    const assistantConfig = assistantConfigSchema.safeParse(org.assistantConfig)
    const identity = assistantConfig.success
      ? assistantConfig.data.identity
      : DEFAULT_ASSISTANT_CONFIG.identity
    const flags = resolveFeatureFlags(org.featureFlags)
    return projectPublicWidgetConfig(config, flags, identity)
  } catch (error) {
    logSettingsReadError(log, error, 'get public widget config failed')
    wrapDbError('fetch public widget config', error)
  }
}

/**
 * Resolve the messenger config, deep-merged over defaults so callers always see
 * welcome/offline copy even for workspaces whose stored config predates messenger.
 */
export async function getMessengerConfig(): Promise<MessengerConfig> {
  const widget = await getWidgetConfig()
  return { ...DEFAULT_MESSENGER_CONFIG, ...(widget.messenger ?? {}) }
}

/**
 * Whether the widget messenger surface is live. Gated first by the
 * Support product flag (`supportInbox`, off by default); below it the
 * widget master and the Messages tab still apply. The Messages tab defaults
 * on; the widget master turns on when Support is enabled. This is the
 * single choke point the widget-facing messenger paths (send, stream,
 * visitor history) already consult, so flipping the flag off fails them all
 * closed.
 */
export async function isMessengerEnabled(): Promise<boolean> {
  const { isFeatureEnabled } = await import('./settings.service')
  const [flagOn, widget] = await Promise.all([isFeatureEnabled('supportInbox'), getWidgetConfig()])
  return isWidgetMessengerEnabled({ supportInbox: flagOn }, widget)
}

/**
 * Save the Home hero image's S3 key, deleting the previous object if one
 * exists. The single writer for `home.heroImageKey` — the generic config
 * update deliberately cannot touch it, so the object lifecycle stays here.
 */
export async function saveWidgetHeroImageKey(key: string): Promise<void> {
  log.info('save widget hero image key')
  try {
    const config = await getWidgetConfig('fresh')
    const oldKey = config.home?.heroImageKey
    if (oldKey && oldKey !== key) {
      try {
        await deleteObject(oldKey)
      } catch (err) {
        log.warn({ err, hero_key: oldKey }, 'failed to delete old widget hero s3 object')
      }
    }
    await updateWidgetConfig({ home: { heroImageKey: key, headerStyle: 'image' } })
  } catch (error) {
    log.error({ err: error }, 'save widget hero image key failed')
    wrapDbError('save widget hero image key', error)
  }
}

/** Delete the Home hero image (S3 object + stored key); falls back to plain. */
export async function deleteWidgetHeroImage(): Promise<void> {
  log.info('delete widget hero image')
  try {
    const config = await getWidgetConfig('fresh')
    const oldKey = config.home?.heroImageKey
    if (oldKey) {
      try {
        await deleteObject(oldKey)
      } catch (err) {
        log.warn({ err, hero_key: oldKey }, 'failed to delete widget hero s3 object')
      }
    }
    await updateWidgetConfig({ home: { heroImageKey: '', headerStyle: 'plain' } })
  } catch (error) {
    log.error({ err: error }, 'delete widget hero image failed')
    wrapDbError('delete widget hero image', error)
  }
}

/** Generate a new widget secret: 'wgt_' + 32 random bytes (64 hex chars) */
export function generateWidgetSecret(): string {
  return 'wgt_' + randomBytes(32).toString('hex')
}

/**
 * Get the widget secret. Admin only: never expose it in WorkspaceSettings.
 * The stored value may be plain or sealed; callers always get the secret itself.
 */
export async function getWidgetSecret(): Promise<string | null> {
  try {
    const org = await requireSettings()
    return org.widgetSecret ? readStoredWidgetSecret(org.widgetSecret) : null
  } catch (error) {
    log.error({ err: error }, 'get widget secret failed')
    wrapDbError('fetch widget secret', error)
  }
}

/**
 * Admin-only: return the workspace signing secret, minting one if missing.
 * Identify and other public paths must keep using {@link getWidgetSecret}.
 */
export async function ensureWidgetSecret(): Promise<string> {
  log.debug('ensure widget secret')
  try {
    const org = await requireSettings()
    // A stored secret that cannot be read is an error, never a reason to mint:
    // minting would replace the secret the host app signs with.
    if (org.widgetSecret) return readStoredWidgetSecret(org.widgetSecret)

    const [updated] = await storeFirstWidgetSecret(generateWidgetSecret())
    if (updated?.widgetSecret) {
      log.info('minted widget secret')
      await invalidateSettingsCache()
      return readStoredWidgetSecret(updated.widgetSecret)
    }

    const again = await requireSettings()
    if (!again.widgetSecret) {
      throw new Error('widget secret missing after ensure')
    }
    return readStoredWidgetSecret(again.widgetSecret)
  } catch (error) {
    log.error({ err: error }, 'ensure widget secret failed')
    wrapDbError('ensure widget secret', error)
  }
}

/** Regenerate the widget secret. Returns the new secret once. */
export async function regenerateWidgetSecret(): Promise<string> {
  log.info('regenerate widget secret')
  try {
    const org = await requireSettings()
    const secret = generateWidgetSecret()
    await db.update(settings).set({ widgetSecret: secret }).where(eq(settings.id, org.id))
    await invalidateSettingsCache()
    return secret
  } catch (error) {
    log.error({ err: error }, 'regenerate widget secret failed')
    wrapDbError('regenerate widget secret', error)
  }
}
