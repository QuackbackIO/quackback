'use client'

import { getIntegrationDisplayName, INTEGRATION_UI } from './integration-ui'
import { FormattedMessage, useIntl } from 'react-intl'
import { useState } from 'react'
import { ArrowPathIcon } from '@heroicons/react/24/solid'
import { useBaseUrl } from '@/lib/client/hooks/use-root-context'
import { normaliseStatusRules, type StatusRule } from '@/lib/shared/status-rules'
import { StatusRuleEditor } from './status-rule-editor'
import { SettingRow } from '@/components/admin/settings/setting-row'
import { Switch } from '@/components/ui/switch'
import { CopyButton } from '@/components/shared/copy-button'
import {
  useEnableStatusSync,
  useDisableStatusSync,
  useUpdateStatusRules,
} from '@/lib/client/mutations'
import { errorText } from '@/lib/client/error-text'

/** External statuses that can be mapped (provided by the integration config component) */
export interface ExternalStatus {
  id: string
  name: string
}

interface StatusSyncConfigProps {
  integrationId: string
  integrationType: string
  config: Record<string, unknown>
  enabled: boolean
  /** External statuses from the platform (e.g., Linear workflow states) */
  externalStatuses: ExternalStatus[]
  /** Whether this platform requires manual webhook setup (vs auto-registration) */
  isManual?: boolean
}

