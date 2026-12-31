'use client'

import { FormattedMessage, useIntl } from 'react-intl'
import { useMemo, useState } from 'react'
import { useSuspenseQuery } from '@tanstack/react-query'
import { ClipboardDocumentIcon, CheckIcon } from '@heroicons/react/24/outline'
import { adminQueries } from '@/lib/client/queries/admin'
import {
  useSaveAuthProviderCredentials,
  useDeleteAuthProviderCredentials,
} from '@/lib/client/mutations'
import { errorText } from '@/lib/client/error-text'
import { wordedField } from '@/components/admin/settings/portal-auth/credential-field-words'
import { useCopyToClipboard } from '@/lib/client/hooks/use-copy-to-clipboard'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { OIDC_PRESETS, detectOidcProvider } from '@/lib/shared/oidc-presets'
import { authProviderCallbackPath } from '@/lib/shared/auth-providers'
import type { PlatformCredentialField } from '@/lib/shared/integration-types'

interface AuthProviderCredentialsFormProps {
  credentialType: string
  providerId: string
  providerName: string
  fields: PlatformCredentialField[]
  /** The provider is the workspace's last working sign-in method, so its
   *  credentials cannot be removed. The server refuses the removal anyway. */
  isLastWorkingMethod?: boolean
  onSaved?: () => void
}

// Fields that only matter when Discovery URL is empty (manual endpoint
// override) or that have a sensible default (scopes). Collapsing these
// keeps Custom OIDC's default form to four fields instead of seven —
// most admins paste a discovery URL and never touch the manual paths.
const ADVANCED_FIELD_KEYS = new Set(['authorizationUrl', 'tokenUrl', 'scopes'])

/** The code a refused removal carries, if any. */
function refusalCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null
    ? (error as { code?: unknown }).code
    : undefined
}

function CopyableField({ label, value }: { label: string; value: string }) {
  const intl = useIntl()
  const { copied, copy } = useCopyToClipboard()

  const handleCopy = async () => {
    await copy(value)
  }

  return (
    <div>
      <Label className="text-xs font-medium text-muted-foreground">{label}</Label>
      <div className="mt-1 flex items-center gap-2">
        <code className="flex-1 rounded-md border border-border/50 bg-muted/30 px-3 py-1.5 text-xs font-mono text-foreground select-all break-all">
          {value}
        </code>
        <button
          type="button"
          onClick={handleCopy}
          className="flex-shrink-0 rounded-md p-1.5 text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          title={intl.formatMessage({
            id: 'admin.settings.workspace.authProviderCredentialsForm.copyToClipboard',
            defaultMessage: 'Copy to clipboard',
          })}
        >
          {copied ? (
            <CheckIcon className="h-3.5 w-3.5 text-success" />
          ) : (
            <ClipboardDocumentIcon className="h-3.5 w-3.5" />
          )}
        </button>
      </div>
    </div>
  )
}

