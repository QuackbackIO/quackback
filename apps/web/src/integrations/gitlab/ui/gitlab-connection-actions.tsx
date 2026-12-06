import { OAuthConnectionActions } from '@/components/admin/settings/integrations/oauth-connection-actions'
import { getGitLabConnectUrl } from '@/integrations/gitlab/server/functions'
import { useIntl } from 'react-intl'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'

interface GitLabConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
}

export function GitLabConnectionActions({
  integrationId,
  isConnected,
}: GitLabConnectionActionsProps) {
  const intl = useIntl()
  return (
    <OAuthConnectionActions
      integrationId={integrationId}
      isConnected={isConnected}
      searchParamKey="gitlab"
      getConnectUrl={getGitLabConnectUrl}
      displayName="GitLab"
      disconnectDescription={disconnectDescription(intl, 'synchronization', 'GitLab')}
    />
  )
}
