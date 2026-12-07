import { OAuthConnectionActions } from '@/components/admin/settings/integrations/oauth-connection-actions'
import { getNotionConnectUrl } from '@/integrations/notion/server/functions'
import { useIntl } from 'react-intl'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'

interface NotionConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
}

export function NotionConnectionActions({
  integrationId,
  isConnected,
}: NotionConnectionActionsProps) {
  const intl = useIntl()
  return (
    <OAuthConnectionActions
      integrationId={integrationId}
      isConnected={isConnected}
      searchParamKey="notion"
      getConnectUrl={getNotionConnectUrl}
      displayName="Notion"
      disconnectDescription={disconnectDescription(intl, 'databaseItems', 'Notion')}
    />
  )
}
