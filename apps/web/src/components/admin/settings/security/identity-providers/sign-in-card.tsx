/**
 * Sign-in & access — the access decisions an admin makes on purpose: whether
 * the provider shows a button, whether first sign-in creates an account,
 * which domains route here, and whether those domains must use SSO. The role
 * an account gets is the Roles card's. None of these are inferred; a mis-set access rule is worse than an
 * extra switch.
 *
 * Domains save themselves (verification and enforcement are immediate,
 * server-checked actions); everything else here saves together.
 *
 * Two things are behind disclosures because most workspaces never touch them:
 * Sign-in appearance (display name and logo, both prefilled from the provider)
 * and Account options (signing in without an email address).
 */
import { FormattedMessage, useIntl } from 'react-intl'
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { SettingRow } from '@/components/admin/settings/setting-row'
import type { IdentityProvider } from '@/lib/server/domains/settings/identity-providers.service'
import { allowsMissingEmail } from '@/lib/shared/oidc-claim-mapping'
import { diffClaimMappingOperations } from '@/lib/shared/sso-claim-mapping-edit'
import { Disclosure } from './disclosure'
import { DomainsSection } from './domains-section'
import { IdentityProviderLogoUploader } from './identity-provider-logo-uploader'
import { mergeClaimMapping, reportMissingIdpFields, withAllowMissingEmail } from './provider-shared'
import { useProviderSave } from './use-provider-save'
import type { ProviderPatch } from './use-provider-save'

