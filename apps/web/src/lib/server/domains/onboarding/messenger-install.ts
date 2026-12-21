/**
 * Putting Messenger on the customer's site: what the install sheet reads and
 * does. Detection rides the evidence the public widget endpoints already
 * record (`observeExternalWidgetRequest`); this reads it uncached, because the
 * sheet waits for the moment it first appears.
 */
import { db, settings, eq } from '@/lib/server/db'
import { isTeamMember } from '@/lib/shared/roles'
import { ValidationError, ConflictError, RateLimitError } from '@/lib/shared/errors'
import { bucketRetryAfter, incrementBucket } from '@/lib/server/utils/rate-bucket'
import { logger } from '@/lib/server/logger'
import { isWidgetMessengerEnabled } from '@/lib/shared/support-surfaces'
import { resolveFeatureFlags } from '../settings/settings.types'
import {
  parseWidgetConfig,
  writeLockedSettings,
} from '@/lib/server/domains/settings/settings.helpers'
import { widgetActivationConfig } from '@/lib/server/domains/settings/settings.widget'

const log = logger.child({ component: 'messenger-install' })

export interface MessengerInstallStatus {
  /** The site the widget was last seen on, or null until it first loads there. */
  seenHost: string | null
  seenAt: string | null
  /** Messenger is switched on, so a visitor on that site can use it. */
  enabled: boolean
}

export async function getMessengerInstallStatus(): Promise<MessengerInstallStatus> {
  const [row] = await db
    .select({
      firstSeenAt: settings.widgetInstalledFirstSeenAt,
      lastSeenAt: settings.widgetInstalledLastSeenAt,
      host: settings.widgetInstalledOriginHost,
      widgetConfig: settings.widgetConfig,
      featureFlags: settings.featureFlags,
    })
    .from(settings)
    .limit(1)
  if (!row) return { seenHost: null, seenAt: null, enabled: false }
  const config = parseWidgetConfig(row.widgetConfig)
  const seen = Boolean(row.firstSeenAt)
  return {
    seenHost: seen ? (row.host ?? null) : null,
    seenAt: seen ? (row.lastSeenAt ?? row.firstSeenAt)!.toISOString() : null,
    enabled: isWidgetMessengerEnabled(resolveFeatureFlags(row.featureFlags), config),
  }
}

/** Switch Messenger on as the snippet goes out, so the first load already shows it. */
export async function readyMessengerForInstall(): Promise<void> {
  // Installing a snippet must not publish the support portal or revive
  // a disabled product. Turn on the product through a reviewed module change.
  await writeLockedSettings({}, async (tx, row) => {
    const flags = resolveFeatureFlags(row.featureFlags)
    if (!flags.supportInbox)
      throw new ConflictError(
        'SUPPORT_DISABLED',
        'Enable the Support inbox before sending Messenger instructions.'
      )
    const existing = parseWidgetConfig(row.widgetConfig)
    if (isWidgetMessengerEnabled(flags, existing)) return
    const next = widgetActivationConfig(existing, 'messenger')
    await tx
      .update(settings)
      .set({ widgetConfig: JSON.stringify(next) })
      .where(eq(settings.id, row.id))
  })
}

export const INSTALL_INSTRUCTIONS_PER_HOUR = 5

/** One teammate may send a few sets of instructions an hour. */
export async function assertInstallInstructionsAllowed(
  senderPrincipalId: string,
  senderRole: string
): Promise<void> {
  if (!isTeamMember(senderRole)) {
    throw new ValidationError('FORBIDDEN', 'Only teammates can send install instructions')
  }
  const bucket = { key: `install-instructions:${senderPrincipalId}`, windowSeconds: 3600 }
  const { count } = await incrementBucket(bucket)
  if (count !== null && count > INSTALL_INSTRUCTIONS_PER_HOUR) {
    log.warn({ principal_id: senderPrincipalId }, 'install instructions rate limited')
    throw new RateLimitError(
      await bucketRetryAfter(bucket),
      'Too many instruction emails. Try again in an hour.'
    )
  }
}
