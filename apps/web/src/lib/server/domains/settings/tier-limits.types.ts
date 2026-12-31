/**
 * Per-workspace tier limits. Read by every enforcement seam via
 * getTierLimits(). Default (no row) is OSS_TIER_LIMITS — unlimited
 * everything, all features on. Operators can write a tighter row to
 * cap a workspace; the canonical writer is the declarative config
 * file (/etc/quackback/config.yaml), reconciled into
 * settings.tier_limits.
 *
 * Null in any numeric field = unlimited.
 * features.* = true = feature is on.
 */

export type TierLimit<T> = T | null

export interface TierFeatureFlags {
  customDomain: boolean
  customOidcProvider: boolean
  ipAllowlist: boolean
  webhooks: boolean
  mcpServer: boolean
  analyticsExports: boolean
  customColors: boolean
  customCss: boolean
  /** Connecting external tools (GitHub, Slack, Linear, Jira, etc.).
   *  All paid tiers on cloud; always on for self-hosters. */
  integrations: boolean
  /** Host-page pageview counting and the widget's durable device id. Gates
   *  both ingest and the widget config served to embeds. */
  visitorAnalytics: boolean
}

/**
 * Optional operator-set notice rendered as a banner in the admin UI.
 * Written through the same channel as the limits themselves (the
 * declarative config file / internal writer). Self-hosters can use it
 * for license or maintenance notices; absent (the default) renders
 * nothing.
 */
export interface PlanNotice {
  /** Short badge text, e.g. "Free trial". */
  label: string
  /** A running trial's plan name, so the trial line can be worded per language. */
  trialPlan?: string
  /** Optional supporting copy. */
  message?: string
  /** ISO timestamp; when set the banner renders a countdown. */
  expiresAt?: string
  /** When set the banner renders an action button linking here. */
  actionUrl?: string
  actionLabel?: string
  /** Expired-trial strip: persistent red, no countdown. */
  ended?: boolean
}

export interface TierLimits {
  maxBoards: TierLimit<number>
  maxPosts: TierLimit<number>
  /**
   * The team seat cap: how many teammates the plan allows. Null means
   * no cap. Operators and the config-file channel can set it too.
   */
  maxTeamSeats: TierLimit<number>
  /** Active (non-deleted) status page components. */
  maxStatusComponents: TierLimit<number>
  /** Custom (non-system) roles. Null = unlimited, the OSS default. */
  maxCustomRoles: TierLimit<number>

  /**
   * Sending domains a workspace may add.
   *
   * A cap on a shared resource rather than on a feature. Adding one creates an
   * identity on the mail provider account this workspace shares with every
   * other, and that account has an identity quota: without a ceiling, one
   * workspace adding domains in a loop degrades mail for all of them. Null =
   * unlimited, which is right for a self-hoster on their own account.
   */
  maxSendingDomains: TierLimit<number>

  /**
   * Monthly LLM token budget (input + output combined). All AI features
   * (summaries, merge suggestions, sentiment, future ones) draw from
   * this single budget. 0 blocks AI entirely; null = unlimited.
   * Embeddings are excluded (they're tracked but not billed).
   */
  aiTokensPerMonth: TierLimit<number>
  emailsPerMonth: TierLimit<number>

  /**
   * Inbound email addresses (routes) a workspace may receive mail on. Checked
   * when a route is created. Null = unlimited.
   */
  maxInboundEmailAddresses: TierLimit<number>
  /**
   * The languages a workspace offers, counting the default. Checked when a language is
   * enabled; re-enabling a language that is already on is never refused.
   * Null = unlimited.
   */
  maxHelpCenterLocales: TierLimit<number>
  /**
   * Active status page subscribers. Checked when a new active subscription is
   * added; existing subscribers are never removed when the cap is lowered.
   * Null = unlimited.
   */
  maxStatusSubscribers: TierLimit<number>
  /**
   * Checked status monitors (HTTP, keyword and heartbeat), hidden ones
   * included. Manual monitors never count. 0 means the plan has no checked
   * monitors. Null = unlimited.
   */
  maxStatusMonitors: TierLimit<number>
  /**
   * The shortest check interval a monitor may run at, in seconds. Unlike the
   * other limits, null does not mean "any interval": it means the plan sets no
   * floor of its own, and the 60 second floor every install has still applies
   * (`monitorIntervalFloor`).
   */
  minStatusMonitorIntervalSeconds: TierLimit<number>
  /** Locations each checked monitor may be checked from. Null = unlimited. */
  maxStatusMonitorLocations: TierLimit<number>

  /**
   * Portal invitations a workspace may email in any 24 hours, resends
   * included. An invitation over the limit is held and sent when the limit
   * allows (`portal-invitations.ts`). Null = unlimited.
   */
  portalInvitesPerDay: TierLimit<number>

  /**
   * Team invitations a workspace may email in any 24 hours, resends included.
   * One over the limit is refused (`team-invite-limit.ts`). Null = unlimited.
   */
  teamInvitesPerDay: TierLimit<number>

  apiRequestsPerMonth: TierLimit<number>
  apiRequestsPerMinute: TierLimit<number>

  features: TierFeatureFlags
  /** See PlanNotice. Absent on OSS defaults. */
  notice?: PlanNotice
}

export const OSS_TIER_LIMITS: TierLimits = {
  maxBoards: null,
  maxPosts: null,
  maxTeamSeats: null,
  maxStatusComponents: null,
  maxCustomRoles: null,
  maxSendingDomains: null,

  aiTokensPerMonth: null,
  emailsPerMonth: null,

  maxInboundEmailAddresses: null,
  maxHelpCenterLocales: null,
  maxStatusSubscribers: null,
  maxStatusMonitors: null,
  minStatusMonitorIntervalSeconds: null,
  maxStatusMonitorLocations: null,

  portalInvitesPerDay: null,
  teamInvitesPerDay: null,

  apiRequestsPerMonth: null,
  apiRequestsPerMinute: null,

  features: {
    customDomain: true,
    customOidcProvider: true,
    ipAllowlist: true,
    webhooks: true,
    mcpServer: true,
    analyticsExports: true,
    customColors: true,
    customCss: true,
    integrations: true,
    visitorAnalytics: true,
  },
}
