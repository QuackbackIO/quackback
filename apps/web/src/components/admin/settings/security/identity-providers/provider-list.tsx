/**
 * Single sign-on (OIDC) — the SSO card on the Sign-in tab. A multi-provider
 * list backed by the `identity_provider` table, with the account's recovery
 * codes (the SSO break-glass) nested at the bottom of the same card.
 *
 * Each row surfaces the domain→visibility rule as an enforced-domain badge —
 * the same label the end user meets at login. Adding or configuring a provider
 * leaves this page: /sso/new is the short create form and /sso/:id is the
 * provider's own page (connection, sign-in, accounts, claim mapping, removal).
 * When the custom-OIDC tier is off, the upgrade prompt sits above the list, or,
 * when a provider is still set up, a notice that email links stand in for it.
 * Enabled providers can still be switched off from the list, unless that would
 * leave no way in (with the tier off, a provider keeps the stand-in email links
 * on); turning one on, adding one, and opening its page need the tier. The recovery codes stay.
 */
import { FormattedMessage, useIntl } from 'react-intl'
import { lazy, Suspense, useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { LockClosedIcon, ShieldCheckIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { IdpLogo } from '@/components/icons/idp-provider-icons'
import { EmptyState } from '@/components/shared/empty-state'
import { NewButton } from '@/components/shared/new-button'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { SettingsList, SettingsListRow } from '@/components/admin/settings/settings-list'
import { settingsQueries } from '@/lib/client/queries/settings'
import { upsertIdentityProviderFn } from '@/lib/server/functions/sso'
import type { IdentityProvider } from '@/lib/server/domains/settings/identity-providers.service'
import { inferIdpKind, idpKindName } from '../idp-shortcuts'
import { RecoveryCodesSection } from '../sso/recovery-codes-section'
import { isProviderLastWayIn, type AuthMethodInputs } from '../auth-method-count'
import { SsoOffOnPlanNotice, SsoUpgradeNotice } from './sso-upgrade-notice'
import { toastError } from '@/lib/client/error-notice'

// Loaded only while a provider set up past the plan still works.
const SsoPausesNotice = lazy(() => import('./sso-pauses-notice'))

export function IdentityProvidersSection({
  tierEnabled,
  ssoLive = tierEnabled,
  methods,
}: {
  tierEnabled: boolean
  /** Single sign-on works right now: the plan has it, or it keeps working
   *  through a plan limits grace. Defaults to the tier flag. */
  ssoLive?: boolean
  /** The other sign-in methods (built-in and social). With the providers below
   *  they decide whether switching a provider off would leave no way in. */
  methods: Omit<AuthMethodInputs, 'identityProviders' | 'ssoLive'>
}) {
  const intl = useIntl()
  const providersQuery = useSuspenseQuery(settingsQueries.identityProviders())
  const providers = providersQuery.data ?? []
  const isLastWayIn = (providerId: string) =>
    isProviderLastWayIn({ ...methods, identityProviders: providers, ssoLive }, providerId)
  // Set up but not in the plan: it keeps working through a plan limits grace,
  // and once paused email links stand in for it.
  const setUp = !tierEnabled && providers.some((p) => p.enabled && p.configured)

  const createAction = (
    <NewButton noun="provider" asChild>
      <Link to="/admin/settings/security/sso/new">
        {intl.formatMessage({
          id: 'admin.settings.workspace.providerList.newProvider',
          defaultMessage: 'New provider',
        })}
      </Link>
    </NewButton>
  )

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.workspace.providerList.singleSignOnOidc',
        defaultMessage: 'Single sign-on (OIDC)',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.workspace.providerList.oktaAuth0MicrosoftEntra',
        defaultMessage: 'Okta, Auth0, Microsoft Entra ID, Keycloak, or any OpenID Connect IdP.',
      })}
      action={tierEnabled && providers.length > 0 ? createAction : undefined}
      flush
    >
      {!tierEnabled && (
        <div className="p-4 sm:p-6">
          {!setUp ? (
            <SsoUpgradeNotice />
          ) : ssoLive ? (
            <Suspense fallback={null}>
              <SsoPausesNotice />
            </Suspense>
          ) : (
            <SsoOffOnPlanNotice />
          )}
        </div>
      )}
      {providers.length === 0 ? (
        tierEnabled && (
          <EmptyState
            size="compact"
            icon={ShieldCheckIcon}
            title={intl.formatMessage({
              id: 'admin.settings.workspace.providerList.noProvidersYet',
              defaultMessage: 'No providers yet',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.workspace.providerList.addAnOidcProvider',
              defaultMessage:
                'Add an OIDC provider to let your team and end users sign in through it.',
            })}
            action={createAction}
          />
        )
      ) : (
        <SettingsList>
          {providers.map((provider) => (
            <ProviderRow
              key={provider.id}
              provider={provider}
              isOnlyMethod={isLastWayIn(provider.id)}
              tierEnabled={tierEnabled}
            />
          ))}
        </SettingsList>
      )}

      {/* Recovery codes nest here as a layout grouping for the Sign-in page,
          not a technical dependency: they're the account break-glass for when
          SSO is unavailable and also back up TOTP/2FA, so they stay shown
          regardless of the custom-OIDC tier. */}
      <div className="border-t border-border/50 p-4 sm:p-6">
        <RecoveryCodesSection />
      </div>
    </SettingsCard>
  )
}

