import { useIntl } from 'react-intl'
import { useState } from 'react'
import { useRouter } from '@tanstack/react-router'
import { useIsMutating, useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { MethodRow } from '@/components/admin/settings/auth-shared/method-row'
import { OAuthProviderGrid } from '@/components/admin/settings/auth-shared/oauth-provider-grid'
import { AuthProviderCredentialsDialog } from '@/components/admin/settings/portal-auth/auth-provider-credentials-dialog'
import { SettingRows } from '@/components/admin/settings/setting-row'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { AUTOSAVE } from '@/lib/client/autosave'
import { WarningBox } from '@/components/shared/warning-box'
import { IdentityProvidersSection } from '@/components/admin/settings/security/identity-providers/provider-list'
import { countEnabledAuthMethods } from '@/components/admin/settings/security/auth-method-count'
import { settingsQueries } from '@/lib/client/queries/settings'
import { AUTH_PROVIDERS } from '@/lib/shared/auth-providers'
import { effectiveSignInMethods, isSignInMethodEnabled } from '@/lib/shared/signin-methods'
import { updateAuthConfigFn } from '@/lib/server/functions/settings'
import type { AuthConfig } from '@/lib/shared/types/settings'

type AuthConfigPatch = NonNullable<Parameters<typeof updateAuthConfigFn>[0]>['data']

/** Every sign-in save, so any copy of the tab knows one is on its way. */
const AUTH_CONFIG_SAVE_KEY = ['settings', 'authConfig', 'save'] as const

/** The config as it reads once `patch` is saved. */
function withPatch(config: AuthConfig, patch: AuthConfigPatch): AuthConfig {
  const required = patch.twoFactor?.required
  return {
    ...config,
    ...(patch.oauth && { oauth: { ...config.oauth, ...patch.oauth } as AuthConfig['oauth'] }),
    ...(required !== undefined && { twoFactor: { ...config.twoFactor, required } }),
  }
}

interface SignInProvidersTabProps {
  credentialStatus: Record<string, boolean> & { _emailConfigured?: boolean }
  customOidcProviderTier: boolean
  /** Single sign-on works right now: the plan has it, or it keeps working
   *  through a plan limits grace. Defaults to the tier flag. */
  ssoLive?: boolean
}

/**
 * Sign-in providers tab — the third top-level tab on /authentication.
 *
 * One toggle per provider. SSO enforcement on /sso is the team-side
 * lockdown; any enabled provider here is a valid entry path for both
 * the portal and the admin team sign-in (subject to the access rules
 * on the Portal access tab + SSO enforcement on the Team access tab).
 *
 * All toggles write to `authConfig.oauth` — a single unified config that
 * governs sign-in for both the portal and the admin team surface.
 * `isSignInMethodEnabled` applies the correct defaults at display time:
 * password is ON unless explicitly disabled; magic-link and social providers
 * are opt-in (OFF unless explicitly true).
 */
export function SignInProvidersTab({
  credentialStatus,
  customOidcProviderTier,
  ssoLive = customOidcProviderTier,
}: SignInProvidersTabProps) {
  const intl = useIntl()
  const router = useRouter()
  const queryClient = useQueryClient()

  // ---------- Unified state ----------
  // The switches show the cached auth config, which a save updates as soon as
  // it starts, so a copy of the tab mounted mid-save (after a tab switch or a
  // trip to another page) shows the choice too. isSignInMethodEnabled applies
  // the display defaults: password is ON when the key is absent, magic-link and
  // social providers are OFF unless explicitly true.
  const authConfigQuery = settingsQueries.authConfig()
  const teamAuthConfig = useSuspenseQuery(authConfigQuery).data
  const oauthState = (teamAuthConfig.oauth ?? {}) as Record<string, boolean | undefined>

  // Identity providers share the cache IdentityProvidersSection reads
  // (preloaded by the route loader). Counting enabled+configured ones here lets
  // the built-in / social toggles treat a working IdP as a valid fallback.
  const identityProviders = useSuspenseQuery(settingsQueries.identityProviders()).data ?? []

  const emailConfigured = credentialStatus._emailConfigured !== false
  const passwordEnabled = isSignInMethodEnabled(oauthState, 'password')
  const magicLinkEnabled = isSignInMethodEnabled(oauthState, 'magicLink')
  const twoFactorRequired = teamAuthConfig.twoFactor?.required === true
  // Set up but not live: email links stand in for single sign-on whatever the
  // switch says (see `effectiveSignInMethods`).
  const magicLinkStandsIn =
    !magicLinkEnabled &&
    isSignInMethodEnabled(
      effectiveSignInMethods({
        stored: oauthState,
        ssoLive,
        providersConfigured: identityProviders.some((p) => p.enabled && p.configured),
      }),
      'magicLink'
    )

  /** "Last method standing" guard — refuses to disable the only working
   *  sign-in method so visitors and team admins aren't locked out. The count
   *  spans all three surfaces (built-in, social, and the identity_provider
   *  table); `countEnabledAuthMethods` defines exactly what counts as usable. */
  const enabledMethodCount = countEnabledAuthMethods({
    oauthState,
    emailConfigured,
    credentialStatus,
    identityProviders,
    // IdPs only register (and so only count as a method) while single sign-on
    // is live; otherwise the email links that stand in for them count instead.
    ssoLive,
  })
  const isLastMethod = (id: string) => {
    if (!isSignInMethodEnabled(oauthState, id)) return false
    // Mirror the same usability filter the count uses — an enabled-but-
    // unusable row (magic link with no email config, social with no
    // credentials) shouldn't be treated as the "last working method"
    // because it isn't actually working.
    if (id === 'magicLink' && !emailConfigured) return false
    if (id !== 'password' && id !== 'magicLink' && id !== 'email' && !credentialStatus[id]) {
      return false
    }
    return enabledMethodCount === 1
  }

  /** Gate on what's actually *usable*: a `google: true` flag with no
   *  saved credential is shown as "Not configured" and doesn't count.
   *  When everything is off (or off + unusable), surface the warning
   *  banner — admins would otherwise have a portal that no one can
   *  sign into. */
  const noAuthEnabled = enabledMethodCount === 0

  // ---------- Save ----------
  // Every toggle is one autosave mutation against authConfig: the header shows
  // its status and a failure puts the cached config back and shows the one
  // toast. The server's refusals (last sign-in method, recovery codes required)
  // are rules the admin can act on, so the toast names them. The callbacks live
  // on the mutation, not the component, so they still run when the tab has
  // unmounted before the save answers.
  const persist = useMutation({
    mutationKey: AUTH_CONFIG_SAVE_KEY,
    meta: { ...AUTOSAVE, showServerMessage: true },
    mutationFn: (patch: AuthConfigPatch) => updateAuthConfigFn({ data: patch }),
    onMutate: async (patch) => {
      await queryClient.cancelQueries({ queryKey: authConfigQuery.queryKey, exact: true })
      const previous = queryClient.getQueryData(authConfigQuery.queryKey)
      if (previous) queryClient.setQueryData(authConfigQuery.queryKey, withPatch(previous, patch))
      return { previous }
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(authConfigQuery.queryKey, updated)
      void router.invalidate()
    },
    onError: (_error, _patch, context) => {
      if (context?.previous) queryClient.setQueryData(authConfigQuery.queryKey, context.previous)
    },
    // Held until the refetch settles, so the switches stay disabled until the
    // cache holds what the server stored. A refetch while another save is on
    // its way would show that save's switch as it was before it.
    onSettled: () => {
      if (queryClient.isMutating({ mutationKey: AUTH_CONFIG_SAVE_KEY }) > 1) return
      return queryClient.invalidateQueries({ queryKey: authConfigQuery.queryKey })
    },
  })

  /**
   * Toggling password / magic link writes to authConfig.oauth, the single
   * unified config for both portal and team sign-in. Disabling password while
   * 2FA enforcement is on cascades 2FA off in the same save so team members
   * aren't locked out (TOTP enrolls on top of a password).
   */
  const saveBuiltin = (key: 'password' | 'magicLink', value: boolean) => {
    const cascadeDisable2FA = key === 'password' && !value && twoFactorRequired
    persist.mutate({
      oauth: { [key]: value },
      ...(cascadeDisable2FA && { twoFactor: { required: false } }),
    })
  }

  /**
   * Toggling a social provider writes to authConfig.oauth, the single unified
   * config that gates the provider on both the portal and team sign-in
   * surfaces.
   */
  const saveOauthProvider = (providerId: string, checked: boolean) => {
    persist.mutate({ oauth: { [providerId]: checked } })
  }

  /**
   * Require-2FA is a team-side policy that builds on top of password
   * sign-in. Only writes to auth config (no portal side), and is
   * disabled when password is off (TOTP enrollment requires a password).
   */
  const saveTwoFactor = (checked: boolean) => {
    persist.mutate({ twoFactor: { required: checked } })
  }

  // ---------- Credentials dialog (shared across all providers) ----------
  const [configDialog, setConfigDialog] = useState<{
    credentialType: string
    providerId: string
    providerName: string
    helpUrl?: string
    fields: (typeof AUTH_PROVIDERS)[number]['platformCredentials']
  } | null>(null)

  const openConfigDialog = (provider: (typeof AUTH_PROVIDERS)[number]) => {
    const helpUrl = provider.platformCredentials.find((f) => f.helpUrl)?.helpUrl
    setConfigDialog({
      credentialType: provider.credentialType,
      providerId: provider.id,
      providerName: provider.name,
      helpUrl,
      fields: provider.platformCredentials,
    })
  }

  // Any sign-in save on its way, whichever copy of the tab started it.
  const busy = useIsMutating({ mutationKey: AUTH_CONFIG_SAVE_KEY }) > 0

  return (
    <div className="space-y-6">
      {noAuthEnabled && (
        <WarningBox
          variant="warning"
          title={intl.formatMessage({
            id: 'admin.settings.workspace.signInProvidersTab.noSignInMethod',
            defaultMessage: 'No sign-in method enabled',
          })}
          description={intl.formatMessage({
            id: 'admin.settings.workspace.signInProvidersTab.visitorsAndTeamAdmins',
            defaultMessage:
              "Visitors and team admins can't sign in. Enable at least one provider or configure an identity provider below.",
          })}
        />
      )}

      {/* Card 1: Built-in (password + magic link). Single toggle per row;
          writes to authConfig.oauth for both portal and team sign-in. */}
      <SettingsCard
        title={intl.formatMessage({
          id: 'admin.settings.workspace.signInProvidersTab.email',
          defaultMessage: 'Email',
        })}
        description={intl.formatMessage({
          id: 'admin.settings.workspace.signInProvidersTab.builtInSignIn',
          defaultMessage: 'Built-in sign-in for users.',
        })}
      >
        <SettingRows>
          <MethodRow
            label={intl.formatMessage({
              id: 'admin.settings.workspace.signInProvidersTab.password',
              defaultMessage: 'Password',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.workspace.signInProvidersTab.signInWithEmail',
              defaultMessage: 'Sign in with email and password.',
            })}
            checked={passwordEnabled}
            onCheckedChange={(v) => saveBuiltin('password', v)}
            disabled={busy || isLastMethod('password')}
          />
          {/* Nested under Password: 2FA enforcement builds on top of the password
              (TOTP enrols over it). The left rule and indent mark it as a child
              setting of the Password row, not a peer. */}
          <div className="ms-1 border-s-2 border-border/60 ps-4">
            <MethodRow
              muted={!passwordEnabled}
              label={intl.formatMessage({
                id: 'admin.settings.workspace.signInProvidersTab.requireTwoFactorAuthentication',
                defaultMessage: 'Require two-factor authentication',
              })}
              description={
                passwordEnabled
                  ? intl.formatMessage({
                      id: 'admin.settings.workspace.signInProvidersTab.twoFactorOn',
                      defaultMessage:
                        'Users must enter a code from their authenticator app after their password.',
                    })
                  : intl.formatMessage({
                      id: 'admin.settings.workspace.signInProvidersTab.twoFactorOff',
                      defaultMessage: 'Turn on Password sign-in to require a second factor.',
                    })
              }
              checked={twoFactorRequired}
              onCheckedChange={(v) => saveTwoFactor(v)}
              disabled={busy || !passwordEnabled}
            />
          </div>
          <MethodRow
            label={intl.formatMessage({
              id: 'admin.settings.workspace.signInProvidersTab.emailMagicLink',
              defaultMessage: 'Email magic link',
            })}
            description={
              !emailConfigured
                ? intl.formatMessage({
                    id: 'admin.settings.workspace.signInProvidersTab.configureEmail',
                    defaultMessage:
                      'Configure SMTP, Amazon SES or Resend to enable email delivery.',
                  })
                : magicLinkStandsIn
                  ? intl.formatMessage({
                      id: 'admin.settings.workspace.signInProvidersTab.magicLinkPaused',
                      defaultMessage:
                        'One-click link or 6-digit code by email. On while single sign-on is paused.',
                    })
                  : intl.formatMessage({
                      id: 'admin.settings.workspace.signInProvidersTab.magicLink',
                      defaultMessage: 'One-click link or 6-digit code by email.',
                    })
            }
            checked={magicLinkEnabled}
            onCheckedChange={(v) => saveBuiltin('magicLink', v)}
            disabled={busy || !emailConfigured || isLastMethod('magicLink')}
          />
        </SettingRows>
      </SettingsCard>

      {/* Card 2: Social sign-in. Configure credentials once; the toggle
          enables the provider on both portal and admin sign-in screens. */}
      <SettingsCard
        title={intl.formatMessage({
          id: 'admin.settings.workspace.signInProvidersTab.socialSignIn',
          defaultMessage: 'Social sign-in',
        })}
        description={intl.formatMessage({
          id: 'admin.settings.workspace.signInProvidersTab.letUsersSignIn',
          defaultMessage: 'Let users sign in with Google, GitHub, and more.',
        })}
      >
        <OAuthProviderGrid
          enabled={oauthState}
          credentialStatus={credentialStatus}
          isLastMethod={isLastMethod}
          saving={busy}
          onToggle={(id, checked) => saveOauthProvider(id, checked)}
          onConfigure={openConfigDialog}
          excludeProviderIds={['custom-oidc']}
        />
      </SettingsCard>

      {/* Card 3: Single sign-on (OIDC). One row per provider in the
          identity_provider table; editing a row opens the per-provider
          editor (connection + verified domains + visibility + role
          provisioning). Recovery codes — the break-glass for SSO — are
          nested inside this card. */}
      <IdentityProvidersSection
        tierEnabled={customOidcProviderTier}
        ssoLive={ssoLive}
        methods={{ oauthState, emailConfigured, credentialStatus }}
      />

      {configDialog && (
        <AuthProviderCredentialsDialog
          open={!!configDialog}
          onOpenChange={(open) => {
            if (!open) setConfigDialog(null)
          }}
          credentialType={configDialog.credentialType}
          providerId={configDialog.providerId}
          providerName={configDialog.providerName}
          helpUrl={configDialog.helpUrl}
          fields={configDialog.fields}
          isLastWorkingMethod={isLastMethod(configDialog.providerId)}
        />
      )}
    </div>
  )
}
