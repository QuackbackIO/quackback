import { OAuthConnectionActions } from '@/components/admin/settings/integrations/oauth-connection-actions'
import { getDiscordConnectUrl } from '@/integrations/discord/server/functions'
import { useIntl } from 'react-intl'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'

interface DiscordConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
}

export function DiscordConnectionActions({
  integrationId,
  isConnected,
}: DiscordConnectionActionsProps) {
  const intl = useIntl()
  return (
    <OAuthConnectionActions
      integrationId={integrationId}
      isConnected={isConnected}
      searchParamKey="discord"
      getConnectUrl={getDiscordConnectUrl}
      displayName="Discord"
      disconnectDescription={disconnectDescription(intl, 'notifications', 'Discord')}
    />
  )
}