export function StatusSyncConfig({
  integrationId,
  integrationType,
  config,
  enabled,
  externalStatuses,
  isManual = false,
}: StatusSyncConfigProps) {
  const intl = useIntl()
  const statusSyncEnabled = (config.statusSyncEnabled as boolean) ?? false
  const reviewInbound = !!INTEGRATION_UI[integrationType]?.reviewInboundStatus
  const webhookSecret = config.webhookSecret as string | undefined
  const baseUrl = useBaseUrl()
  const [draft, setDraft] = useState<StatusRule[] | null>(null)
  const [refusal, setRefusal] = useState<{ ruleId: string | null; message: string } | null>(null)
  const rules = draft ?? normaliseStatusRules(config)

  const enableSync = useEnableStatusSync()
  const disableSync = useDisableStatusSync()
  const updateRules = useUpdateStatusRules()

  const saving = enableSync.isPending || disableSync.isPending || updateRules.isPending

  const handleSyncToggle = (checked: boolean) => {
    if (checked) {
      enableSync.mutate({ integrationId, integrationType })
    } else {
      disableSync.mutate({ integrationId, integrationType })
    }
  }

  const edit = (value: StatusRule[] | null) => {
    setRefusal(null)
    setDraft(value)
  }
  const save = () => {
    // Keep legacy rows stable through hydration. The first save makes their
    // generated UUIDs durable, including across validation and retry.
    const next = rules.map((rule) =>
      rule.id.startsWith('legacy:') ? { ...rule, id: crypto.randomUUID() } : rule
    )
    edit(next)
    updateRules.mutate(
      { integrationId, rules: next },
      {
        onSuccess(result) {
          if (result.ok) {
            edit(null)
            return
          }
          const message =
            result.code === 'duplicate'
              ? intl.formatMessage(
                  {
                    id: 'admin.settings.integrations.statusRules.duplicate',
                    defaultMessage: '{status} already has a rule for this board.',
                  },
                  { status: result.externalStatus }
                )
              : intl.formatMessage({
                  id: 'admin.settings.integrations.statusRules.unavailable',
                  defaultMessage: 'Check the statuses and board, then try again.',
                })
          setRefusal({ ruleId: result.ruleId, message })
        },
      }
    )
  }

  const webhookUrl = webhookSecret ? `${baseUrl}/api/integrations/${integrationType}/webhook` : null

  return (
    <div className="space-y-6 border-t border-border/50 pt-6">
      <SettingRow
        label={intl.formatMessage({
          id: 'admin.settings.integrations.statusSyncConfig.statusSync',
          defaultMessage: 'Status sync',
        })}
        htmlFor="status-sync-toggle"
        badge={
          statusSyncEnabled && (
            <span className="text-xs tabular-nums text-muted-foreground">
              <FormattedMessage
                id="admin.settings.integrations.statusRules.count"
                defaultMessage="{count, plural, one {# rule} other {# rules}}"
                values={{ count: rules.length }}
              />
            </span>
          )
        }
        description={
          reviewInbound
            ? intl.formatMessage({
                id: 'admin.settings.integrations.statusRules.review',
                defaultMessage:
                  'Review incoming changes in Sync history. Posts never change automatically.',
              })
            : intl.formatMessage(
                {
                  id: 'admin.settings.integrations.statusSyncConfig.description',
                  defaultMessage: 'Apply verified status changes from {name} to linked posts.',
                },
                { name: getIntegrationDisplayName(integrationType) }
              )
        }
        control={
          <Switch
            id="status-sync-toggle"
            checked={statusSyncEnabled}
            onCheckedChange={handleSyncToggle}
            disabled={saving || !enabled || !!draft}
          />
        }
      />

      {statusSyncEnabled && isManual && webhookUrl && (
        <div className="rounded-lg border border-border/50 bg-muted/30 p-4 space-y-4">
          <div className="space-y-2">
            <p className="text-sm font-medium">
              <FormattedMessage
                id="admin.settings.integrations.statusSyncConfig.webhookUrl"
                defaultMessage="Webhook URL"
              />
            </p>
            <p className="text-xs text-muted-foreground">
              <FormattedMessage
                id="admin.settings.integrations.statusSyncConfig.copyUrl"
                defaultMessage="Copy this URL into your {name} webhook settings."
                values={{ name: getIntegrationDisplayName(integrationType) }}
              />
            </p>
            <CopyableValue value={webhookUrl} />
          </div>
          {webhookSecret && (
            <div className="space-y-2">
              <p className="text-sm font-medium">
                <FormattedMessage
                  id="admin.settings.integrations.statusSyncConfig.signingSecret"
                  defaultMessage="Signing secret"
                />
              </p>
              <p className="text-xs text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.integrations.statusSyncConfig.pasteThisAsThe"
                  defaultMessage="Paste this as the webhook payload secret so status updates can be verified."
                />
              </p>
              <CopyableValue value={webhookSecret} />
            </div>
          )}
        </div>
      )}

      {statusSyncEnabled && (
        <StatusRuleEditor
          rules={rules}
          reviewInbound={reviewInbound}
          dirty={!!draft}
          name={getIntegrationDisplayName(integrationType)}
          externalStatuses={externalStatuses}
          disabled={saving || !enabled}
          onEdit={edit}
          onSave={save}
          refusal={refusal}
        />
      )}

      {saving && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <ArrowPathIcon className="h-4 w-4 animate-spin" />
          <span>
            <FormattedMessage
              id="admin.settings.integrations.statusSyncConfig.saving"
              defaultMessage="Saving…"
            />
          </span>
        </div>
      )}

      {(enableSync.isError || disableSync.isError || updateRules.isError) && (
        <div className="text-sm text-destructive">
          {errorText(
            enableSync.error ?? disableSync.error ?? updateRules.error,
            intl.formatMessage({
              id: 'admin.settings.integrations.statusSyncConfig.saveFailed',
              defaultMessage: 'Failed to save changes',
            })
          )}
        </div>
      )}
    </div>
  )
}

/** A read-only value shown in a code block with a copy-to-clipboard button. */
function CopyableValue({ value }: { value: string }) {
  return (
    <div className="flex items-center gap-2">
      <code className="ph-mask flex-1 rounded bg-muted px-3 py-2 text-xs font-mono break-all">
        {value}
      </code>
      <CopyButton value={value} variant="outline" size="sm" />
    </div>
  )
}
