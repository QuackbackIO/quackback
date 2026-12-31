import { OAuthConnectionActions } from '@/components/admin/settings/integrations/oauth-connection-actions'
import { getClickUpConnectUrl } from '@/integrations/clickup/server/functions'
import { useIntl } from 'react-intl'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'

interface ClickUpConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
}

export function ClickUpConnectionActions({
  integrationId,
  isConnected,
}: ClickUpConnectionActionsProps) {
  const intl = useIntl()
  return (
    <OAuthConnectionActions
      integrationId={integrationId}
      isConnected={isConnected}
      searchParamKey="clickup"
      getConnectUrl={getClickUpConnectUrl}
      displayName="ClickUp"
      disconnectDescription={disconnectDescription(intl, 'taskSyncing', 'ClickUp')}
    />
  )
}
