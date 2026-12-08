/**
 * The two settings writes behind the identity token expiry rule: the rule
 * itself, set when a workspace gets its first signing secret, and the record
 * of a token accepted without a sound expiry.
 */
import { db, eq, settings } from '@/lib/server/db'
import type { WidgetConfig, WidgetTokenExpiryWarning } from './settings.types'
import {
  invalidateSettingsCache,
  parseWidgetConfig,
  requireSettingsCached,
} from './settings.helpers'

/**
 * Store a workspace's first signing secret, and with it the rule that its
 * identity tokens must carry an expiry. Both land in one write under the row
 * lock, so a workspace never has a secret that predates the rule. A workspace
 * that already had a secret keeps the behaviour it had: the rule is set here
 * and nowhere else.
 *
 * Returns nothing when another writer stored a secret first.
 */
export async function storeFirstWidgetSecret(
  secret: string
): Promise<Array<{ widgetSecret: string | null }>> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        id: settings.id,
        widgetSecret: settings.widgetSecret,
        widgetConfig: settings.widgetConfig,
      })
      .from(settings)
      .limit(1)
      .for('update')
    if (!row || row.widgetSecret) return []
    const config: WidgetConfig = {
      ...parseWidgetConfig(row.widgetConfig),
      requireTokenExpiry: true,
    }
    await tx
      .update(settings)
      .set({ widgetSecret: secret, widgetConfig: JSON.stringify(config) })
      .where(eq(settings.id, row.id))
    return [{ widgetSecret: secret }]
  })
}

/** How often an identity token without a sound expiry is recorded and logged. */
export const TOKEN_EXPIRY_WARNING_THROTTLE_MS = 60 * 60 * 1000

function expiryWarningIsFresh(config: WidgetConfig, now: Date): boolean {
  const at = Date.parse(config.tokenExpiryWarning?.at ?? '')
  return Number.isFinite(at) && now.getTime() - at < TOKEN_EXPIRY_WARNING_THROTTLE_MS
}

/**
 * Record that an identity token was accepted with no expiry, or with one too
 * far ahead, so the Install page can say so. At most one record an hour: the
 * cached config answers the common case with no write, and the check is made
 * again under the row lock so concurrent requests record once.
 *
 * Returns true when this call made the record, which is the caller's cue to
 * log its warning.
 */
export async function recordTokenExpiryWarning(
  kind: WidgetTokenExpiryWarning['kind'],
  now = new Date()
): Promise<boolean> {
  const cached = parseWidgetConfig((await requireSettingsCached()).widgetConfig)
  if (expiryWarningIsFresh(cached, now)) return false
  const recorded = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: settings.id, widgetConfig: settings.widgetConfig })
      .from(settings)
      .limit(1)
      .for('update')
    if (!row) return false
    const config = parseWidgetConfig(row.widgetConfig)
    if (expiryWarningIsFresh(config, now)) return false
    const updated: WidgetConfig = {
      ...config,
      tokenExpiryWarning: { at: now.toISOString(), kind },
    }
    await tx
      .update(settings)
      .set({ widgetConfig: JSON.stringify(updated) })
      .where(eq(settings.id, row.id))
    return true
  })
  if (recorded) await invalidateSettingsCache()
  return recorded
}
