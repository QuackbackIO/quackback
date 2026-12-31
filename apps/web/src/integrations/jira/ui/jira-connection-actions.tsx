import { OAuthConnectionActions } from '@/components/admin/settings/integrations/oauth-connection-actions'
import { getJiraConnectUrl } from '@/integrations/jira/server/functions'
import { useIntl } from 'react-intl'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'

interface JiraConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
}

export function JiraConnectionActions({ integrationId, isConnected }: JiraConnectionActionsProps) {
  const intl = useIntl()
  return (
    <OAuthConnectionActions
      integrationId={integrationId}
      isConnected={isConnected}
      searchParamKey="jira"
      getConnectUrl={getJiraConnectUrl}
      displayName="Jira"
      disconnectDescription={disconnectDescription(intl, 'issueSyncing', 'Jira')}
    />
  )
}
