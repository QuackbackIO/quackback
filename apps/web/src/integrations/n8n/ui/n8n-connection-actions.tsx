import { WebhookConnectionActions } from '@/components/admin/settings/integrations/webhook-connection-actions'
import { saveN8nWebhookFn } from '@/integrations/n8n/server/functions'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'

interface N8nConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
  webhookUrl?: string
}

const WORDS = {
  urlLabel: { id: 'admin.integrationProviders.n8n.urlLabel', defaultMessage: 'n8n Webhook URL' },
  helpText: {
    id: 'admin.integrationProviders.n8n.helpText',
    defaultMessage: 'Create a Webhook node in n8n and paste the production webhook URL here',
  },
} satisfies Record<string, MessageDescriptor>

export function N8nConnectionActions({
  integrationId,
  isConnected,
  webhookUrl,
}: N8nConnectionActionsProps) {
  const intl = useIntl()
  return (
    <WebhookConnectionActions
      integrationId={integrationId}
      isConnected={isConnected}
      webhookUrl={webhookUrl}
      saveFn={saveN8nWebhookFn}
      displayName="n8n"
      disconnectDescription={disconnectDescription(intl, 'webhookNotifications', 'n8n')}
      urlLabel={intl.formatMessage(WORDS.urlLabel)}
      urlPlaceholder="https://your-n8n-instance.com/webhook/..."
      helpText={intl.formatMessage(WORDS.helpText)}
    />
  )
}
