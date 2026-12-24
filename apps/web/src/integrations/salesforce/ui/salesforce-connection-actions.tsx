import { OAuthConnectionActions } from '@/components/admin/settings/integrations/oauth-connection-actions'
import { getSalesforceConnectUrl } from '@/integrations/salesforce/server/functions'
import { useIntl } from 'react-intl'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'

interface SalesforceConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
}

export function SalesforceConnectionActions({
  integrationId,
  isConnected,
}: SalesforceConnectionActionsProps) {
  const intl = useIntl()
  return (
    <OAuthConnectionActions
      integrationId={integrationId}
      isConnected={isConnected}
      searchParamKey="salesforce"
      getConnectUrl={getSalesforceConnectUrl}
      displayName="Salesforce"
      disconnectDescription={disconnectDescription(intl, 'crmEnrichment', 'Salesforce')}
    />
  )
}
