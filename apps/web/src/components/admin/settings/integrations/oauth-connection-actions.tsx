import { useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { ArrowPathIcon, CheckCircleIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { useDeleteIntegration } from '@/lib/client/mutations'
import { toastError } from '@/lib/client/error-notice'
import { useOAuthResult } from './use-oauth-result'

interface OAuthConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
  /** The search param key used for the OAuth callback (e.g. "github", "slack") */
  searchParamKey: string
  /** Server function that returns the OAuth connect URL */
  getConnectUrl: () => Promise<string>
  /** Display name for the disconnect dialog (e.g. "GitHub", "Slack") */
  displayName: string
  /** Description for the disconnect dialog */
  disconnectDescription: string
  /** Connect button label. Defaults to "Connect {displayName}". */
  connectLabel?: string
}

export function OAuthConnectionActions({
  integrationId,
  isConnected,
  searchParamKey,
  getConnectUrl,
  displayName,
  disconnectDescription,
  connectLabel: connectLabelProp,
}: OAuthConnectionActionsProps) {
  const intl = useIntl()
  const connectLabel =
    connectLabelProp ??
    intl.formatMessage(
      {
        id: 'admin.settings.integrations.oauthConnectionActions.connect',
        defaultMessage: 'Connect {name}',
      },
      { name: displayName }
    )
  const deleteMutation = useDeleteIntegration()
  const showSuccess = useOAuthResult(searchParamKey, displayName)
  const [connecting, setConnecting] = useState(false)
  const [disconnectDialogOpen, setDisconnectDialogOpen] = useState(false)

  const handleConnect = async () => {
    setConnecting(true)
    try {
      const url = await getConnectUrl()
      window.location.href = url
    } catch (err) {
      console.error('Failed to get connect URL:', err)
      toastError(
        err,
        intl.formatMessage({
          id: 'admin.settings.integrations.oauthConnectionActions.startFailed',
          defaultMessage: "Couldn't start connection. Try again.",
        })
      )
      setConnecting(false)
    }
  }

  const handleDisconnect = () => {
    if (!integrationId) return
    deleteMutation.mutate({ id: integrationId })
  }

  const disconnecting = deleteMutation.isPending

  return (
    <>
      {showSuccess && (
        <div className="flex items-center gap-2 rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-sm text-success">
          <CheckCircleIcon className="h-4 w-4" />
          <span>
            <FormattedMessage
              id="admin.settings.integrations.oauthConnectionActions.connected"
              defaultMessage="Connected."
            />
          </span>
        </div>
      )}

      <div className="flex items-center gap-2">
        {!isConnected && (
          <Button size="sm" onClick={handleConnect} disabled={connecting}>
            {connecting ? (
              <>
                <ArrowPathIcon className="me-2 h-4 w-4 animate-spin" />
                <FormattedMessage
                  id="admin.settings.integrations.oauthConnectionActions.connecting"
                  defaultMessage="Connecting…"
                />
              </>
            ) : (
              connectLabel
            )}
          </Button>
        )}

        {isConnected && (
          <>
            <Button
              variant="outline"
              size="sm"
              disabled={disconnecting}
              onClick={() => setDisconnectDialogOpen(true)}
            >
              {disconnecting ? (
                <>
                  <ArrowPathIcon className="me-2 h-4 w-4 animate-spin" />
                  <FormattedMessage
                    id="admin.settings.integrations.oauthConnectionActions.disconnecting"
                    defaultMessage="Disconnecting…"
                  />
                </>
              ) : (
                intl.formatMessage({
                  id: 'admin.settings.integrations.oauthConnectionActions.disconnect',
                  defaultMessage: 'Disconnect',
                })
              )}
            </Button>
            <ConfirmDialog
              open={disconnectDialogOpen}
              onOpenChange={setDisconnectDialogOpen}
              title={intl.formatMessage(
                {
                  id: 'admin.settings.integrations.oauthConnectionActions.disconnectTitle',
                  defaultMessage: 'Disconnect {name}?',
                },
                { name: displayName }
              )}
              description={disconnectDescription}
              confirmLabel={intl.formatMessage({
                id: 'admin.settings.integrations.oauthConnectionActions.disconnect',
                defaultMessage: 'Disconnect',
              })}
              isPending={disconnecting}
              onConfirm={handleDisconnect}
            />
          </>
        )}
      </div>
    </>
  )
}
