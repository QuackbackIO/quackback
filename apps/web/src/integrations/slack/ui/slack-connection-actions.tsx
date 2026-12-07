import { OAuthConnectionActions } from '@/components/admin/settings/integrations/oauth-connection-actions'
import { getSlackConnectUrl } from '@/integrations/slack/server/functions'
import { useIntl } from 'react-intl'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'

interface SlackConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
}

export function SlackConnectionActions({
  integrationId,
  isConnected,
}: SlackConnectionActionsProps) {
  const intl = useIntl()
  return (
    <OAuthConnectionActions
      integrationId={integrationId}
      isConnected={isConnected}
      searchParamKey="slack"
      getConnectUrl={getSlackConnectUrl}
      displayName="Slack"
      disconnectDescription={disconnectDescription(intl, 'notifications', 'Slack')}
    />
  )
}
