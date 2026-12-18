'use client'

import { FormattedMessage, useIntl } from 'react-intl'

import { trackerNoun } from '@/lib/shared/tracker-words'
import { words, itemWords } from '@/components/admin/linked-items/words'
import { SettingRow } from '@/components/admin/settings/setting-row'
import { Switch } from '@/components/ui/switch'
import { useUpdateIntegration } from '@/lib/client/mutations'
import {
  getIntegrationActionVerb,
  getIntegrationDisplayName,
} from '@/components/admin/settings/integrations/integration-ui'

interface OnDeleteConfigProps {
  integrationId: string
  integrationType: string
  config: Record<string, unknown>
  enabled: boolean
}

export function OnDeleteConfig({
  integrationId,
  integrationType,
  config,
  enabled,
}: OnDeleteConfigProps) {
  const intl = useIntl()
  const updateMutation = useUpdateIntegration()
  const onDeleteAction = (config.onDeleteAction as string) ?? 'nothing'
  const isChecked = onDeleteAction === 'archive'
  const saving = updateMutation.isPending

  const noun = trackerNoun(integrationType)
  const action = getIntegrationActionVerb(integrationType)
  const name = getIntegrationDisplayName(integrationType)

  const handleToggle = (checked: boolean) => {
    updateMutation.mutate({
      id: integrationId,
      config: { onDeleteAction: checked ? 'archive' : 'nothing' },
    })
  }

  return (
    <div className="space-y-2 border-t border-border/50 pt-6">
      <SettingRow
        label={intl.formatMessage({
          id: 'admin.settings.integrations.onDeleteConfig.onPostDelete',
          defaultMessage: 'On post delete',
        })}
        htmlFor="on-delete-toggle"
        description={
          noun !== 'issue'
            ? intl.formatMessage(words.reviewDeleted, { items: itemWords(intl, noun).items })
            : intl.formatMessage({
                id: 'admin.settings.integrations.onDeleteConfig.reviewLinkedIssuesWhen',
                defaultMessage: 'Review linked issues when a post is deleted',
              })
        }
        control={
          <Switch
            id="on-delete-toggle"
            checked={isChecked}
            onCheckedChange={handleToggle}
            disabled={saving || !enabled}
          />
        }
      />
      {noun === 'issue' && (
        <p className="text-xs text-muted-foreground">
          <FormattedMessage
            id="admin.settings.integrations.onDeleteConfig.hint"
            defaultMessage="When enabled, the delete dialog selects linked {name} issues for review in Sync history. Open each issue on {name} to {action, select, Close {close} other {archive}} it."
            values={{ name, action }}
          />
        </p>
      )}
    </div>
  )
}
