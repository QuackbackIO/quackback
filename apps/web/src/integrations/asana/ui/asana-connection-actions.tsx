import { OAuthConnectionActions } from '@/components/admin/settings/integrations/oauth-connection-actions'
import { getAsanaConnectUrl } from '@/integrations/asana/server/functions'
import { useIntl } from 'react-intl'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'

interface AsanaConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
}

export function AsanaConnectionActions({
  integrationId,
  isConnected,
}: AsanaConnectionActionsProps) {
  const intl = useIntl()
  return (
    <OAuthConnectionActions
      integrationId={integrationId}
      isConnected={isConnected}
      searchParamKey="asana"
      getConnectUrl={getAsanaConnectUrl}
      displayName="Asana"
      disconnectDescription={disconnectDescription(intl, 'taskSyncing', 'Asana')}
    />
  )
}
