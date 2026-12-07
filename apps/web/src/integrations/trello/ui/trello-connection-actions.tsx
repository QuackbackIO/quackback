import { OAuthConnectionActions } from '@/components/admin/settings/integrations/oauth-connection-actions'
import { getTrelloConnectUrl } from '@/integrations/trello/server/functions'
import { useIntl } from 'react-intl'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'

interface TrelloConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
}

export function TrelloConnectionActions({
  integrationId,
  isConnected,
}: TrelloConnectionActionsProps) {
  const intl = useIntl()
  return (
    <OAuthConnectionActions
      integrationId={integrationId}
      isConnected={isConnected}
      searchParamKey="trello"
      getConnectUrl={getTrelloConnectUrl}
      displayName="Trello"
      disconnectDescription={disconnectDescription(intl, 'cards', 'Trello')}
    />
  )
}