export function SignInCard({ provider }: { provider: IdentityProvider }) {
  const intl = useIntl()
  const { saving, save, saveClaimMapping } = useProviderSave(provider)
  const [showButton, setShowButton] = useState(provider.showButton)
  const [label, setLabel] = useState(provider.label)
  const [autoCreateUsers, setAutoCreateUsers] = useState(provider.autoCreateUsers)
  const storedAllowMissingEmail = allowsMissingEmail(provider.claimMapping)
  const [allowMissingEmail, setAllowMissingEmail] = useState(storedAllowMissingEmail)

  const patch: ProviderPatch = {
    showButton,
    label: label.trim(),
    autoCreateUsers,
  }
  const dirty =
    showButton !== provider.showButton ||
    label.trim() !== provider.label ||
    autoCreateUsers !== provider.autoCreateUsers ||
    allowMissingEmail !== storedAllowMissingEmail

  const handleSave = async () => {
    if (reportMissingIdpFields({ label }, intl)) return
    const ok = await save(
      patch,
      intl.formatMessage({
        id: 'admin.settings.workspace.signInCard.saved',
        defaultMessage: 'Sign-in settings saved.',
      })
    )
    if (!ok || allowMissingEmail === storedAllowMissingEmail) return
    // The missing-email policy lives in claim_mapping, so it is a second,
    // ops-based write. Existing role rules are untouched by it, which is why
    // any admin rule among them is acknowledged rather than re-confirmed here.
    const proposed = mergeClaimMapping(provider.claimMapping, {
      profile: withAllowMissingEmail(provider.claimMapping?.profile, allowMissingEmail),
    })
    await saveClaimMapping(
      {
        operations: diffClaimMappingOperations(provider.claimMapping, proposed),
        acknowledgeAdminRules: true,
      },
      intl.formatMessage({
        id: 'admin.settings.workspace.signInCard.saved',
        defaultMessage: 'Sign-in settings saved.',
      })
    )
  }

  return (
    <div id="signin" className="scroll-mt-6">
      <SettingsCard
        title={intl.formatMessage({
          id: 'admin.settings.workspace.signInCard.signInAccess',
          defaultMessage: 'Sign-in & access',
        })}
        contentClassName="space-y-6"
      >
        <div className="space-y-4">
          <SwitchRow
            label={intl.formatMessage({
              id: 'admin.settings.workspace.signInCard.showSignInButton',
              defaultMessage: 'Show sign-in button',
            })}
            checked={showButton}
            onChange={setShowButton}
            disabled={saving}
            description={
              !showButton && provider.domains.some((d) => d.verifiedAt)
                ? intl.formatMessage({
                    id: 'admin.settings.workspace.signInCard.stillSent',
                    defaultMessage:
                      'Users at a verified domain are still sent here from the email step.',
                  })
                : undefined
            }
          />

          <Disclosure
            title={intl.formatMessage({
              id: 'admin.settings.workspace.signInCard.signInAppearance',
              defaultMessage: 'Sign-in appearance',
            })}
            summary={
              label.trim()
                ? intl.formatMessage(
                    {
                      id: 'admin.settings.workspace.signInCard.signInWith',
                      defaultMessage: 'Sign in with {provider}',
                    },
                    { provider: label.trim() }
                  )
                : undefined
            }
          >
            <div className="space-y-2">
              <Label htmlFor="idp-label">
                <FormattedMessage
                  id="admin.settings.workspace.signInCard.displayName"
                  defaultMessage="Display name"
                />
              </Label>
              <Input
                id="idp-label"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                disabled={saving}
              />
              <p className="text-sm text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.workspace.signInCard.buttonReads"
                  defaultMessage={'The button reads “Sign in with {provider}”.'}
                  values={{ provider: label.trim() || provider.label }}
                />
              </p>
            </div>
            <div className="space-y-2">
              <Label>
                <FormattedMessage
                  id="admin.settings.workspace.signInCard.logo"
                  defaultMessage="Logo"
                />
              </Label>
              <IdentityProviderLogoUploader provider={provider} />
            </div>
          </Disclosure>
        </div>

        <div className="border-t border-border/40 pt-5">
          <SwitchRow
            label={intl.formatMessage({
              id: 'admin.settings.workspace.signInCard.createAccountsOnFirst',
              defaultMessage: 'Create accounts on first sign-in',
            })}
            checked={autoCreateUsers}
            onChange={setAutoCreateUsers}
            disabled={saving}
          />
        </div>

        <div className="border-t border-border/40 pt-5">
          <DomainsSection provider={provider} disabled={saving} />
        </div>

        <Disclosure
          title={intl.formatMessage({
            id: 'admin.settings.workspace.signInCard.accountOptions',
            defaultMessage: 'Account options',
          })}
          defaultOpen={storedAllowMissingEmail}
          summary={
            allowMissingEmail
              ? intl.formatMessage({
                  id: 'admin.settings.workspace.signInCard.withoutEmailAllowed',
                  defaultMessage: 'Sign-in without email allowed',
                })
              : undefined
          }
        >
          <div className="flex items-start gap-2 text-sm">
            <Checkbox
              checked={allowMissingEmail}
              onCheckedChange={(v) => setAllowMissingEmail(v === true)}
              disabled={saving}
              aria-label={intl.formatMessage({
                id: 'admin.settings.workspace.signInCard.letUsersSignIn',
                defaultMessage: 'Let users sign in without an email address',
              })}
              className="mt-0.5"
            />
            <span>
              <FormattedMessage
                id="admin.settings.workspace.signInCard.letUsersSignIn"
                defaultMessage="Let users sign in without an email address"
              />
              {allowMissingEmail && (
                <span className="mt-1 block text-muted-foreground">
                  <FormattedMessage
                    id="admin.settings.workspace.signInCard.theyGetAPermanent"
                    defaultMessage="They get a permanent placeholder address and are asked for a real one afterwards. Turning this off later does not change accounts that already have a placeholder."
                  />
                </span>
              )}
            </span>
          </div>
        </Disclosure>

        <div className="flex justify-end border-t border-border/40 pt-5">
          <Button type="button" size="sm" onClick={handleSave} disabled={saving || !dirty}>
            {saving
              ? intl.formatMessage({
                  id: 'admin.settings.workspace.signInCard.saving',
                  defaultMessage: 'Saving…',
                })
              : intl.formatMessage({
                  id: 'admin.settings.workspace.signInCard.saveChanges',
                  defaultMessage: 'Save changes',
                })}
          </Button>
        </div>
      </SettingsCard>
    </div>
  )
}

function SwitchRow({
  label,
  description,
  checked,
  onChange,
  disabled,
}: {
  label: string
  description?: string
  checked: boolean
  onChange: (next: boolean) => void
  disabled: boolean
}) {
  const id = useId()
  return (
    <SettingRow
      label={label}
      description={description}
      htmlFor={id}
      disabled={disabled}
      control={
        <Switch
          id={id}
          checked={checked}
          onCheckedChange={onChange}
          disabled={disabled}
          aria-label={label}
        />
      }
    />
  )
}
