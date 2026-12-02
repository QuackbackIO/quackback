import { useIntl } from 'react-intl'
import { SettingRow } from '@/components/admin/settings/setting-row'
import { Switch } from '@/components/ui/switch'
import { useUpdateIntegration } from '@/lib/client/mutations'
import { errorText } from '@/lib/client/error-text'

export function CustomerContextConfig({
  integrationId,
  enabled,
}: {
  integrationId: string
  enabled: boolean
}) {
  const intl = useIntl()
  const update = useUpdateIntegration()
  return (
    <div className="space-y-3">
      <SettingRow
        label={intl.formatMessage({
          id: 'admin.settings.integrations.customerContextConfig.customerContext',
          defaultMessage: 'Customer context',
        })}
        htmlFor={`context-${integrationId}`}
        description={intl.formatMessage({
          id: 'admin.settings.integrations.customerContextConfig.lookUpCustomerDetails',
          defaultMessage: 'Look up customer details by email when you open customer context.',
        })}
        control={
          <Switch
            id={`context-${integrationId}`}
            checked={enabled}
            disabled={update.isPending}
            onCheckedChange={(checked) => update.mutate({ id: integrationId, enabled: checked })}
          />
        }
      />
      {update.isError && (
        <p role="alert" className="text-sm text-destructive">
          {errorText(
            update.error,
            intl.formatMessage({
              id: 'admin.settings.integrations.customerContext.saveFailed',
              defaultMessage: 'Failed to save changes',
            })
          )}
        </p>
      )}
    </div>
  )
}
