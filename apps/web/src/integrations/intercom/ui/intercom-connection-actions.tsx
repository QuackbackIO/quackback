import { OAuthConnectionActions } from '@/components/admin/settings/integrations/oauth-connection-actions'
import { getIntercomConnectUrl } from '@/integrations/intercom/server/functions'
import { useIntl } from 'react-intl'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'

interface IntercomConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
}

export function IntercomConnectionActions({
  integrationId,
  isConnected,
}: IntercomConnectionActionsProps) {
  const intl = useIntl()
  return (
    <OAuthConnectionActions
      integrationId={integrationId}
      isConnected={isConnected}
      searchParamKey="intercom"
      getConnectUrl={getIntercomConnectUrl}
      displayName="Intercom"
      disconnectDescription={disconnectDescription(intl, 'customerData', 'Intercom')}
    />
  )
}
