import { OAuthConnectionActions } from '@/components/admin/settings/integrations/oauth-connection-actions'
import { getMondayConnectUrl } from '@/integrations/monday/server/functions'
import { useIntl } from 'react-intl'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'

interface MondayConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
}

export function MondayConnectionActions({
  integrationId,
  isConnected,
}: MondayConnectionActionsProps) {
  const intl = useIntl()
  return (
    <OAuthConnectionActions
      integrationId={integrationId}
      isConnected={isConnected}
      searchParamKey="monday"
      getConnectUrl={getMondayConnectUrl}
      displayName="Monday.com"
      disconnectDescription={disconnectDescription(intl, 'synchronization', 'Monday.com')}
    />
  )
}