function ProviderRow({
  provider,
  isOnlyMethod,
  tierEnabled,
}: {
  provider: IdentityProvider
  /** Switching it off would leave no way in (see `isProviderLastWayIn`). */
  isOnlyMethod: boolean
  tierEnabled: boolean
}) {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const upsert = useServerFn(upsertIdentityProviderFn)
  const [enabled, setEnabled] = useState(provider.enabled)
  const [pending, setPending] = useState(false)
  // Resync if the suspense query refetches with a server-side change.
  useEffect(() => setEnabled(provider.enabled), [provider.enabled])

  // Persisted choice wins; infer from the discovery URL only for legacy rows.
  const kind = provider.kind ?? inferIdpKind(provider.discoveryUrl)
  const verifiedDomains = provider.domains.filter((d) => d.verifiedAt)
  // Without the tier a provider can be switched off but not switched on.
  const needsTierToEnable = !tierEnabled && !enabled

  // Flip just the `enabled` flag in place. Resends the required identity
  // fields (registrationId/label/clientId) unchanged so the patch validator
  // is satisfied; every other column is left untouched by the server.
  const handleToggle = async (checked: boolean) => {
    setPending(true)
    setEnabled(checked)
    try {
      await upsert({
        data: {
          id: provider.id,
          registrationId: provider.registrationId,
          label: provider.label,
          clientId: provider.clientId,
          enabled: checked,
        },
      })
      await queryClient.invalidateQueries({
        queryKey: settingsQueries.identityProviders().queryKey,
      })
    } catch (err) {
      setEnabled(!checked)
      toastError(
        err,
        intl.formatMessage({
          id: 'admin.settings.workspace.providerList.updateFailed',
          defaultMessage: 'Could not update the provider.',
        })
      )
    } finally {
      setPending(false)
    }
  }

  return (
    <SettingsListRow
      leading={
        provider.logoUrl ? (
          <img
            src={provider.logoUrl}
            alt=""
            className="h-8 w-8 shrink-0 rounded-lg border border-border object-cover"
          />
        ) : (
          <IdpLogo kind={kind} className="h-8 w-8 shrink-0" iconClassName="h-[18px] w-[18px]" />
        )
      }
      title={<span dir="auto">{provider.label}</span>}
      meta={
        <span className="flex flex-wrap items-center gap-1.5">
          <span>{idpKindName(kind, intl)}</span>
          {verifiedDomains.map((d) => (
            <Badge
              key={d.id}
              size="sm"
              variant={d.enforced ? 'success' : 'secondary'}
              {...(d.enforced
                ? {
                    title: intl.formatMessage(
                      {
                        id: 'admin.settings.workspace.providerList.enforcedFor',
                        defaultMessage: 'SSO enforced for {domain}',
                      },
                      { domain: d.name }
                    ),
                  }
                : {})}
            >
              {d.enforced && <LockClosedIcon className="shrink-0" />}
              {d.name}
              {d.enforced && (
                <span className="ms-0.5">
                  <FormattedMessage
                    id="admin.settings.workspace.providerList.enforced"
                    defaultMessage="enforced"
                  />
                </span>
              )}
            </Badge>
          ))}
        </span>
      }
      trailing={
        <>
          <span
            className="inline-flex"
            title={
              isOnlyMethod
                ? intl.formatMessage({
                    id: 'admin.settings.workspace.providerList.oneMethod',
                    defaultMessage: 'At least one sign-in method must stay enabled.',
                  })
                : needsTierToEnable
                  ? intl.formatMessage({
                      id: 'admin.settings.workspace.providerList.enterpriseFeature',
                      defaultMessage: 'Single sign-on is an Enterprise feature.',
                    })
                  : undefined
            }
          >
            <Switch
              checked={enabled}
              onCheckedChange={(v) => void handleToggle(v)}
              disabled={pending || isOnlyMethod || needsTierToEnable}
              aria-label={intl.formatMessage(
                {
                  id: 'admin.settings.workspace.providerList.enable',
                  defaultMessage: 'Enable {provider}',
                },
                { provider: provider.label }
              )}
            />
          </span>
          {tierEnabled && (
            <Button type="button" size="sm" variant="outline" asChild>
              <Link
                to="/admin/settings/security/sso/$providerId"
                params={{ providerId: provider.id }}
                aria-label={intl.formatMessage(
                  {
                    id: 'admin.settings.workspace.providerList.configureProvider',
                    defaultMessage: 'Configure {provider}',
                  },
                  { provider: provider.label }
                )}
              >
                <FormattedMessage
                  id="admin.settings.workspace.providerList.configure"
                  defaultMessage="Configure"
                />
              </Link>
            </Button>
          )}
        </>
      }
    />
  )
}
