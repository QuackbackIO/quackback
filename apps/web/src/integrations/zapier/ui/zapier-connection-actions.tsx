import { WebhookConnectionActions } from '@/components/admin/settings/integrations/webhook-connection-actions'
import { saveZapierWebhookFn } from '@/integrations/zapier/server/functions'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'

interface ZapierConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
  webhookUrl?: string
}

const WORDS = {
  urlLabel: { id: 'admin.integrationProviders.zapier.urlLabel', defaultMessage: 'Webhook URL' },
} satisfies Record<string, MessageDescriptor>

export function ZapierConnectionActions({
  integrationId,
  isConnected,
  webhookUrl,
}: ZapierConnectionActionsProps) {
  const intl = useIntl()
  return (
    <WebhookConnectionActions
      integrationId={integrationId}
      isConnected={isConnected}
      webhookUrl={webhookUrl}
      saveFn={saveZapierWebhookFn}
      displayName="Zapier"
      disconnectDescription={disconnectDescription(intl, 'webhookNotifications', 'Zapier')}
      urlLabel={intl.formatMessage(WORDS.urlLabel)}
      urlPlaceholder="https://hooks.zapier.com/hooks/catch/..."
    />
  )
}
