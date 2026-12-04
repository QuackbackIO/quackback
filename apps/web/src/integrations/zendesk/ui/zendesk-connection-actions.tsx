'use client'

import { useState } from 'react'
import { ArrowPathIcon, CheckCircleIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { getZendeskConnectUrl } from '@/integrations/zendesk/server/functions'
import { useDeleteIntegration } from '@/lib/client/mutations'
import { toastError } from '@/lib/client/error-notice'
import { useOAuthResult } from '@/components/admin/settings/integrations/oauth-connection-actions'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { PROVIDER_WORDS } from '@/components/admin/settings/integrations/provider-words'

interface ZendeskConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
}

const SUBDOMAIN_PATTERN = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/

/** The host every Zendesk subdomain sits under; a domain, never translated. */
const ZENDESK_HOST_SUFFIX = '.zendesk.com'

const WORDS = {
  subdomainRequired: {
    id: 'admin.integrationProviders.zendesk.subdomainRequired',
    defaultMessage: 'Subdomain is required',
  },
  subdomainInvalid: {
    id: 'admin.integrationProviders.zendesk.subdomainInvalid',
    defaultMessage: 'Must be lowercase alphanumeric with hyphens (e.g. your-company)',
  },
  connectFailed: {
    id: 'admin.integrationProviders.zendesk.connectFailed',
    defaultMessage: "Couldn't start connection. Try again.",
  },
  connected: {
    id: 'admin.integrationProviders.zendesk.connected',
    defaultMessage: 'Connected successfully!',
  },
  subdomain: {
    id: 'admin.integrationProviders.zendesk.subdomain',
    defaultMessage: 'Zendesk Subdomain',
  },
  subdomainPlaceholder: {
    id: 'admin.integrationProviders.zendesk.subdomainPlaceholder',
    defaultMessage: 'your-company',
  },
} satisfies Record<string, MessageDescriptor>

export function ZendeskConnectionActions({
  integrationId,
  isConnected,
}: ZendeskConnectionActionsProps) {
  const intl = useIntl()
  const deleteMutation = useDeleteIntegration()
  const showSuccess = useOAuthResult('zendesk', 'Zendesk')
  const [connecting, setConnecting] = useState(false)
  const [disconnectDialogOpen, setDisconnectDialogOpen] = useState(false)
  const [subdomain, setSubdomain] = useState('')
  const [subdomainError, setSubdomainError] = useState('')

  const handleConnect = async () => {
    const trimmed = subdomain.trim().toLowerCase()
    if (!trimmed) {
      setSubdomainError(intl.formatMessage(WORDS.subdomainRequired))
      return
    }
    if (!SUBDOMAIN_PATTERN.test(trimmed)) {
      setSubdomainError(intl.formatMessage(WORDS.subdomainInvalid))
      return
    }
    setSubdomainError('')
    setConnecting(true)
    try {
      const url = await getZendeskConnectUrl({ data: { subdomain: trimmed } })
      window.location.href = url
    } catch (err) {
      console.error('Failed to get connect URL:', err)
      toastError(err, intl.formatMessage(WORDS.connectFailed))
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
        <div className="flex items-center gap-2 rounded-lg border border-green-500/30 bg-green-500/10 px-3 py-2 text-sm text-green-600 dark:text-green-400">
          <CheckCircleIcon className="h-4 w-4" />
          <span>{intl.formatMessage(WORDS.connected)}</span>
        </div>
      )}

      {!isConnected && (
        <div className="flex w-full flex-col gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="zendesk-subdomain">{intl.formatMessage(WORDS.subdomain)}</Label>
            <div className="flex items-center gap-2">
              <Input
                id="zendesk-subdomain"
                placeholder={intl.formatMessage(WORDS.subdomainPlaceholder)}
                value={subdomain}
                onChange={(e) => {
                  setSubdomain(e.target.value)
                  setSubdomainError('')
                }}
                onKeyDown={(e) => e.key === 'Enter' && handleConnect()}
                className="max-w-[200px]"
              />
              <span className="text-muted-foreground text-sm" dir="ltr">
                {ZENDESK_HOST_SUFFIX}
              </span>
            </div>
            {subdomainError && <p className="text-destructive text-sm">{subdomainError}</p>}
          </div>
          <div className="flex justify-end">
            <Button onClick={handleConnect} disabled={connecting}>
              {connecting ? (
                <>
                  <ArrowPathIcon className="me-2 h-4 w-4 animate-spin" />
                  {intl.formatMessage(PROVIDER_WORDS.connecting)}
                </>
              ) : (
                intl.formatMessage(PROVIDER_WORDS.connect)
              )}
            </Button>
          </div>
        </div>
      )}

      {isConnected && (
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={disconnecting}
            onClick={() => setDisconnectDialogOpen(true)}
          >
            {disconnecting ? (
              <>
                <ArrowPathIcon className="me-2 h-4 w-4 animate-spin" />
                {intl.formatMessage(PROVIDER_WORDS.disconnecting)}
              </>
            ) : (
              intl.formatMessage(PROVIDER_WORDS.disconnect)
            )}
          </Button>
          <ConfirmDialog
            open={disconnectDialogOpen}
            onOpenChange={setDisconnectDialogOpen}
            title={intl.formatMessage(PROVIDER_WORDS.disconnectTitle, { name: 'Zendesk' })}
            description={disconnectDescription(intl, 'supportData', 'Zendesk')}
            confirmLabel={intl.formatMessage(PROVIDER_WORDS.disconnect)}
            isPending={disconnecting}
            onConfirm={handleDisconnect}
          />
        </div>
      )}
    </>
  )
}
