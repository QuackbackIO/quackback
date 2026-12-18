import { WebhookConnectionActions } from '@/components/admin/settings/integrations/webhook-connection-actions'
import { saveMakeWebhookFn } from '@/integrations/make/server/functions'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'

interface MakeConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
  webhookUrl?: string
}

const WORDS = {
  urlLabel: { id: 'admin.integrationProviders.make.urlLabel', defaultMessage: 'Make Webhook URL' },
  helpText: {
    id: 'admin.integrationProviders.make.helpText',
    defaultMessage: 'Create a Webhooks module in Make and paste the webhook URL here',
  },
} satisfies Record<string, MessageDescriptor>

export function MakeConnectionActions({
  integrationId,
  isConnected,
  webhookUrl,
}: MakeConnectionActionsProps) {
  const intl = useIntl()
  return (
    <WebhookConnectionActions
      integrationId={integrationId}
      isConnected={isConnected}
      webhookUrl={webhookUrl}
      saveFn={saveMakeWebhookFn}
      displayName="Make"
      disconnectDescription={disconnectDescription(intl, 'webhookNotifications', 'Make')}
      urlLabel={intl.formatMessage(WORDS.urlLabel)}
      urlPlaceholder="https://hook.us1.make.com/..."
      helpText={intl.formatMessage(WORDS.helpText)}
    />
  )
}
