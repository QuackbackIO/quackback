import { useIntl } from 'react-intl'
import { FORM_WIDTH_CLASS } from '@/components/admin/settings/settings-page'
import { useNavigate } from '@tanstack/react-router'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { PortalAuthTab } from './portal-auth-tab'
import { SignInProvidersTab } from './sign-in-providers-tab'
import { AuditLogPage } from './audit-log-page'
import { UpgradeScreen } from '@/components/admin/upgrade'
import type { AuthConfig, PortalConfig } from '@/lib/shared/types/settings'
import { AUTH_TABS, type AuthTab } from '@/lib/shared/authentication-tabs'

/**
 * The Access & Security page tabs split by concern, not by surface:
 *  - `portal-access` — who can view the portal (visibility, domains, invites, segments, widget)
 *  - `sign-in`       — authentication providers for both surfaces in one place
 *                       (password + 2FA enforcement, magic link, social, custom OIDC)
 *                       with per-surface toggles inline.
 *  - `audit-log`     — what admins changed (compliance review + CSV export).
 */
export type { AuthTab }

interface AuthSettingsProps {
  /** Current selected tab. URL-driven via `?tab=` so the choice is
   *  bookmarkable and the back button switches back. */
  tab: AuthTab
  /** The tabs this viewer has (authTabsFor); a tab they lack is not shown. */
  tabs?: readonly AuthTab[]
  /** Team-side auth config from settings.authConfig. */
  teamAuthConfig: AuthConfig
  /** Full portal config, for the visibility card inside PortalAuthTab; read only with that tab. */
  portalConfig?: PortalConfig
  credentialStatus: Record<string, boolean> & { _emailConfigured?: boolean }
  /** Tier flag for portal custom OIDC — passed through to <SignInProvidersTab>. */
  customOidcProviderTier: boolean
  /** Single sign-on works right now (see `getSsoLiveFn`). Defaults to the tier flag. */
  ssoLive?: boolean
  /** When false the audit tab stays mounted as an upgrade notice, not a throwing list. */
  auditEntitled: boolean
}

/**
 * Unified Authentication settings page.
 *
 * Two concern-scoped tabs sit on top of the same provider catalog and
 * `platform_credentials` rows. Selecting a tab shows the cards for that
 * concern; surface scope is communicated within the cards themselves
 * (e.g. per-surface toggles on the Sign-in tab).
 */
export function AuthSettings({
  tab,
  tabs = AUTH_TABS,
  teamAuthConfig,
  portalConfig,
  credentialStatus,
  customOidcProviderTier,
  ssoLive,
  auditEntitled,
}: AuthSettingsProps) {
  // No `from` — passes an absolute `to`, so binding the navigate hook
  // to a route would just append paths under TanStack Router's
  // relative-resolution rules. Same goes for useSearch.
  const navigate = useNavigate()

  const intl = useIntl()
  return (
    <Tabs
      value={tab}
      onValueChange={(next) => {
        // URL-driven tab state. `replace: true` so the back button
        // doesn't accumulate per-click history entries within the page.
        // Callback form preserves any other search params on the URL;
        // a literal `{ tab }` would silently strip them, breaking any
        // future deep-link that adds a sibling param like `?highlight=`.
        const nextTab = next as AuthTab
        void navigate({
          to: '/admin/settings/security/authentication',
          search: (prev) => ({ ...prev, tab: nextTab }),
          replace: true,
        })
      }}
      variant="line"
      className="space-y-6"
    >
      <TabsList className={FORM_WIDTH_CLASS}>
        {tabs.includes('portal-access') && (
          <TabsTrigger value="portal-access">
            {intl.formatMessage({
              id: 'admin.settings.workspace.authSettings.portalAccess',
              defaultMessage: 'Portal access',
            })}
          </TabsTrigger>
        )}
        <TabsTrigger value="sign-in">
          {intl.formatMessage({
            id: 'admin.settings.workspace.authSettings.signIn',
            defaultMessage: 'Sign-in',
          })}
        </TabsTrigger>
        {tabs.includes('audit-log') && (
          <TabsTrigger value="audit-log">
            {intl.formatMessage({
              id: 'admin.settings.workspace.authSettings.auditLog',
              defaultMessage: 'Audit log',
            })}
          </TabsTrigger>
        )}
      </TabsList>

      {tabs.includes('portal-access') && portalConfig && (
        <TabsContent value="portal-access">
          <PortalAuthTab portalConfig={portalConfig} teamOpenSignup={teamAuthConfig.openSignup} />
        </TabsContent>
      )}

      <TabsContent value="sign-in">
        <SignInProvidersTab
          initialTeamAuthConfig={teamAuthConfig}
          credentialStatus={credentialStatus}
          customOidcProviderTier={customOidcProviderTier}
          ssoLive={ssoLive}
        />
      </TabsContent>

      {tabs.includes('audit-log') && (
        <TabsContent value="audit-log">
          {auditEntitled ? <AuditLogPage /> : <UpgradeScreen entitlement="auditLog" />}
        </TabsContent>
      )}
    </Tabs>
  )
}
