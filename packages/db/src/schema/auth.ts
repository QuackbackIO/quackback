/**
 * Better-auth schema for Drizzle ORM integration.
 *
 * Uses TypeID format (uuid storage with type-prefixed strings in app layer).
 * This matches the pattern used by application tables (posts, boards, etc.).
 *
 * @see https://www.better-auth.com/docs/adapters/drizzle
 */
import { relations } from 'drizzle-orm'
import {
  pgTable,
  text,
  timestamp,
  boolean,
  index,
  uniqueIndex,
  jsonb,
  integer,
  foreignKey,
  primaryKey,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { typeIdWithDefault, typeIdColumn, typeIdColumnNullable } from '@quackback/ids/drizzle'
import { apiKeys } from './api-keys'
import { integrations } from './integrations'
import { companies } from './companies'
import { roles } from './rbac'

export interface StoredAssistantVoice {
  tone: string
  responseLength: string
  additionalInstructions: string
}

/**
 * Structural twin of `AssistantConfig` (z.infer of `assistantConfigSchema` in
 * apps/web `lib/shared/assistant/config.ts`). packages/db can't import apps/web,
 * so this hand-written interface mirrors that schema's shape with widened
 * primitives (string/number instead of the enum/literal types). A drift tripwire
 * in apps/web (`lib/shared/assistant/__tests__/config.test.ts`) asserts the two
 * stay structurally identical — edit both sides together.
 */
export interface StoredAssistantConfig {
  version: number
  identity: { name: string; avatarUrl: string | null }
  agents: {
    workspace: {
      capabilities: { qa: boolean }
      knowledge: StoredAssistantConfig['agents']['copilot']['knowledge']
      toolRules: Record<string, string>
      instructions: string
      slack: { enabled: boolean; respondTo: string; allowUnlinkedPublicQa: boolean }
    }
    agent: {
      voice: StoredAssistantVoice
      knowledge: {
        helpCenter: boolean
        posts: boolean
        changelog: boolean
        documents: boolean
        status: boolean
      }
      toolRules: Record<string, string>
      handoff: boolean
    }
    copilot: {
      capabilities: { qa: boolean }
      knowledge: {
        helpCenter: boolean
        posts: boolean
        pastConversations: boolean
        internalNotes: boolean
        tickets: boolean
        changelog: boolean
        documents: boolean
        status: boolean
      }
      toolRules: Record<string, string>
    }
  }
}

/** Storage-only shape for the narrow control-plane projection. A NULL cloud
 * column is the default for every self-hosted workspace. */
export interface StoredProjectedLimits {
  maxBoards: number | null
  maxPosts: number | null
  maxTeamSeats: number | null
  maxStatusComponents: number | null
  maxCustomRoles: number | null
  maxSendingDomains: number | null
  aiTokensPerMonth: number | null
  apiRequestsPerMonth: number | null
  apiRequestsPerMinute: number | null
}

/** Commercial state safe to project from the control plane into a workspace. */
export interface StoredBillingProjection {
  version: number
  effectivePlan: string
  trialStartedAt: string | null
  trialExpiresAt: string | null
  subscriptionStatus: string | null
  entitlements: Record<string, boolean>
  freeLimits: StoredProjectedLimits
  planLimits: StoredProjectedLimits
  planLimitsExpireAt: string | null
  canUpgrade: boolean
  canManageBilling: boolean
  renewalAt: string | null
  cancellationAt: string | null
}

export interface StoredCloudConfig {
  enabled: boolean
  /** Signed, monotonic commercial state projected by the control plane. */
  projection?: StoredBillingProjection | null
}

export interface StoredCloudCustomDomain {
  hostname: string
  readiness: 'pending' | 'ready' | 'failed'
  isPrimary: boolean
  updatedAt: string
}

/**
 * The stored plan limits state. Shape is owned and validated by the app's
 * plan-limits domain; the column only promises a JSON object.
 */
export type StoredPlanLimitsState = Record<string, unknown>

/** Customer-safe cloud identity; provider ids and validation secrets never cross. */
export interface StoredCloudIdentityProjection {
  version: number
  displayName: string
  canonicalOrigin: string
  /** Friendly Quackback hostname, null until the owner chooses one. */
  platformHostname: string | null
  customDomains: StoredCloudCustomDomain[]
  updatedAt: string
}

/**
 * User table - User identities for the application
 */
export const user = pgTable(
  'user',
  {
    id: typeIdWithDefault('user')('id').primaryKey(),
    name: text('name').notNull(),
    /** Nullable — external users (Slack, etc.) may not have a real email */
    email: text('email'),
    emailVerified: boolean('email_verified').default(false).notNull(),
    image: text('image'),
    // Profile image - S3 storage key (e.g., "avatars/2026/02/abc123-avatar.png")
    imageKey: text('image_key'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    // General user metadata (JSON)
    metadata: text('metadata'),
    // BCP-47 locale claim from OIDC (e.g. "en", "en-US"); NULL for
    // sign-up paths that don't carry one (magic-link, password).
    locale: text('locale'),
    // Teammate-set language preference (BCP-47 tag, e.g. "en", "fr",
    // "pt-BR"). Distinct from `locale` above: that's an IdP claim captured
    // at sign-up, this is a value the teammate explicitly chooses via
    // Settings. NULL means no preference / use the workspace default. Not
    // constrained to a fixed catalogue -- inbox translation (P2-D) reads
    // this to decide what language to translate into.
    preferredLanguage: text('preferred_language'),
    // ISO-3166-1 alpha-2 country code captured from CDN-injected
    // headers (CF-IPCountry, X-Vercel-IP-Country, Fly-Client-IP-Country,
    // X-Country-Code) on session creation. NULL when no header is
    // present — local dev or deployments without a geo-aware proxy.
    country: text('country'),
    // The language the person's browser (or the host page's widget locale)
    // asked for at their latest sign-in or widget identify: one of the
    // product's languages, never inferred from location. Emails use it when
    // the person has not chosen a language; pages never read it.
    detectedLocale: text('detected_locale'),
    // When `detected_locale` last changed.
    detectedLocaleAt: timestamp('detected_locale_at', { withTimezone: true }),
    // Stable external identity for widget-identified visitors: the verified JWT
    // `sub` (the host app's durable user id). Set ONLY on the verified ssoToken
    // identify path so a visitor is recognized on a new device even after an
    // email change. Null for team accounts and unverified identifies.
    externalId: text('external_id'),
    // Anonymous user flag (Better Auth anonymous plugin)
    isAnonymous: boolean('is_anonymous').default(false).notNull(),
    // Better-Auth twoFactor plugin — flips true once the user verifies
    // their TOTP secret. Read by the sign-in flow to decide whether to
    // emit the 2FA challenge response (`twoFactorRedirect: true`).
    twoFactorEnabled: boolean('two_factor_enabled').notNull().default(false),
  },
  (table) => [
    // Email is unique when present (partial index — nulls are allowed)
    uniqueIndex('user_email_idx')
      .on(table.email)
      .where(sql`email IS NOT NULL`),
    // Functional index on LOWER(email) — backs the case-insensitive
    // lookups in recovery-codes-consume.ts, segment.evaluation.ts, and
    // routes/api/widget/identify.ts. Without it those queries seq-scan.
    index('user_email_lower_idx')
      .on(sql`LOWER(${table.email})`)
      .where(sql`email IS NOT NULL`),
    // One account per external subject — backs the verified-identify lookup and
    // stops two users claiming the same host-app `sub`. Partial: nulls allowed.
    uniqueIndex('user_external_id_idx')
      .on(table.externalId)
      .where(sql`external_id IS NOT NULL`),
    // Partial b-tree on country / locale — both are referenced by the
    // dynamic-segment evaluator (IN / ILIKE predicates) and the column
    // is sparse, so partial indexes keep the on-disk footprint small.
    index('user_country_idx')
      .on(table.country)
      .where(sql`country IS NOT NULL`),
    index('user_locale_idx')
      .on(table.locale)
      .where(sql`locale IS NOT NULL`),
    // Trigram GIN index backing the admin people-search substring match:
    //   WHERE name ILIKE '%term%'  (users/user.service.ts, principal.service.ts).
    // A leading-wildcard ILIKE cannot use a btree, so mirror the
    // principal_display_name_trgm_idx approach with a gin_trgm_ops index.
    index('user_name_trgm_idx').using('gin', sql`${table.name} gin_trgm_ops`),
    // Workspace search matches an email anywhere inside (0309).
    index('user_email_trgm_idx').using('gin', table.email.op('gin_trgm_ops')),
  ]
)

/**
 * Two-factor enrolments managed by Better-Auth's twoFactor plugin.
 *
 * One row per user once TOTP is enabled. `secret` is the symmetric-
 * encrypted TOTP shared secret; `backupCodes` is a packed string of
 * one-time recovery codes (also encrypted). `verified` flips false
 * during the brief window between `/two-factor/enable` and the
 * subsequent `/two-factor/verify-totp`; the default `true` matches
 * Better-Auth's expectation for newly-inserted rows.
 *
 * `failedVerificationCount` / `lockedUntil` are the 1.6.30 account-
 * lockout fields. The plugin writes both on every TOTP verify (success
 * resets, failure increments). Drizzle drops unknown keys from `.set()`,
 * so omitting them produces `update "two_factor" set  where …` and
 * enrolment / sign-in 500. See #432.
 */
export const twoFactor = pgTable(
  'two_factor',
  {
    id: typeIdWithDefault('two_factor')('id').primaryKey(),
    userId: typeIdColumn('user')('user_id').notNull(),
    secret: text('secret').notNull(),
    backupCodes: text('backup_codes').notNull(),
    verified: boolean('verified').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    failedVerificationCount: integer('failed_verification_count').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
  },
  (table) => [
    // Named to match the constraint the SQL migration created.
    foreignKey({
      name: 'two_factor_user_id_fkey',
      columns: [table.userId],
      foreignColumns: [user.id],
    }).onDelete('cascade'),
    index('two_factor_user_id_idx').on(table.userId),
  ]
)

export const session = pgTable(
  'session',
  {
    // Better-Auth generates session IDs internally, so we use text instead of TypeID
    id: text('id').primaryKey(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    token: text('token').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .$onUpdate(() => new Date())
      .notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    // Session audience: dashboard | widget | portal. Only dashboard may satisfy team/permission gates.
    scope: text('scope').notNull().default('dashboard'),
    // Issued by a password sign-in while two-factor is required and the person
    // has not enrolled: it may only finish enrolment or sign out.
    twoFactorPending: boolean('two_factor_pending').notNull().default(false),
    userId: typeIdColumn('user')('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (table) => [
    // Composite serves both plain user_id lookups and the
    // `max(session.created_at) GROUP BY user_id` aggregate used by the
    // team-list "last sign-in" column: the planner can do an index-only
    // scan and stop at the first row per group.
    // nullsFirst matches the migration's plain DESC (postgres default).
    index('session_userId_createdAt_idx').on(table.userId, table.createdAt.desc().nullsFirst()),
    // Range-scan support for the active-users analytics query, which counts
    // distinct users whose session.updated_at falls within the period.
    index('session_updatedAt_idx').on(table.updatedAt),
  ]
)

export const account = pgTable(
  'account',
  {
    id: typeIdWithDefault('account')('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: typeIdColumn('user')('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    // Also serves plain user_id lookups; backs the segment evaluator's
    // signup_source lookup:
    // `SELECT provider_id FROM account WHERE user_id = $1 ORDER BY
    // created_at ASC LIMIT 1`. Without the composite the ORDER BY
    // requires a sort even though the WHERE is index-satisfied.
    index('account_userId_createdAt_idx').on(table.userId, table.createdAt),
    // The identity key. Deliberately NOT unique: this ships to installations we
    // cannot inspect, and a unique index would abort the migration wherever
    // duplicates already exist, turning a latent data issue into a failed
    // upgrade. The index makes detection cheap; the constraint can follow once
    // the real rate is known. See 0222_account_identity_index.sql.
    index('account_provider_account_idx').on(table.providerId, table.accountId),
    index('account_user_provider_idx').on(table.userId, table.providerId),
  ]
)

/**
 * The name and avatar URL an identity provider last wrote to an account's
 * user, each kept only while the user's stored value still equals it. Profile
 * sync on sign-in refreshes a recorded field and never one a person chose.
 *
 * A table of its own rather than columns on `account`: Better-Auth's adapter
 * selects every `account` column, so a column there would fail every sign-in
 * on a database that has not applied its migration yet. Nothing in Better-Auth
 * reads this table. See 0292.
 */
export const accountProfileSync = pgTable('account_profile_sync', {
  accountId: typeIdColumn('account')('account_id')
    .primaryKey()
    .references(() => account.id, { onDelete: 'cascade' }),
  name: text('name'),
  image: text('image'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

export const verification = pgTable(
  'verification',
  {
    // Better-Auth generates verification IDs internally, so we use text instead of TypeID
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index('verification_identifier_idx').on(table.identifier)]
)

/**
 * One-time token table - Used by better-auth oneTimeToken plugin
 * for secure cross-domain session transfer after workspace provisioning
 */
export const oneTimeToken = pgTable('one_time_token', {
  id: text('id').primaryKey(),
  token: text('token').notNull(),
  userId: typeIdColumn('user')('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

/**
 * Settings table - Application settings and branding configuration
 *
 * For single-workspace OSS deployments, this table has one row containing
 * all application settings. The id, name, and slug are kept for display
 * and branding purposes.
 */
export const settings = pgTable('settings', {
  id: typeIdWithDefault('workspace')('id').primaryKey(), // Keep workspace prefix for TypeID compatibility
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  // Logo - S3 storage key (e.g., "logos/2026/02/abc123-logo.png")
  logoKey: text('logo_key'),
  // Favicon - S3 storage key
  faviconKey: text('favicon_key'),
  // Header logo - S3 storage key
  headerLogoKey: text('header_logo_key'),
  // Portal social share (OG) image - S3 storage key
  portalOgImageKey: text('portal_og_image_key'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  metadata: text('metadata'),
  /**
   * Team authentication configuration (JSON)
   * Structure: { oauth: { google, github, microsoft }, ssoRequired, openSignup }
   */
  authConfig: text('auth_config'),
  /**
   * Portal configuration (JSON)
   * Structure: { oauth: { google, github }, features: { submissions, comments, voting } }
   */
  portalConfig: text('portal_config'),
  /**
   * Branding/theme configuration (JSON)
   * Structure: { preset?, light?: ThemeColors, dark?: ThemeColors }
   */
  brandingConfig: text('branding_config'),
  /**
   * Custom CSS for portal customization
   * Injected after theme styles in the portal layout
   */
  customCss: text('custom_css'),
  /**
   * Developer configuration (JSON)
   * Structure: { mcpEnabled: boolean }
   */
  developerConfig: text('developer_config'),
  /**
   * Language settings (JSON)
   * Structure: { mainLanguage: string }.
   * NULL means the defaults (see DEFAULT_LANGUAGE_CONFIG).
   */
  languageConfig: text('language_config'),
  /**
   * Header display mode - how the brand appears in portal navigation
   * - 'logo_and_name': Square logo + name (default)
   * - 'logo_only': Just the square logo
   * - 'custom_logo': Use headerLogoUrl (horizontal wordmark)
   */
  headerDisplayMode: text('header_display_mode').default('logo_and_name'),
  /**
   * Custom display name for the header (used in 'logo_and_name' mode)
   * Falls back to settings.name when not set
   */
  headerDisplayName: text('header_display_name'),
  /**
   * Setup/onboarding state tracking (JSON). See {@link SetupState} in
   * packages/db/src/types.ts for the source-of-truth shape.
   */
  setupState: text('setup_state'),
  /**
   * Versioned AI-agent identity and behavior configuration. The application
   * validates this JSONB value with the client-safe V3 schema before use.
   */
  assistantConfig: jsonb('assistant_config')
    .$type<StoredAssistantConfig>()
    .notNull()
    .default({
      version: 4,
      identity: { name: 'Quinn', avatarUrl: null },
      agents: {
        workspace: {
          capabilities: { qa: true },
          knowledge: {
            helpCenter: true,
            posts: true,
            pastConversations: true,
            internalNotes: true,
            tickets: true,
            changelog: true,
            documents: true,
            status: true,
          },
          toolRules: {},
          instructions: '',
          slack: { enabled: false, respondTo: 'mentions_and_dms', allowUnlinkedPublicQa: false },
        },
        agent: {
          voice: { tone: 'balanced', responseLength: 'balanced', additionalInstructions: '' },
          knowledge: {
            helpCenter: true,
            posts: false,
            changelog: false,
            documents: true,
            status: false,
          },
          toolRules: {},
          handoff: true,
        },
        copilot: {
          capabilities: { qa: true },
          knowledge: {
            helpCenter: true,
            posts: true,
            pastConversations: true,
            internalNotes: true,
            tickets: true,
            changelog: true,
            documents: true,
            status: true,
          },
          toolRules: {},
        },
      },
    }),
  /** Optimistic-concurrency token incremented with every assistant config write. */
  assistantConfigRevision: integer('assistant_config_revision').notNull().default(1),
  /**
   * Widget configuration (JSON)
   * Structure: { enabled, defaultBoard?, position?, buttonText?, identifyVerification? }
   */
  widgetConfig: text('widget_config'),
  /**
   * Widget HMAC verification secret (separate column — NOT in JSON config)
   * Format: 'wgt_' + 64 hex chars
   */
  widgetSecret: text('widget_secret'),
  /** First externally embedded widget configuration observation. */
  widgetInstalledFirstSeenAt: timestamp('widget_installed_first_seen_at', { withTimezone: true }),
  /** Most recent external observation, write-throttled by the public endpoint. */
  widgetInstalledLastSeenAt: timestamp('widget_installed_last_seen_at', { withTimezone: true }),
  /** Normalized external Origin hostname only (no path, query, port, or scheme). */
  widgetInstalledOriginHost: text('widget_installed_origin_host'),
  /** Last SDK version reported on an install ping (`?sdk=` or instance-served sdk.js). */
  widgetInstalledSdkVersion: text('widget_installed_sdk_version'),
  /** Feature flags for experimental features (JSON) */
  featureFlags: text('feature_flags'),
  /**
   * Inbound spam-filter configuration (JSON)
   * Structure: { trustedSenders: string[], aiClassifier: boolean }.
   * trustedSenders: exact addresses or domains whose inbound messages bypass
   * spam classification entirely. aiClassifier: whether new conversations go
   * to the AI classifier (absent reads as on).
   */
  spamFilterConfig: text('spam_filter_config'),
  /**
   * Help center configuration (JSON)
   * Structure: { enabled, homepageTitle, homepageDescription, seo }
   */
  helpCenterConfig: text('help_center_config'),
  /**
   * Optional per-workspace tier limits (JSON-encoded TierLimits).
   * Written via /api/v1/admin/tier-limits (capability scope
   * `internal:tier-limits`) by operators who want to impose caps.
   * Null/absent means defaults (everything unlimited, all features
   * on).
   */
  tierLimits: text('tier_limits'),
  /**
   * Optional cloud configuration block (see {@link StoredCloudConfig}):
   * A signed, versioned billing projection from the control plane. It contains
   * only customer-safe UI and enforcement state, never provider references.
   *
   * NULL — the default, and the only value a self-hosted install ever has —
   * means no cloud config, which resolves to `enabled: false`: no plan, no
   * entitlement gating, no upsell.
   *
   * `tierLimits` above remains the persisted numeric baseline. Projected limits
   * are overlaid at read time and are never written into that baseline.
   */
  cloud: jsonb('cloud').$type<StoredCloudConfig>(),
  /**
   * Local change token incremented whenever a newer projection is accepted.
   * Projection monotonicity itself is enforced by `projection.version`.
   */
  cloudRevision: integer('cloud_revision').notNull().default(0),
  /** Signed cloud identity projection. NULL on self-hosted installs. */
  cloudIdentity: jsonb('cloud_identity').$type<StoredCloudIdentityProjection>(),
  /** Local write token, deliberately separate from cloudRevision/billing. */
  cloudIdentityRevision: integer('cloud_identity_revision').notNull().default(0),
  /**
   * Plan limits state (see {@link StoredPlanLimitsState}): when the workspace
   * was first seen over its plan's limits, its grace end, the plan before, and
   * the admin's choices. NULL means it fits. Written only through the
   * settings service.
   */
  planLimitsState: jsonb('plan_limits_state').$type<StoredPlanLimitsState>(),
  /**
   * JSON array of dot-paths whose values are managed by the
   * declarative config file (`/etc/quackback/config.yaml`). When a
   * path is in this list, the in-app UI mutator for that field
   * returns 403 and the form control is rendered disabled. The list
   * is rebuilt from scratch on every file reconcile, so removing a
   * key from the file unlocks the UI on the next reconcile tick.
   *
   * Example: ["workspace.name", "tierLimits", "features.helpCenter"].
   *
   * Whole-block lock: a managed path with no dots locks the entire
   * subtree (e.g. "tierLimits" locks "tierLimits.maxBoards" too).
   */
  managedFieldPaths: jsonb('managed_field_paths').$type<string[]>().notNull().default([]),
  /**
   * Workspace state. INERT: app-level suspension enforcement was removed —
   * dormant workspaces are now scaled to 0 by the control plane and a
   * gateway catch-all serves their hostnames, so the OSS pod no longer
   * reads or acts on this column. Retained (no DROP migration) for
   * back-compat; safe to remove in a future migration.
   */
  state: text('state').$type<'active' | 'suspended' | 'deleting'>().notNull().default('active'),
  /**
   * Monotonic version bumped on every auth-instance-affecting write
   * (authConfig, ssoOidc, oauth toggles, platform credentials, tier
   * limits, config-file reconciler). Pods compare their cached auth
   * instance's recorded version against this value on each request and
   * call resetAuth() on mismatch — defense-in-depth backstop for the
   * Redis pub/sub invalidation channel `auth:config-invalidate`.
   *
   * Mutated only via atomic SQL `auth_config_version + 1` to avoid
   * lost-update on concurrent writes.
   */
  authConfigVersion: integer('auth_config_version').notNull().default(0),
})

/** Where identity may be read from, in resolver order. */
export type IdentitySource = 'idToken' | 'userinfo' | 'accessTokenJwt'

/**
 * Profile fields a claim can be bound to. `username` has no column of its
 * own: it names the account when the provider sends no display name. `image`
 * is the avatar, read as an http(s) URL.
 */
export type ProfileField = 'id' | 'email' | 'name' | 'username' | 'image'

/**
 * Role-mapping rules applied to an OIDC claim at sign-in. Now the `role`
 * section of {@link IdentityProviderClaimMapping}; the shape is unchanged from
 * the former `attribute_mapping` column so migrated rows behave identically.
 */
/** One role rule: when the claim contains a value, grant a role. */
export type ClaimRoleRule = {
  whenContains: string
  role: 'admin' | 'member' | 'user'
  /**
   * A workspace role (custom or preset) granted on top of the `member` tier,
   * the same way a custom-role invite or role change rides it. Only valid with
   * `role: 'member'`. A matched rule naming a role that no longer exists
   * grants nothing and leaves the person's role as it is.
   */
  roleId?: string
}

export type ClaimRoleMapping = {
  /** Dotted path or namespaced claim on the ID token. */
  claimPath: string
  /** First-match-wins role assignment from the resolved claim. */
  rules: ClaimRoleRule[]
  /** When true, every sign-in re-resolves and may demote/promote. */
  syncOnEverySignIn?: boolean
}

/**
 * What this provider's claims mean, in one column with named sections.
 *
 * Replaces `attribute_mapping`, which despite its name only ever held the role
 * rules above. Profile-field mapping and user-attribute mapping both needed
 * somewhere to live, and a column each would have left three overlapping
 * mapping concepts on this table. Readers must tolerate partial and unknown
 * shapes — see `oidc-claim-mapping.ts` in the web app, which is the only place
 * this is interpreted.
 */
export type IdentityProviderClaimMapping = {
  /** Which claim carries the account id, the email, the display name, the
   *  username and the avatar. */
  profile?: {
    sources?: IdentitySource[]
    claims?: Partial<Record<ProfileField, string>>
    /** Mint a placeholder address when the provider supplies no email. */
    allowMissingEmail?: boolean
    /** Refresh the name and avatar from the provider on every sign-in. */
    syncOnSignIn?: boolean
  }
  role?: ClaimRoleMapping
  /** Claim to user-attribute copying. */
  attributes?: {
    map?: Array<{ claimPath: string; attributeKey: string }>
    overrideExisting?: boolean
    /** When true, a disappeared claim clears the stored attribute. */
    syncOnSignIn?: boolean
  }
}

/** Why a captured identity source contributed no claims. */
export type SourceUnavailableReason = 'absent' | 'unreadable' | 'fetch_failed'

/**
 * JSON-only snapshot of one identity source from an SSO test. Either a decoded
 * claims object or a closed reason the source could not be loaded.
 */
export type SourceSnapshot = {
  source: IdentitySource
  claims?: Record<string, unknown>
  unavailable?: SourceUnavailableReason
}

/**
 * Identity provider — the single source of truth for an OIDC IdP.
 *
 * Consolidates the two legacy OIDC config models. `id` is the internal
 * TypeID FK target and never appears in URLs. `registrationId` is the
 * Better-Auth `providerId` string (`'sso'` / `'custom-oidc'` for
 * backfilled rows, `'oidc_<id>'` for net-new) — it drives the OAuth
 * redirect URI and `account.provider_id`, so it stays stable across the
 * migration. Discovery-doc installs leave the manual endpoint columns
 * null; manual installs leave `discoveryUrl` null.
 */
export type CapturedIdentity = {
  id: string
  email?: string
  name?: string
  image?: string
  sources: Partial<Record<'id' | 'email' | 'name' | 'image', string>>
  paths?: Partial<Record<'id' | 'email' | 'name' | 'image', string>>
}

/**
 * Stored SSO test capture. V1 rows omit `version`/`replay`. V2 rows set
 * `version: 2` and include source snapshots for exact replay.
 */
export type IdentityProviderTestCapture = {
  version?: 2
  registrationId: string
  capturedAt: string
  detailsChangedAtAtStart?: string | null
  outcome?: 'success' | 'mapping_failed'
  identity?: CapturedIdentity
  claims: Record<string, unknown>
  replay?: { sources: SourceSnapshot[] }
}

export type IdentityProviderTestCaptureV1 = IdentityProviderTestCapture & {
  identity: CapturedIdentity
  version?: never
  replay?: never
}

export type IdentityProviderTestCaptureV2 = IdentityProviderTestCapture & {
  version: 2
  detailsChangedAtAtStart: string | null
  outcome: 'success' | 'mapping_failed'
  replay: { sources: SourceSnapshot[] }
}

export const identityProvider = pgTable(
  'identity_provider',
  {
    id: typeIdWithDefault('idp')('id').primaryKey(),
    /** Better-Auth providerId; drives redirect URI + account.provider_id. */
    registrationId: text('registration_id').notNull(),
    label: text('label').notNull(),
    /**
     * IdP family the admin selected in the setup shortcut. Persisted so the
     * settings editor and provider list always render the chosen provider
     * faithfully, instead of re-deriving it from `discoveryUrl` — a vanity
     * IdP domain (e.g. Okta at `login.acme.com`) matches none of the
     * inference patterns and would otherwise display as "Custom OIDC". Null
     * on rows created before this column; the UI falls back to URL inference
     * for those until they are next saved.
     */
    kind: text('kind').$type<'okta' | 'auth0' | 'keycloak' | 'entra' | 'google' | 'other'>(),
    /** Null for manual-endpoint installs (no discovery document). */
    discoveryUrl: text('discovery_url'),
    /** Manual-endpoint fallback when there is no discovery document. */
    authorizationUrl: text('authorization_url'),
    tokenUrl: text('token_url'),
    userInfoUrl: text('user_info_url'),
    /** JWKS endpoint + expected issuer for manual-endpoint installs — lets the
     *  SSO test verify the ID token signature + iss/aud the way a discovery
     *  provider does. NULL for discovery providers (resolved from the doc). */
    jwksUri: text('jwks_uri'),
    issuer: text('issuer'),
    clientId: text('client_id').notNull(),
    /** Space- or comma-joined custom scopes; `openid email profile` when null. */
    scopes: text('scopes'),
    /** Authorize-request `prompt`; the default account picker when null. The
     *  sentinel 'omit' means send no prompt parameter at all, which is NOT the
     *  same as the OIDC value 'none'. See lib/shared/oidc-request.ts. */
    prompt: text('prompt'),
    /** How the client secret reaches the token endpoint ('post' | 'basic');
     *  'post' when null. Some providers accept only one of the two. */
    tokenEndpointAuthMethod: text('token_endpoint_auth_method'),
    /** Whether sign-in sends a `nonce` and requires the ID token to echo it
     *  ('check' | 'off'); 'check' when null. The connection test sets 'off' for
     *  a provider that never echoes it. See lib/shared/oidc-request.ts. */
    idTokenNonce: text('id_token_nonce'),
    enabled: boolean('enabled').notNull().default(false),
    /** JIT signup toggle — preserves the legacy auto-provision opt-out. */
    autoCreateUsers: boolean('auto_create_users').notNull().default(true),
    autoProvisionRole: text('auto_provision_role').$type<'admin' | 'member' | 'user'>(),
    claimMapping: jsonb('claim_mapping').$type<IdentityProviderClaimMapping>(),
    showButton: boolean('show_button').notNull().default(false),
    /** Provider logo — S3 storage key (e.g. "idp-logos/2026/09/abc-logo.png").
     *  Rendered on the portal sign-in button and the provider list; null falls
     *  back to the brand glyph for the inferred IdP kind. */
    logoKey: text('logo_key'),
    /** Bumped when redirect-affecting details change; freshness baseline. */
    detailsChangedAt: timestamp('details_changed_at', { withTimezone: true }),
    lastSuccessfulTestAt: timestamp('last_successful_test_at', { withTimezone: true }),
    lastTestCapture: jsonb('last_test_capture').$type<IdentityProviderTestCapture>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    registrationIdUnique: uniqueIndex('identity_provider_registration_id_uniq').on(
      t.registrationId
    ),
  })
)

/**
 * Verified SSO domains for the workspace.
 *
 * Each row pairs an email domain with the workspace's OIDC IdP:
 *  - `verified_at` null = pending DNS verification.
 *  - `verified_at` non-null = routes emails at this domain to SSO.
 *  - `enforced=true` = hard-binds emails at this domain to SSO (blocks
 *    password / magic-link / non-SSO OAuth).
 *
 * Single-workspace per deployment so no settings_id FK is needed. The
 * UNIQUE constraint on `name` keeps each domain on one row regardless
 * of pending/verified state.
 */
export const ssoVerifiedDomain = pgTable(
  'sso_verified_domain',
  {
    id: typeIdWithDefault('domain')('id').primaryKey(),
    /** Canonical lowercase ASCII FQDN — `normalizeDomain` output. */
    name: text('name').notNull(),
    /** Random base32-ish token; intentionally public via DNS TXT. */
    verificationToken: text('verification_token').notNull(),
    /** Null until DNS lookup confirms the TXT record. */
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    /** When true: emails at this domain are hard-bound to SSO. */
    enforced: boolean('enforced').notNull().default(false),
    /**
     * Owning identity provider. Nullable during migration — existing
     * domains stay unlinked until the backfill (Task 9) attaches them.
     * Cascades so removing a provider clears its domain bindings.
     */
    providerId: typeIdColumnNullable('idp')('provider_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // Named to match the constraint the SQL migration created.
    providerFk: foreignKey({
      name: 'sso_verified_domain_provider_id_fk',
      columns: [t.providerId],
      foreignColumns: [identityProvider.id],
    }).onDelete('cascade'),
    nameUnique: uniqueIndex('sso_verified_domain_name_unique').on(t.name),
  })
)

/**
 * Metadata for service principals (discriminated union by kind)
 */
export type ServiceMetadata =
  | { kind: 'integration'; integrationType: string; integrationId?: string }
  | {
      kind: 'api_key'
      apiKeyId: string
      /** Personal keys created before these fields use their original role preset. */
      issuedRole?: 'admin' | 'member'
      permissionsAtIssue?: string[]
    }

/**
 * Principal table - Unified identity for all actor types
 *
 * All actors have a principal record with a role:
 * - 'admin': Full administrative access, can manage settings and team
 * - 'member': Team member access, can manage feedback
 * - 'user': Portal user access only, can vote/comment on public portal
 *
 * Principal types:
 * - 'user': Identified customer human with a userId pointing to the user table
 * - 'anonymous': Unidentified visitor
 * - 'service': Integration or API key actor (userId is null)
 * - 'support': Cloud platform-support admin with a user row (can hold a session)
 *   that is not a customer human — omitted from seats, membership sync, and
 *   customer directories. Role still governs /admin privilege.
 *
 * The role determines access level: admin/member can access /admin dashboard,
 * while 'user' role can only interact with the public portal.
 */
export const principal = pgTable(
  'principal',
  {
    id: typeIdWithDefault('principal')('id').primaryKey(),
    // Nullable: null for service principals (API keys, integrations)
    userId: typeIdColumnNullable('user')('user_id').references(() => user.id, {
      onDelete: 'cascade',
    }),
    // Unified roles: 'admin' | 'member' | 'user'
    // 'user' role = portal users (public portal access only, no admin dashboard)
    role: text('role').default('member').notNull(),
    // Principal type: 'user' | 'anonymous' | 'service' | 'support'
    type: text('type').default('user').notNull(),
    // Display name — always populated (humans synced from user.name, service principals set on creation)
    displayName: text('display_name'),
    // Avatar URL — OAuth/external avatar URLs (humans synced from user.image)
    avatarUrl: text('avatar_url'),
    // Avatar storage key — S3 key for uploaded avatars (humans synced from user.imageKey)
    avatarKey: text('avatar_key'),
    // Metadata for service principals (discriminated union by kind)
    serviceMetadata: jsonb('service_metadata').$type<ServiceMetadata | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    /**
     * Last time this principal completed an SSO sign-in (Better-Auth
     * generic-OAuth callback with providerId='sso' creating a new
     * session). Read by the SSO-enforcement bootstrap guard to refuse
     * enabling enforcement without a recent SSO sign-in window — stops
     * an admin who only signed in via magic-link from locking themselves
     * out. Null = never signed in via SSO. Written by the OIDC callback
     * hooks.after middleware (`/callback/:id`).
     */
    lastSsoSignInAt: timestamp('last_sso_sign_in_at', { withTimezone: true }),
    // A reachable address for a principal whose account email cannot receive
    // mail. Two populations arrive here:
    //   - an anonymous visitor, captured in the messenger by an agent, so an
    //     offline reply can reach them across conversations. Agent-only: the
    //     principal stays anonymous and this is never shown back to them.
    //   - a signed-in person whose identity provider released no address, so
    //     their account holds a minted placeholder. They supply this one
    //     themselves and confirm it by mail before it is written.
    // Delivery precedence lives in `resolveReplyRecipient`, which places this
    // above the per-conversation capture and below a real account email.
    contactEmail: text('contact_email'),
    // Manual agent availability override: 'online' (default — route chats to me)
    // vs 'away' (connected but opted out of routing). The presence TTL handles
    // auto-offline; this is the explicit opt-out, persisted across sessions.
    chatAvailability: text('chat_availability', { enum: ['online', 'away'] })
      .notNull()
      .default('online'),
    // The B2B company this person belongs to (support platform §4.4). Soft-owned
    // FK: set null on company delete so people are never orphaned. Filled on
    // anonymous-to-identified merge via the contact_email rule (user wins,
    // source only fills a gap).
    companyId: typeIdColumnNullable('company')('company_id').references(() => companies.id, {
      onDelete: 'set null',
    }),
    testOwnerPrincipalId: typeIdColumnNullable('principal')('test_owner_principal_id'),
    // Blocking (support platform §4.6). `blocked_at` = when the person was
    // blocked (null = not blocked, the enforcement flag); `blocked_by_principal_id`
    // = the team actor who blocked them. The FK is self-referential and set-null
    // so removing the actor never clears a live block on its own. Guards keep
    // team members and service principals from ever being blocked.
    blockedAt: timestamp('blocked_at', { withTimezone: true }),
    blockedByPrincipalId: typeIdColumnNullable('principal')('blocked_by_principal_id'),
  },
  (table) => [
    foreignKey({
      name: 'principal_test_owner_principal_id_principal_id_fk',
      columns: [table.testOwnerPrincipalId],
      foreignColumns: [table.id],
    }).onDelete('cascade'),
    uniqueIndex('principal_test_owner_idx')
      .on(table.testOwnerPrincipalId)
      .where(sql`test_owner_principal_id IS NOT NULL`),
    // Self-referential blocking actor FK; named to match the SQL migration.
    foreignKey({
      name: 'principal_blocked_by_principal_id_principal_id_fk',
      columns: [table.blockedByPrincipalId],
      foreignColumns: [table.id],
    }).onDelete('set null'),
    // Ensure one principal record per human user (partial index excludes service principals)
    uniqueIndex('principal_user_idx')
      .on(table.userId)
      .where(sql`user_id IS NOT NULL`),
    // Lookups by contact email (only the rows that have one).
    index('principal_contact_email_idx')
      .on(table.contactEmail)
      .where(sql`contact_email IS NOT NULL`),
    // Index for filtering by principal type
    index('principal_type_idx').on(table.type),
    // Composite index for user listings filtered by role, with or without a
    // date filter (e.g. portal users by join date)
    index('principal_role_created_at_idx').on(table.role, table.createdAt),
    // RI-lookup protection: principal deletion checks blocked_by references
    // against this table itself.
    index('principal_blocked_by_idx')
      .on(table.blockedByPrincipalId)
      .where(sql`"blocked_by_principal_id" IS NOT NULL`),
    // Case-insensitive prefix search for the @-mention typeahead;
    // text_pattern_ops lets the planner use it for LIKE 'prefix%'.
    index('principal_displayname_lower_idx').using(
      'btree',
      sql`lower(display_name) text_pattern_ops`
    ),
    index('principal_display_name_trgm_idx')
      .using('gin', sql`${table.displayName} gin_trgm_ops`)
      .where(sql`${table.displayName} IS NOT NULL`),
    // Company -> people lookups (sidebar roster, member counts).
    index('principal_company_id_idx')
      .on(table.companyId)
      .where(sql`"company_id" IS NOT NULL`),
  ]
)

export const invitation = pgTable(
  'invitation',
  {
    id: typeIdWithDefault('invite')('id').primaryKey(),
    email: text('email').notNull(),
    name: text('name'),
    role: text('role'),
    /**
     * Custom-role grant carried by a team invite: accept maps it onto
     * role='member' plus a workspace assignment. Null = the legacy role text
     * alone. SET NULL on role deletion, so a pending invite degrades to its
     * plain legacy role.
     */
    roleId: typeIdColumnNullable('role')('role_id').references(() => roles.id, {
      onDelete: 'set null',
    }),
    status: text('status').default('pending').notNull(),
    /**
     * Discriminates team invitations from portal-access invitations.
     * 'team'   — sent via the team/members settings page (original behaviour).
     * 'portal' — sent via the portal-access settings page to grant a specific
     *            person access to a private portal.
     *
     * Every query against this table MUST filter on `kind` so that a portal
     * invite for an email never leaks into the team-invite UI and vice versa.
     */
    kind: text('kind').$type<'team' | 'portal'>().notNull().default('team'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    lastSentAt: timestamp('last_sent_at', { withTimezone: true }),
    /**
     * The personal message of a held portal invitation (status 'held': over
     * the workspace's daily invitation limit, not emailed yet). Kept until the
     * invitation is sent, then cleared. Null for every other invitation.
     */
    heldMessage: text('held_message'),
    /**
     * The set of `verification.identifier` magic-link tokens minted for this
     * invite (one per send/resend/copy). Cancel revokes every token in the set,
     * so no link can outlive the invite — even one minted during a resend's
     * send window or after a worker restart. Tokens are single-use and expire
     * with the invite, so the set stays small and self-pruning.
     */
    magicLinkTokens: text('magic_link_tokens')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    inviterId: typeIdColumn('user')('inviter_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (table) => [
    // Index for duplicate invitation checks (legacy — kept for backward compatibility)
    index('invitation_email_status_idx').on(table.email, table.status),
    // Composite index for kind-discriminated lookup paths
    index('invitation_email_kind_status_idx').on(table.email, table.kind, table.status),
    // Backs the daily invite-sweep: `kind IN (...) AND status='pending'
    // AND expires_at < now()`. The existing email-leading indexes can't
    // serve this query — sweep would seq-scan as the table grows.
    // Partial-on-pending keeps the index footprint small (terminal
    // rows dominate over time).
    index('invitation_pending_expires_idx')
      .on(table.kind, table.expiresAt)
      .where(sql`status = 'pending'`),
  ]
)

/**
 * One row for every portal invitation email: the first send, each resend and
 * each release of a held invitation. The daily invitation limit
 * (`portalInvitesPerDay`) counts these rows, so a resend takes a place of its
 * own. No foreign key: a send still counts after its invitation is gone. Rows
 * older than the limit's window are pruned.
 */
export const portalInviteSends = pgTable(
  'portal_invite_sends',
  {
    invitationId: typeIdColumn('invite')('invitation_id').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ name: 'portal_invite_sends_pk', columns: [table.invitationId, table.sentAt] }),
    index('portal_invite_sends_sent_at_idx').on(table.sentAt),
  ]
)

/**
 * One row for every team invitation email: the first send and each resend. The
 * daily team invitation limit (`teamInvitesPerDay`) counts these rows, so
 * canceling an invitation does not make room for another. No foreign key: a
 * send still counts after its invitation is gone.
 */
export const teamInviteSends = pgTable(
  'team_invite_sends',
  {
    invitationId: typeIdColumn('invite')('invitation_id').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ name: 'team_invite_sends_pk', columns: [table.invitationId, table.sentAt] }),
    index('team_invite_sends_sent_at_idx').on(table.sentAt),
  ]
)

/**
 * JWKS table - JSON Web Key Sets for JWT signing/verification
 * Used by the jwt() plugin for token signing keys
 */
export const jwks = pgTable('jwks', {
  id: text('id').primaryKey(),
  publicKey: text('public_key').notNull(),
  privateKey: text('private_key').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  // Better Auth 1.7 jwt() plugin — optional, but the schema check requires the columns.
  alg: text('alg'),
  crv: text('crv'),
})

/**
 * OAuth Client table - Registered OAuth 2.1 clients (e.g., Claude Code, MCP clients)
 * Created via dynamic client registration or admin management
 */
export const oauthClient = pgTable('oauth_client', {
  id: text('id').primaryKey(),
  clientId: text('client_id').notNull().unique(),
  clientSecret: text('client_secret'),
  disabled: boolean('disabled').default(false),
  skipConsent: boolean('skip_consent'),
  enableEndSession: boolean('enable_end_session'),
  scopes: text('scopes').array(),
  userId: typeIdColumn('user')('user_id').references(() => user.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  // Client metadata
  name: text('name'),
  uri: text('uri'),
  icon: text('icon'),
  contacts: text('contacts').array(),
  tos: text('tos'),
  policy: text('policy'),
  softwareId: text('software_id'),
  softwareVersion: text('software_version'),
  softwareStatement: text('software_statement'),
  // OAuth configuration
  redirectUris: text('redirect_uris').array().notNull(),
  postLogoutRedirectUris: text('post_logout_redirect_uris').array(),
  tokenEndpointAuthMethod: text('token_endpoint_auth_method'),
  grantTypes: text('grant_types').array(),
  responseTypes: text('response_types').array(),
  public: boolean('public'),
  type: text('type'),
  requirePKCE: boolean('require_pkce'),
  referenceId: text('reference_id'),
  metadata: jsonb('metadata'),
  // Better Auth 1.7 columns. `public` / `type` stay for expand-only rollback;
  // 1.7 reads `applicationType` and `tokenEndpointAuthMethod` instead.
  clientDiscoveryId: text('client_discovery_id'),
  subjectType: text('subject_type'),
  clientCredentialsScopes: text('client_credentials_scopes').array().default([]),
  backchannelLogoutUri: text('backchannel_logout_uri'),
  backchannelLogoutSessionRequired: boolean('backchannel_logout_session_required'),
  applicationType: text('application_type'),
  jwks: text('jwks'),
  jwksUri: text('jwks_uri'),
  dpopBoundAccessTokens: boolean('dpop_bound_access_tokens').default(false),
})

/**
 * OAuth Refresh Token table - Long-lived tokens for token refresh
 */
export const oauthRefreshToken = pgTable(
  'oauth_refresh_token',
  {
    id: text('id').primaryKey(),
    token: text('token').notNull().unique(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    sessionId: text('session_id').references(() => session.id, { onDelete: 'set null' }),
    userId: typeIdColumn('user')('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    referenceId: text('reference_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }),
    revoked: timestamp('revoked', { withTimezone: true }),
    authTime: timestamp('auth_time', { withTimezone: true }),
    scopes: text('scopes').array().notNull(),
    authorizationCodeId: text('authorization_code_id'),
    resources: text('resources').array(),
    requestedUserInfoClaims: text('requested_user_info_claims').array(),
    rotatedAt: timestamp('rotated_at', { withTimezone: true }),
    rotationReplayResponse: text('rotation_replay_response'),
    rotationReplayExpiresAt: timestamp('rotation_replay_expires_at', { withTimezone: true }),
    confirmation: jsonb('confirmation'),
  },
  (table) => [
    // Serves the grace-heal successor lookup (auth/refresh-grace.ts) and
    // better-auth's family revocation listing.
    index('oauth_refresh_token_client_user_created_idx').on(
      table.clientId,
      table.userId,
      table.createdAt
    ),
    // FK RI-lookup protection: session logout/expiry and user deletion
    // check these columns on every referenced-row delete.
    index('oauth_refresh_token_session_id_idx').on(table.sessionId),
    index('oauth_refresh_token_user_id_idx').on(table.userId),
    index('oauth_refresh_token_authorization_code_id_idx').on(table.authorizationCodeId),
  ]
)

/**
 * OAuth Access Token table - Short-lived tokens for API access
 */
export const oauthAccessToken = pgTable(
  'oauth_access_token',
  {
    id: text('id').primaryKey(),
    token: text('token').unique(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    sessionId: text('session_id').references(() => session.id, { onDelete: 'set null' }),
    userId: typeIdColumn('user')('user_id').references(() => user.id, { onDelete: 'cascade' }),
    referenceId: text('reference_id'),
    refreshId: text('refresh_id').references(() => oauthRefreshToken.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }),
    scopes: text('scopes').array().notNull(),
    authorizationCodeId: text('authorization_code_id'),
    resources: text('resources').array(),
    requestedUserInfoClaims: text('requested_user_info_claims').array(),
    revoked: timestamp('revoked', { withTimezone: true }),
    confirmation: jsonb('confirmation'),
  },
  (table) => [
    // FK RI-lookup protection: session logout/expiry, refresh-token
    // rotation, and user deletion check these columns on every
    // referenced-row delete.
    index('oauth_access_token_session_id_idx').on(table.sessionId),
    index('oauth_access_token_user_id_idx').on(table.userId),
    index('oauth_access_token_refresh_id_idx').on(table.refreshId),
    index('oauth_access_token_authorization_code_id_idx').on(table.authorizationCodeId),
  ]
)

/**
 * OAuth Consent table - Records of user consent for OAuth client scopes
 */
export const oauthConsent = pgTable('oauth_consent', {
  id: text('id').primaryKey(),
  clientId: text('client_id')
    .notNull()
    .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
  userId: typeIdColumn('user')('user_id').references(() => user.id, { onDelete: 'cascade' }),
  referenceId: text('reference_id'),
  scopes: text('scopes').array().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  resources: text('resources').array(),
  requestedUserInfoClaims: text('requested_user_info_claims').array(),
})

/**
 * Protected resource the AS issues tokens for (RFC 8707). Seeded from
 * Better Auth 1.7 `resources` config.
 */
export const oauthResource = pgTable('oauth_resource', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull().unique(),
  name: text('name').notNull(),
  accessTokenTtl: integer('access_token_ttl'),
  refreshTokenTtl: integer('refresh_token_ttl'),
  signingAlgorithm: text('signing_algorithm'),
  signingKeyId: text('signing_key_id'),
  allowedScopes: text('allowed_scopes').array(),
  customClaims: jsonb('custom_claims'),
  dpopBoundAccessTokensRequired: boolean('dpop_bound_access_tokens_required').default(false),
  disabled: boolean('disabled').default(false),
  createdAt: timestamp('created_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  policyVersion: integer('policy_version').default(1),
  metadata: jsonb('metadata'),
})

/**
 * Client ↔ resource linkage. Authoritative only when
 * `enforcePerClientResources` is true; we keep the flag off for DCR.
 */
export const oauthClientResource = pgTable(
  'oauth_client_resource',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    // Better Auth stores the resource identifier (RFC 8707 URL) here, not
    // oauth_resource.id — DCR inserts `resourceId: "https://…/api/mcp"`.
    resourceId: text('resource_id')
      .notNull()
      .references(() => oauthResource.identifier, { onDelete: 'cascade' }),
    metadata: jsonb('metadata'),
    createdAt: timestamp('created_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('oauth_client_resource_client_resource_uidx').on(table.clientId, table.resourceId),
    index('oauth_client_resource_client_id_idx').on(table.clientId),
    index('oauth_client_resource_resource_id_idx').on(table.resourceId),
  ]
)

/**
 * Single-use `private_key_jwt` client-assertion `jti` digest. Row id is the
 * digest; insert collision is the replay reject.
 */
export const oauthClientAssertion = pgTable('oauth_client_assertion', {
  id: text('id').primaryKey(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
})

/**
 * Device authorization grant (RFC 8628): a pending device sign-in, bound to the
 * OAuth client and resources it asked for. Written and consumed by Better
 * Auth's device-authorization plugin.
 */
export const deviceCode = pgTable(
  'device_code',
  {
    id: text('id').primaryKey(),
    deviceCode: text('device_code').notNull(),
    userCode: text('user_code').notNull(),
    userId: typeIdColumnNullable('user')('user_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    status: text('status').notNull(),
    lastPolledAt: timestamp('last_polled_at', { withTimezone: true }),
    pollingInterval: integer('polling_interval'),
    clientId: text('client_id'),
    scope: text('scope'),
    resources: text('resources').array(),
    oauthClientId: text('oauth_client_id'),
  },
  (table) => [
    foreignKey({
      name: 'device_code_user_id_fkey',
      columns: [table.userId],
      foreignColumns: [user.id],
    }).onDelete('cascade'),
    uniqueIndex('device_code_device_code_idx').on(table.deviceCode),
    uniqueIndex('device_code_user_code_idx').on(table.userCode),
    index('device_code_user_id_idx').on(table.userId),
    index('device_code_expires_at_idx').on(table.expiresAt),
  ]
)

// Relations for Drizzle relational queries (enables experimental joins)
export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account),
  principals: many(principal),
  invitations: many(invitation),
  oauthClients: many(oauthClient),
  oauthRefreshTokens: many(oauthRefreshToken),
  oauthAccessTokens: many(oauthAccessToken),
  oauthConsents: many(oauthConsent),
}))

export const sessionRelations = relations(session, ({ one, many }) => ({
  user: one(user, {
    fields: [session.userId],
    references: [user.id],
  }),
  oauthRefreshTokens: many(oauthRefreshToken),
  oauthAccessTokens: many(oauthAccessToken),
}))

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, {
    fields: [account.userId],
    references: [user.id],
  }),
}))

// Settings is a singleton table in single-workspace mode, no relations needed
export const settingsRelations = relations(settings, () => ({}))

export const principalRelations = relations(principal, ({ one, many }) => ({
  user: one(user, {
    fields: [principal.userId],
    references: [user.id],
  }),
  company: one(companies, {
    fields: [principal.companyId],
    references: [companies.id],
  }),
  createdApiKeys: many(apiKeys, { relationName: 'apiKeyCreator' }),
  apiKey: many(apiKeys, { relationName: 'apiKeyPrincipal' }),
  connectedIntegrations: many(integrations, { relationName: 'integrationConnector' }),
  integration: many(integrations, { relationName: 'integrationPrincipal' }),
}))

export const invitationRelations = relations(invitation, ({ one }) => ({
  inviter: one(user, {
    fields: [invitation.inviterId],
    references: [user.id],
  }),
}))

export const oauthClientRelations = relations(oauthClient, ({ one, many }) => ({
  user: one(user, {
    fields: [oauthClient.userId],
    references: [user.id],
  }),
  oauthRefreshTokens: many(oauthRefreshToken),
  oauthAccessTokens: many(oauthAccessToken),
  oauthConsents: many(oauthConsent),
  oauthClientResources: many(oauthClientResource),
}))

export const oauthResourceRelations = relations(oauthResource, ({ many }) => ({
  oauthClientResources: many(oauthClientResource),
}))

export const oauthClientResourceRelations = relations(oauthClientResource, ({ one }) => ({
  oauthClient: one(oauthClient, {
    fields: [oauthClientResource.clientId],
    references: [oauthClient.clientId],
  }),
  oauthResource: one(oauthResource, {
    fields: [oauthClientResource.resourceId],
    references: [oauthResource.identifier],
  }),
}))

export const oauthRefreshTokenRelations = relations(oauthRefreshToken, ({ one, many }) => ({
  oauthClient: one(oauthClient, {
    fields: [oauthRefreshToken.clientId],
    references: [oauthClient.clientId],
  }),
  session: one(session, {
    fields: [oauthRefreshToken.sessionId],
    references: [session.id],
  }),
  user: one(user, {
    fields: [oauthRefreshToken.userId],
    references: [user.id],
  }),
  oauthAccessTokens: many(oauthAccessToken),
}))

export const oauthAccessTokenRelations = relations(oauthAccessToken, ({ one }) => ({
  oauthClient: one(oauthClient, {
    fields: [oauthAccessToken.clientId],
    references: [oauthClient.clientId],
  }),
  session: one(session, {
    fields: [oauthAccessToken.sessionId],
    references: [session.id],
  }),
  user: one(user, {
    fields: [oauthAccessToken.userId],
    references: [user.id],
  }),
  oauthRefreshToken: one(oauthRefreshToken, {
    fields: [oauthAccessToken.refreshId],
    references: [oauthRefreshToken.id],
  }),
}))

export const oauthConsentRelations = relations(oauthConsent, ({ one }) => ({
  oauthClient: one(oauthClient, {
    fields: [oauthConsent.clientId],
    references: [oauthClient.clientId],
  }),
  user: one(user, {
    fields: [oauthConsent.userId],
    references: [user.id],
  }),
}))

/**
 * Widget origin session marker table.
 *
 * Records sessions that were created via the widget OTT handoff route
 * (`/auth/widget-handoff?ott=...`). The portal access evaluator requires
 * a row here before granting the `widget` reason — prevents any
 * self-registered portal user from sneaking in via that grant branch.
 *
 * PK on session_id is the lookup key (one row per session at most).
 * Index on user_id supports cleanup of orphaned rows when a user's
 * sessions expire.
 */
export const widgetOriginSession = pgTable(
  'widget_origin_session',
  {
    sessionId: text('session_id').primaryKey(),
    userId: text('user_id').notNull(),
    markedAt: timestamp('marked_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('widget_origin_session_user_id_idx').on(table.userId)]
)

/**
 * Widget identification provenance table.
 *
 * Records, for each session minted by `/api/widget/identify`, whether
 * the identity claim was HMAC-verified (verified-token path) or
 * unverified (email-capture path). The handoff route reads this to
 * decide whether to insert a `widget_origin_session` marker — only
 * HMAC-verified sessions are allowed to upgrade into the widget
 * portal-access grant.
 *
 * Without this row, the portal gate would only know the workspace's
 * *current* `identifyVerificationEnabled` setting, not whether the
 * specific session was ever HMAC-verified — letting a session created
 * during an unverified window keep portal access after the admin turns
 * verification on, and letting any BA session that minted a generic
 * OTT walk through the handoff.
 *
 * Upsert semantics: re-identifying the same session demotes (or
 * promotes) hmac_verified to reflect the latest identify path. A
 * session that loses HMAC verification on re-identify must lose the
 * trust it carries.
 */
export const widgetIdentifiedSession = pgTable('widget_identified_session', {
  sessionId: text('session_id').primaryKey(),
  hmacVerified: boolean('hmac_verified').notNull(),
  identifiedAt: timestamp('identified_at', { withTimezone: true }).defaultNow().notNull(),
})
