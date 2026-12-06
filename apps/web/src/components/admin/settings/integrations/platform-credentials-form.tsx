'use client'

import { credentialFieldWord, credentialHelpWord } from './catalogue-words'
import { FormattedMessage, useIntl } from 'react-intl'
import { useState } from 'react'
import { useSuspenseQuery } from '@tanstack/react-query'
import { adminQueries } from '@/lib/client/queries/admin'
import { useSavePlatformCredentials, useDeletePlatformCredentials } from '@/lib/client/mutations'
import { Button, NewTabHint } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { CopyButton } from '@/components/shared/copy-button'
import type { PlatformCredentialField } from '@/lib/shared/integration-types'
import { INLINE_LINK } from '@/components/admin/settings/inline-link'
import { errorText } from '@/lib/client/error-text'

interface PlatformCredentialsFormProps {
  integrationType: string
  fields: PlatformCredentialField[]
  onSaved?: () => void
}

export function PlatformCredentialsForm({
  integrationType,
  fields,
  onSaved,
}: PlatformCredentialsFormProps) {
  const intl = useIntl()
  const credentialsQuery = useSuspenseQuery(adminQueries.platformCredentials(integrationType))
  const isConfigured = credentialsQuery.data.configured
  const maskedFields = credentialsQuery.data.fields
  const isManaged = credentialsQuery.data.managed

  const [isEditing, setIsEditing] = useState(false)
  const [values, setValues] = useState<Record<string, string>>({})

  const saveMutation = useSavePlatformCredentials()
  const deleteMutation = useDeletePlatformCredentials()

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
      { integrationType, credentials: values },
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
      { integrationType },
      {
        onSuccess: () => {
          setValues({})
        },
      }
    )
  }

  const requiredFilled = fields
    .filter((f) => f.required !== false)
    .every((f) => values[f.key]?.trim())

  const redirectUri =
    typeof window !== 'undefined'
      ? `${window.location.origin}/oauth/${integrationType}/callback`
      : `/oauth/${integrationType}/callback`

  const redirectCallout = (
    <div className="rounded-lg border border-border/50 bg-muted/20 p-3 space-y-1.5">
      <Label className="text-xs font-medium text-muted-foreground">
        <FormattedMessage
          id="admin.settings.integrations.platformCredentialsForm.redirectUriToRegister"
          defaultMessage="Redirect URI to register in your OAuth application"
        />
      </Label>
      <div className="flex items-center gap-2">
        <code className="flex-1 rounded bg-muted px-3 py-2 text-xs font-mono break-all">
          {redirectUri}
        </code>
        <CopyButton value={redirectUri} variant="outline" size="sm" />
      </div>
    </div>
  )

  // Managed cloud: credentials are platform-provided and not editable per-workspace.
  if (isManaged) {
    return (
      <div className="space-y-4">
        {isConfigured && (
          <div className="space-y-3">
            {fields.map((field) => (
              <div key={field.key}>
                <Label className="text-sm font-medium text-muted-foreground">
                  {credentialFieldWord(intl, field.label)}
                </Label>
                <div className="mt-1 rounded-md border border-border/50 bg-muted/30 px-3 py-2 text-sm font-mono text-muted-foreground">
                  {maskedFields?.[field.key] ??
                    intl.formatMessage({
                      id: 'admin.settings.integrations.credentialsForm.notSet',
                      defaultMessage: 'Not set',
                    })}
                </div>
              </div>
            ))}
          </div>
        )}
        <p className="text-sm text-muted-foreground">
          <FormattedMessage
            id="admin.settings.integrations.platformCredentialsForm.theseCredentialsAreManaged"
            defaultMessage="These credentials are managed by the platform and can’t be edited here."
          />
        </p>
      </div>
    )
  }

  // Show masked values when configured and not editing
  if (isConfigured && !isEditing) {
    return (
      <div className="space-y-4">
        {redirectCallout}
        <div className="space-y-3">
          {fields.map((field) => (
            <div key={field.key}>
              <Label className="text-sm font-medium text-muted-foreground">
                {credentialFieldWord(intl, field.label)}
              </Label>
              <div className="mt-1 rounded-md border border-border/50 bg-muted/30 px-3 py-2 text-sm font-mono text-muted-foreground">
                {maskedFields?.[field.key] ??
                  intl.formatMessage({
                    id: 'admin.settings.integrations.credentialsForm.notSet',
                    defaultMessage: 'Not set',
                  })}
              </div>
            </div>
          ))}
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={handleStartEdit}>
            <FormattedMessage
              id="admin.settings.integrations.platformCredentialsForm.update"
              defaultMessage="Update"
            />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={handleDelete}
            disabled={deleteMutation.isPending}
            className="text-destructive hover:text-destructive"
          >
            {deleteMutation.isPending
              ? intl.formatMessage({
                  id: 'admin.settings.integrations.credentialsForm.removing',
                  defaultMessage: 'Removing…',
                })
              : intl.formatMessage({
                  id: 'admin.settings.integrations.credentialsForm.remove',
                  defaultMessage: 'Remove',
                })}
          </Button>
        </div>
      </div>
    )
  }

  // Show input form when not configured or editing
  return (
    <div className="space-y-4">
      {redirectCallout}
      <div className="space-y-3">
        {fields.map((field) => (
          <div key={field.key}>
            <Label htmlFor={`cred-${field.key}`} className="text-sm font-medium">
              {credentialFieldWord(intl, field.label)}
              {field.required === false ? (
                <span className="ms-1 font-normal text-muted-foreground">
                  <FormattedMessage
                    id="admin.settings.integrations.platformCredentialsForm.optional"
                    defaultMessage="(optional)"
                  />
                </span>
              ) : null}
            </Label>
            <Input
              id={`cred-${field.key}`}
              type={field.sensitive ? 'password' : field.url ? 'url' : 'text'}
              placeholder={field.placeholder ?? ''}
              value={values[field.key] ?? ''}
              onChange={(e) => setValues((prev) => ({ ...prev, [field.key]: e.target.value }))}
              className="mt-1"
            />
            {field.helpText && (
              <p className="mt-1 text-xs text-muted-foreground" dir="auto">
                {credentialHelpWord(intl, field.helpText)}
              </p>
            )}
            {field.helpUrl && (
              <a
                href={field.helpUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={`${INLINE_LINK} mt-1 inline-block text-xs`}
              >
                <FormattedMessage
                  id="admin.settings.integrations.platformCredentialsForm.getCredentialsFromProvider"
                  defaultMessage="Get credentials from provider"
                />
                <NewTabHint />
              </a>
            )}
          </div>
        ))}
      </div>
      <div className="flex gap-2">
        <Button size="sm" onClick={handleSave} disabled={!requiredFilled || saveMutation.isPending}>
          {saveMutation.isPending
            ? intl.formatMessage({
                id: 'admin.settings.integrations.credentialsForm.saving',
                defaultMessage: 'Saving…',
              })
            : intl.formatMessage({
                id: 'admin.settings.integrations.credentialsForm.save',
                defaultMessage: 'Save',
              })}
        </Button>
        {isEditing && (
          <Button variant="outline" size="sm" onClick={handleCancel}>
            {intl.formatMessage({
              id: 'admin.settings.integrations.credentialsForm.cancel',
              defaultMessage: 'Cancel',
            })}
          </Button>
        )}
      </div>
      {saveMutation.isError && (
        <p className="text-sm text-destructive">
          {errorText(
            saveMutation.error,
            intl.formatMessage({
              id: 'admin.settings.integrations.credentialsForm.saveFailed',
              defaultMessage: 'Failed to save credentials',
            })
          )}
        </p>
      )}
    </div>
  )
}
