import { FormattedMessage, useIntl } from 'react-intl'
import { Suspense, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import {
  IntegrationSection,
  IntegrationFooter,
  FooterContext,
  DirectorySearch,
} from './integration-section'
import { IntegrationSetupCard } from './integration-setup-card'
import { setupCopy } from './provider-setup'
import { PlatformCredentialsDialog } from './platform-credentials-dialog'
import { IntegrationHealthPanel, type IntegrationHealth } from './integration-health-panel'
import type {
  IntegrationSettingsData,
  IntegrationSettingsEntry,
} from './integration-settings-registry'
import { IntegrationSyncHistory } from './integration-sync-history'
import { StateBadge } from '@/components/shared/state-badge'
import { Button } from '@/components/ui/button'
import { DocsLink } from '@/components/ui/docs-link'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { canEditPlatformCredentials, showOAuthConnect } from '@/lib/shared/integration-connect'
import type { PlatformCredentialField } from '@/lib/shared/integration-types'

const emptyHealth: IntegrationHealth = {
  lastOutboundAt: null,
  lastInboundAt: null,
  lastError: null,
  lastErrorAt: null,
  attentionCount: 0,
}

interface IntegrationDetailProps {
  /** The underscore integration type (`azure_devops`). */
  type: string
  entry: IntegrationSettingsEntry
  data: {
    integration: unknown
    platformCredentialFields: PlatformCredentialField[]
    platformCredentialsConfigured: boolean
    platformCredentialsManaged?: boolean
    syncHistoryAvailable?: boolean
  }
  /** The URL asked for the sync history dialog. */
  appSearch?: string
  historyRequested: boolean
  /** Called once the request has been consumed so the URL can drop it. */
  onHistoryHandled: () => void
}

/**
 * One integration's page: the standard header with the connect action on the
 * right, the connected-state panels (Health, configuration) and, before it is
 * connected, the setup steps.
 */
export function IntegrationDetail({
  type,
  entry,
  data,
  appSearch,
  historyRequested,
  onHistoryHandled,
}: IntegrationDetailProps) {
  const intl = useIntl()
  const integration = data.integration as IntegrationSettingsData | null
  const {
    platformCredentialFields,
    platformCredentialsConfigured,
    platformCredentialsManaged = false,
  } = data
  const historyAvailable = data.syncHistoryAvailable === true
  const [credentialsOpen, setCredentialsOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)

  useEffect(() => {
    if (!historyRequested) return
    if (historyAvailable) setHistoryOpen(true)
    onHistoryHandled()
  }, [historyRequested, historyAvailable, onHistoryHandled])

  useEffect(() => {
    if (!historyAvailable) setHistoryOpen(false)
  }, [historyAvailable])

  const { catalog, Icon, ConnectionActions, setup } = entry
  const status = integration?.status ?? null
  // A connect that finishes here swaps the setup card for the connected
  // panels, so the form that ran it unmounts before it can report success.
  const hadIntegration = useRef(integration !== null)
  useEffect(() => {
    if (!hadIntegration.current && status === 'active')
      toast.success(
        intl.formatMessage({
          id: 'admin.settings.integrations.integrationDetail.connectedSuccessfully',
          defaultMessage: 'Connected successfully',
        })
      )
    hadIntegration.current = integration !== null
  }, [integration, status])
  const isConnected = status === 'active'
  const isPaused = status === 'paused'
  const hasCredentials = platformCredentialFields.length > 0
  const canEditCredentials = canEditPlatformCredentials(platformCredentialsManaged)
  const canConnect = showOAuthConnect({
    hasPlatformCredentialFields: hasCredentials,
    platformCredentialsConfigured,
    platformCredentialsManaged,
  })
  const needsConnection = !integration || status === 'disconnected'
  const workspaceName = !needsConnection
    ? (entry.getWorkspaceName?.(integration) ?? integration.workspaceName)
    : undefined
  const showDisconnect = isConnected || isPaused
  const showConnect = needsConnection && canConnect
  const showCredentials =
    hasCredentials && canEditCredentials && (showDisconnect || needsConnection)
  const credentialsPrimary = showCredentials && !showDisconnect && !showConnect
  // A connect that needs typed input lives in the setup card; a one-click
  // connect is the header's primary action.
  const connectInSetup = entry.connectForm === true && needsConnection
  const health = integration?.health
    ? {
        ...integration.health,
        attentionCount: historyAvailable ? (integration.health.attentionCount ?? 0) : 0,
      }
    : emptyHealth

  const description =
    (workspaceName
      ? intl.formatMessage(
          {
            id: 'admin.settings.integrations.integrationDetail.connectedTo',
            defaultMessage: 'Connected to {workspace}',
          },
          { workspace: workspaceName }
        )
      : null) || intl.formatMessage(setup.summary)

  const connection = (
    <Suspense fallback={null}>
      <ConnectionActions integrationId={integration?.id} isConnected={showDisconnect} />
    </Suspense>
  )

  const docs = catalog.docsUrl && (
    <DocsLink href={catalog.docsUrl} className="text-[13px] text-muted-foreground">
      <FormattedMessage
        id="admin.settings.integrations.integrationDetail.learnHow"
        defaultMessage="Learn how to set up {name}"
        values={{ name: catalog.name }}
      />
    </DocsLink>
  )
  const credentials = showCredentials && (
    <Button
      variant={credentialsPrimary ? 'default' : 'outline'}
      size="sm"
      onClick={() => setCredentialsOpen(true)}
    >
      <FormattedMessage
        id="admin.settings.integrations.integrationDetail.configureCredentials"
        defaultMessage="Configure credentials"
      />
    </Button>
  )
  const config = integration && entry.renderConfig?.({ integration, isConnected })
  const summary = intl.formatMessage(setup.summary)
  const userApp = catalog.category === 'support_crm' || catalog.category === 'user_data'
  return (
    <SettingsPage
      title={catalog.name}
      description={description}
      crumbs={[
        {
          label: intl.formatMessage({
            id: 'admin.settings.integrations.integrationDetail.integrations',
            defaultMessage: 'Integrations',
          }),
          to: '/admin/settings/integrations',
        },
      ]}
      logo={
        <div
          className={`flex size-6 shrink-0 items-center justify-center rounded-md ${catalog.iconBg}`}
        >
          <Icon className="size-3.5 text-white" />
        </div>
      }
      actions={
        <div className="flex flex-wrap items-center justify-end gap-3">
          {isPaused && <StateBadge state="off" />}
          {!showDisconnect && docs}
          {!showDisconnect && credentials}
          {showConnect && !connectInSetup && connection}
        </div>
      }
    >
      {integration && status !== 'pending' && (
        <SettingsCard>
          <IntegrationHealthPanel
            embedded
            health={health}
            onViewHistory={historyAvailable ? () => setHistoryOpen(true) : undefined}
          />
        </SettingsCard>
      )}

      {integration && showDisconnect && (
        <DirectorySearch.Provider value={appSearch}>
          <FooterContext.Provider
            value={{
              about: (
                <>
                  <p className="text-sm text-muted-foreground">
                    {intl.formatMessage(setup.description)}
                  </p>
                  {docs}
                </>
              ),
              actions: (
                <>
                  {credentials}
                  {connection}
                </>
              ),
              summary: workspaceName || catalog.name,
              name: summary,
            }}
          >
            <Suspense fallback={<Skeleton className="h-40 w-full" />}>
              {userApp ? (
                <>
                  {type === 'zendesk' && (
                    <IntegrationSection area="feedback" summary={summary}>
                      <p className="text-sm">{summary}</p>
                      {docs}
                    </IntegrationSection>
                  )}
                  <IntegrationSection area="users" summary={summary}>
                    {config ?? <p className="text-sm">{summary}</p>}
                  </IntegrationSection>
                  <IntegrationFooter />
                </>
              ) : (
                config
              )}
            </Suspense>
          </FooterContext.Provider>
        </DirectorySearch.Provider>
      )}

      {needsConnection && (
        <IntegrationSetupCard
          {...setupCopy(intl, setup, catalog.name)}
          connectionForm={connectInSetup && showConnect ? connection : undefined}
        />
      )}

      <Dialog open={historyOpen} onOpenChange={setHistoryOpen}>
        <DialogContent className="max-h-[min(80vh,720px)] sm:max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              <FormattedMessage
                id="admin.settings.integrations.integrationDetail.syncHistory"
                defaultMessage="Sync history"
              />
            </DialogTitle>
          </DialogHeader>
          {historyOpen && <IntegrationSyncHistory key={type} provider={type} />}
        </DialogContent>
      </Dialog>

      {hasCredentials && canEditCredentials && (
        <PlatformCredentialsDialog
          integrationType={type}
          integrationName={catalog.name}
          fields={platformCredentialFields}
          open={credentialsOpen}
          onOpenChange={setCredentialsOpen}
        />
      )}
    </SettingsPage>
  )
}
