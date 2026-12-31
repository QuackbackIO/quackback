import { OAuthConnectionActions } from '@/components/admin/settings/integrations/oauth-connection-actions'
import { getTeamsConnectUrl } from '@/integrations/teams/server/functions'
import { useIntl } from 'react-intl'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'

interface TeamsConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
}

export function TeamsConnectionActions({
  integrationId,
  isConnected,
}: TeamsConnectionActionsProps) {
  const intl = useIntl()
  return (
    <OAuthConnectionActions
      integrationId={integrationId}
      isConnected={isConnected}
      searchParamKey="teams"
      getConnectUrl={getTeamsConnectUrl}
      displayName="Teams"
      disconnectDescription={disconnectDescription(intl, 'notifications', 'Teams')}
    />
  )
}
