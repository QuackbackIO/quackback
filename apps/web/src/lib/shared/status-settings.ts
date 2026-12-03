/**
 * Status page settings — client-safe types + defaults, mirroring the
 * changelog settings pattern (no dedicated DB column; the values ride in the
 * `settings.metadata` JSON bag under the `statusSettings` key, see
 * `domains/settings/settings.status.ts`).
 */
import { z } from 'zod'

/**
 * Page visibility ladder: public visitors, signed-in portal users, or only
 * signed-in users sharing one of `allowedSegmentIds`. The portal's own access
 * gate always applies first. Components can additionally be narrowed to
 * segments via `statusComponents.segmentIds`.
 */
export type StatusAudience = 'public' | 'authenticated' | 'segments'

/**
 * Which active items the messenger's status banner shows: every incident
 * and maintenance in progress, only major and critical incidents, or none.
 */
export type StatusMessengerBanner = 'all' | 'major_critical' | 'off'

export interface StatusSettings {
  /**
   * Legacy publish bit. The General Status product toggle is the single
   * publish control: ON writes this true (clearing a stored false); OFF
   * only flips `featureFlags.statusPage`. Effective published state is
   * {@link isStatusPagePublished}.
   */
  enabled: boolean
  /**
   * @deprecated Ignored at read time. Portal chrome is Portal → Navigation.
   */
  portalTabEnabled: boolean
  audience: StatusAudience
  /** Segments allowed to view the page when audience = 'segments'. */
  allowedSegmentIds: string[]
  /** Workspace-wide kill switch for all status emails. */
  emailsDisabled: boolean
  /** Optional blurb under the public page header. */
  pageDescription: string | null
  /** The banner on the messenger's home while something is active. */
  messengerBanner: StatusMessengerBanner
  /**
   * How many monitor incidents posted with no person (the escalation sweep,
   * Post automatically, a reopen) may email subscribers in any 24 hours.
   * Past it they post without the email and the team is told.
   */
  autoPostEmailsPerDay: number
}

/** The default daily cap on emails from monitor incidents posted with no person. */
export const DEFAULT_AUTO_POST_EMAILS_PER_DAY = 10

export const DEFAULT_STATUS_SETTINGS: StatusSettings = {
  enabled: false,
  portalTabEnabled: true,
  audience: 'public',
  allowedSegmentIds: [],
  emailsDisabled: false,
  pageDescription: null,
  messengerBanner: 'all',
  autoPostEmailsPerDay: DEFAULT_AUTO_POST_EMAILS_PER_DAY,
}

/**
 * Effective status-page publish state: the General product flag AND the
 * legacy `statusSettings.enabled` bit. `enabled !== false` keeps a
 * workspace that stored the flag on but the page unpublished from going
 * live on upgrade until the General toggle is flipped (which writes both).
 */
export function isStatusPagePublished(
  flags: { statusPage?: boolean } | null | undefined,
  statusSettings: { enabled?: boolean } | null | undefined
): boolean {
  return !!flags?.statusPage && statusSettings?.enabled !== false
}

/**
 * Whether a feed reader is served the status feed. A reader has no session,
 * so this is the status page's gate (`resolveStatusPageGate`) for an
 * anonymous caller, in the same order: the portal is not private, the page
 * is published, and its audience is everyone. Anywhere else the feed comes
 * back empty, so there is no feed worth offering.
 */
export function isStatusFeedReadable(
  settings:
    | {
        portalConfig?: { access?: { visibility?: string } | null } | null
        featureFlags?: { statusPage?: boolean } | null
        statusConfig?: { enabled?: boolean; audience?: StatusAudience } | null
      }
    | null
    | undefined
): boolean {
  return (
    settings?.portalConfig?.access?.visibility !== 'private' &&
    isStatusPagePublished(settings?.featureFlags, settings?.statusConfig) &&
    (settings?.statusConfig?.audience ?? 'public') === 'public'
  )
}

export const statusSettingsSchema = z
  .object({
    enabled: z.boolean(),
    audience: z.enum(['public', 'authenticated', 'segments']),
    allowedSegmentIds: z.array(z.string()),
    emailsDisabled: z.boolean(),
    pageDescription: z.string().max(500).nullable(),
    messengerBanner: z.enum(['all', 'major_critical', 'off']),
    autoPostEmailsPerDay: z.number().int().min(0).max(1000),
  })
  .partial()

export type UpdateStatusSettingsInput = z.infer<typeof statusSettingsSchema>
