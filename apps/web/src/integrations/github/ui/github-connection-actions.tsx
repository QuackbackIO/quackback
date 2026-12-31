import { OAuthConnectionActions } from '@/components/admin/settings/integrations/oauth-connection-actions'
import { getGitHubConnectUrl } from '@/integrations/github/server/functions'
import { useIntl } from 'react-intl'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'

interface GitHubConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
  returnPath?: string
  /** The connect button's words, for a page that names it in the teammate's language. */
  connectLabel?: string
}

export function GitHubConnectionActions({
  integrationId,
  isConnected,
  returnPath,
  connectLabel,
}: GitHubConnectionActionsProps) {
  const intl = useIntl()
  return (
    <OAuthConnectionActions
      integrationId={integrationId}
      isConnected={isConnected}
      searchParamKey="github"
      getConnectUrl={() =>
        returnPath ? getGitHubConnectUrl({ data: { returnPath } }) : getGitHubConnectUrl()
      }
      displayName="GitHub"
      connectLabel={connectLabel}
      disconnectDescription={disconnectDescription(intl, 'issueSyncing', 'GitHub')}
    />
  )
}
