import { OAuthConnectionActions } from '@/components/admin/settings/integrations/oauth-connection-actions'
import { getHubSpotConnectUrl } from '@/integrations/hubspot/server/functions'
import { useIntl } from 'react-intl'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'

interface HubSpotConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
}

export function HubSpotConnectionActions({
  integrationId,
  isConnected,
}: HubSpotConnectionActionsProps) {
  const intl = useIntl()
  return (
    <OAuthConnectionActions
      integrationId={integrationId}
      isConnected={isConnected}
      searchParamKey="hubspot"
      getConnectUrl={getHubSpotConnectUrl}
      displayName="HubSpot"
      disconnectDescription={disconnectDescription(intl, 'crmData', 'HubSpot')}
    />
  )
}