export function AuthProviderCredentialsForm({
  credentialType,
  providerId,
  providerName,
  fields: sentFields,
  isLastWorkingMethod = false,
  onSaved,
}: AuthProviderCredentialsFormProps) {
  const intl = useIntl()
  const fields = useMemo(
    () => sentFields.map((field) => wordedField(intl, field)),
    [intl, sentFields]
  )
  const credentialsQuery = useSuspenseQuery(adminQueries.authProviderCredentials(credentialType))
  const isConfigured = credentialsQuery.data.configured
  const maskedFields = credentialsQuery.data.fields
  const baseUrl = credentialsQuery.data.baseUrl

  const [isEditing, setIsEditing] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [values, setValues] = useState<Record<string, string>>({})

  const saveMutation = useSaveAuthProviderCredentials()
  const deleteMutation = useDeleteAuthProviderCredentials()

  // Social providers return to `/api/auth/callback/<id>`.
  const redirectUri = `${baseUrl}${authProviderCallbackPath(providerId)}`

  const handleStartEdit = () => {
    setValues({})
    setIsEditing(true)
  }

  const handleCancel = () => {
    setValues({})
    setIsEditing(false)
  }

  const handleSave = () => {
    saveMutation.mutate(
      { credentialType, credentials: values },
      {
        onSuccess: () => {
          setIsEditing(false)
          setValues({})
          onSaved?.()
        },
      }
    )
  }

  const handleDelete = () => {
    deleteMutation.mutate(
      { credentialType },
      {
        onSuccess: () => {
          setValues({})
        },
      }
    )
  }

  // Required fields: clientId and clientSecret
  const requiredFilled = values['clientId']?.trim() && values['clientSecret']?.trim()

  // Partition fields into core vs Advanced and pre-compute whether the
  // disclosure should default to open. defaultOpen flips when the user
  // has typed into an advanced field (e.g. came back to edit after
  // partial entry) OR when no Discovery URL is configured — in which
  // case manual endpoints are required and shouldn't hide.
  const { coreFields, advancedFields, defaultOpen } = useMemo(() => {
    const core: PlatformCredentialField[] = []
    const advanced: PlatformCredentialField[] = []
    for (const f of fields) {
      if (ADVANCED_FIELD_KEYS.has(f.key)) advanced.push(f)
      else core.push(f)
    }
    const hasValue = advanced.some((f) => values[f.key]?.trim())
    const discoveryKey = fields.find((f) => f.key === 'discoveryUrl') ? 'discoveryUrl' : null
    const discoveryMissing =
      !!discoveryKey && !values[discoveryKey]?.trim() && !maskedFields?.[discoveryKey]
    return { coreFields: core, advancedFields: advanced, defaultOpen: hasValue || discoveryMissing }
  }, [fields, values, maskedFields])

  const [advancedOpen, setAdvancedOpen] = useState(false)
  const shouldExpandAdvanced = advancedOpen || defaultOpen

  // Guidance section shown in both configured and editing states
  const guidanceSection = (
    <div className="rounded-lg border border-border/50 bg-muted/20 p-3 space-y-2">
      <p className="text-xs font-medium text-muted-foreground">
        <FormattedMessage
          id="admin.settings.workspace.authProviderCredentialsForm.useTheseValues"
          defaultMessage={'Use these values when creating your {provider} OAuth app:'}
          values={{ provider: providerName }}
        />
      </p>
      <CopyableField
        label={intl.formatMessage({
          id: 'admin.settings.workspace.authProviderCredentialsForm.redirectCallbackUri',
          defaultMessage: 'Redirect / Callback URI',
        })}
        value={redirectUri}
      />
      <CopyableField
        label={intl.formatMessage({
          id: 'admin.settings.workspace.authProviderCredentialsForm.homepageUrl',
          defaultMessage: 'Homepage URL',
        })}
        value={baseUrl}
      />
    </div>
  )

  const lastWorkingMethodText = intl.formatMessage({
    id: 'admin.settings.workspace.authProviderCredentialsForm.lastWorkingMethod',
    defaultMessage:
      'Removing these credentials would remove the last working sign-in method. Turn on another method first.',
  })

  // Show masked values when configured and not editing
  if (isConfigured && !isEditing) {
    const removeButton = (
      <Button
        variant="outline"
        size="sm"
        onClick={() => setConfirmRemove(true)}
        disabled={deleteMutation.isPending || isLastWorkingMethod}
        className="text-destructive hover:text-destructive"
      >
        {deleteMutation.isPending
          ? intl.formatMessage({
              id: 'admin.settings.workspace.authProviderCredentialsForm.removing',
              defaultMessage: 'Removing…',
            })
          : intl.formatMessage({
              id: 'admin.settings.workspace.authProviderCredentialsForm.remove',
              defaultMessage: 'Remove',
            })}
      </Button>
    )
    return (
      <div className="space-y-4">
        {guidanceSection}
        <div className="space-y-3">
          {fields.map((field) => (
            <div key={field.key}>
              <Label className="text-sm font-medium text-muted-foreground">{field.label}</Label>
              <div className="mt-1 rounded-md border border-border/50 bg-muted/30 px-3 py-2 text-sm font-mono text-muted-foreground">
                {maskedFields?.[field.key] ??
                  intl.formatMessage({
                    id: 'admin.settings.workspace.authProviderCredentialsForm.notSet',
                    defaultMessage: 'Not set',
                  })}
              </div>
            </div>
          ))}
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={handleStartEdit}>
            <FormattedMessage
              id="admin.settings.workspace.authProviderCredentialsForm.update"
              defaultMessage="Update"
            />
          </Button>
          {isLastWorkingMethod ? (
            <Tooltip>
              <TooltipTrigger asChild>
                {/* A span keeps the reason reachable while the button is disabled. */}
                <span tabIndex={0}>{removeButton}</span>
              </TooltipTrigger>
              <TooltipContent className="max-w-xs">{lastWorkingMethodText}</TooltipContent>
            </Tooltip>
          ) : (
            removeButton
          )}
        </div>
        <ConfirmDialog
          open={confirmRemove}
          onOpenChange={setConfirmRemove}
          variant="destructive"
          title={intl.formatMessage(
            {
              id: 'admin.settings.workspace.authProviderCredentialsForm.removeTitle',
              defaultMessage: 'Remove {provider} credentials?',
            },
            { provider: providerName }
          )}
          description={intl.formatMessage({
            id: 'admin.settings.workspace.authProviderCredentialsForm.thisProviderStopsWorking',
            defaultMessage:
              'This provider stops working for sign-in until you add credentials again.',
          })}
          confirmLabel={intl.formatMessage({
            id: 'admin.settings.workspace.authProviderCredentialsForm.removeCredentials',
            defaultMessage: 'Remove credentials',
          })}
          onConfirm={handleDelete}
        />
        {deleteMutation.isError && (
          <p className="text-sm text-destructive">
            {refusalCode(deleteMutation.error) === 'LAST_SIGN_IN_METHOD'
              ? lastWorkingMethodText
              : refusalCode(deleteMutation.error) === 'RECOVERY_CODES_REQUIRED'
                ? intl.formatMessage({
                    id: 'admin.settings.workspace.authProviderCredentialsForm.recoveryCodesRequired',
                    defaultMessage:
                      'Removing these credentials would leave single sign-on as the only way in, with no recovery codes. Generate recovery codes first.',
                  })
                : errorText(
                    deleteMutation.error,
                    intl.formatMessage({
                      id: 'admin.settings.workspace.authProviderCredentialsForm.removeFailed',
                      defaultMessage: 'Failed to remove credentials',
                    })
                  )}
          </p>
        )}
      </div>
    )
  }

  const renderField = (field: PlatformCredentialField) => {
    // For the discoveryUrl field on the custom-oidc provider, add a preset
    // picker above the input and a detected-provider hint below it.
    if (field.key === 'discoveryUrl' && providerId === 'custom-oidc') {
      const currentValue = values[field.key] ?? ''
      const detected = detectOidcProvider(currentValue)
      return (
        <div key={field.key} className="space-y-1.5">
          <Label htmlFor={`auth-cred-${field.key}`} className="text-sm font-medium">
            {field.label}
          </Label>
          {/* Preset picker */}
          <Select
            value=""
            onValueChange={(v) => {
              const preset = OIDC_PRESETS.find((p) => p.id === v)
              if (preset?.issuerTemplate) {
                setValues((prev) => ({ ...prev, [field.key]: preset.issuerTemplate! }))
              }
            }}
          >
            <SelectTrigger size="sm" className="w-48">
              <SelectValue
                placeholder={intl.formatMessage({
                  id: 'admin.settings.workspace.authProviderCredentialsForm.pickAPreset',
                  defaultMessage: 'Pick a preset…',
                })}
              />
            </SelectTrigger>
            <SelectContent>
              {OIDC_PRESETS.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            id={`auth-cred-${field.key}`}
            type="text"
            placeholder={field.placeholder ?? ''}
            value={currentValue}
            onChange={(e) => setValues((prev) => ({ ...prev, [field.key]: e.target.value }))}
          />
          {detected && (
            <p className="text-xs text-muted-foreground">
              <FormattedMessage
                id="admin.settings.workspace.authProviderCredentialsForm.detected"
                defaultMessage="Detected:"
              />{' '}
              <span className="font-medium text-foreground">{detected.label}</span>
            </p>
          )}
          {!detected && field.helpText && (
            <p className="text-xs text-muted-foreground">{field.helpText}</p>
          )}
        </div>
      )
    }

    return (
      <div key={field.key}>
        <Label htmlFor={`auth-cred-${field.key}`} className="text-sm font-medium">
          {field.label}
        </Label>
        <Input
          id={`auth-cred-${field.key}`}
          type={field.sensitive ? 'password' : 'text'}
          placeholder={field.placeholder ?? ''}
          value={values[field.key] ?? ''}
          onChange={(e) => setValues((prev) => ({ ...prev, [field.key]: e.target.value }))}
          className="mt-1"
        />
        {field.helpText && <p className="mt-1 text-xs text-muted-foreground">{field.helpText}</p>}
      </div>
    )
  }

  // Show input form when not configured or editing
  return (
    <div className="space-y-4">
      {guidanceSection}
      <div className="space-y-3">{coreFields.map(renderField)}</div>
      {advancedFields.length > 0 && (
        <details
          open={shouldExpandAdvanced}
          onToggle={(e) => setAdvancedOpen((e.currentTarget as HTMLDetailsElement).open)}
          className="rounded-md border border-border/40 bg-muted/10"
        >
          <summary className="cursor-pointer select-none px-3 py-2 text-xs font-medium text-muted-foreground hover:text-foreground">
            <FormattedMessage
              id="admin.settings.workspace.authProviderCredentialsForm.advanced"
              defaultMessage="Advanced: manual endpoints & scopes"
            />
          </summary>
          <div className="space-y-3 px-3 pt-1 pb-3">{advancedFields.map(renderField)}</div>
        </details>
      )}
      <div className="flex gap-2">
        <Button size="sm" onClick={handleSave} disabled={!requiredFilled || saveMutation.isPending}>
          {saveMutation.isPending
            ? intl.formatMessage({
                id: 'admin.settings.workspace.authProviderCredentialsForm.saving',
                defaultMessage: 'Saving…',
              })
            : intl.formatMessage({
                id: 'admin.settings.workspace.authProviderCredentialsForm.save',
                defaultMessage: 'Save',
              })}
        </Button>
        {isEditing && (
          <Button variant="outline" size="sm" onClick={handleCancel}>
            <FormattedMessage
              id="admin.settings.workspace.authProviderCredentialsForm.cancel"
              defaultMessage="Cancel"
            />
          </Button>
        )}
      </div>
      {saveMutation.isError && (
        <p className="text-sm text-destructive">
          {saveMutation.error
            ? errorText(
                saveMutation.error,
                intl.formatMessage({
                  id: 'admin.settings.workspace.authProviderCredentialsForm.saveFailed',
                  defaultMessage: 'Failed to save credentials',
                })
              )
            : null}
        </p>
      )}
    </div>
  )
}
