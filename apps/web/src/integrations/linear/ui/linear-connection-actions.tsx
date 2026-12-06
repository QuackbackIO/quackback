import { OAuthConnectionActions } from '@/components/admin/settings/integrations/oauth-connection-actions'
import { getLinearConnectUrl } from '@/integrations/linear/server/functions'
import { useIntl } from 'react-intl'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'

interface LinearConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
}

export function LinearConnectionActions({
  integrationId,
  isConnected,
}: LinearConnectionActionsProps) {
  const intl = useIntl()
  return (
    <OAuthConnectionActions
      integrationId={integrationId}
      isConnected={isConnected}
      searchParamKey="linear"
      getConnectUrl={getLinearConnectUrl}
      displayName="Linear"
      disconnectDescription={disconnectDescription(intl, 'issueSyncing', 'Linear')}
    />
  )
}
