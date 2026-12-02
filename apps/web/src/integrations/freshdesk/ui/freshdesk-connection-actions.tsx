import { useState } from 'react'
import { ArrowPathIcon, CheckCircleIcon, ExclamationCircleIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { saveFreshdeskKeyFn } from '@/integrations/freshdesk/server/functions'
import { useDeleteIntegration } from '@/lib/client/mutations'
import { errorText } from '@/lib/client/error-text'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { PROVIDER_WORDS } from '@/components/admin/settings/integrations/provider-words'

interface FreshdeskConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
  subdomain?: string
}

const WORDS = {
  saveFailed: {
    id: 'admin.integrationProviders.freshdesk.saveFailed',
    defaultMessage: 'Failed to save credentials',
  },
  saved: {
    id: 'admin.integrationProviders.freshdesk.saved',
    defaultMessage: 'Credentials saved and verified!',
  },
  subdomain: {
    id: 'admin.integrationProviders.freshdesk.subdomain',
    defaultMessage: 'Freshdesk Subdomain',
  },
  subdomainPlaceholder: {
    id: 'admin.integrationProviders.freshdesk.subdomainPlaceholder',
    defaultMessage: 'yourcompany',
  },
  subdomainHint: {
    id: 'admin.integrationProviders.freshdesk.subdomainHint',
    defaultMessage: 'The subdomain from your Freshdesk URL (e.g., yourcompany.freshdesk.com)',
  },
  apiKey: {
    id: 'admin.integrationProviders.freshdesk.apiKey',
    defaultMessage: 'Freshdesk API Key',
  },
  apiKeyPlaceholder: {
    id: 'admin.integrationProviders.freshdesk.apiKeyPlaceholder',
    defaultMessage: 'Your Freshdesk API key',
  },
  apiKeyHint: {
    id: 'admin.integrationProviders.freshdesk.apiKeyHint',
    defaultMessage: 'Find your API key in Freshdesk under Profile Settings → API Key',
  },
} satisfies Record<string, MessageDescriptor>

export function FreshdeskConnectionActions({
  integrationId,
  isConnected,
  subdomain,
}: FreshdeskConnectionActionsProps) {
  const intl = useIntl()
  const deleteMutation = useDeleteIntegration()
  const [subdomainValue, setSubdomainValue] = useState(subdomain || '')
  const [apiKey, setApiKey] = useState('')
  const [saving, setSaving] = useState(false)
  const [showSuccess, setShowSuccess] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [disconnectDialogOpen, setDisconnectDialogOpen] = useState(false)

  const handleSave = async () => {
    if (!subdomainValue.trim() || !apiKey.trim()) return

    setSaving(true)
    setError(null)
    setShowSuccess(false)
    try {
      await saveFreshdeskKeyFn({
        data: {
          subdomain: subdomainValue.trim(),
          apiKey: apiKey.trim(),
        },
      })
      setShowSuccess(true)
      const timer = setTimeout(() => setShowSuccess(false), 3000)
      return () => clearTimeout(timer)
    } catch (err) {
      setError(errorText(err, intl.formatMessage(WORDS.saveFailed)))
    } finally {
      setSaving(false)
    }
  }

  const handleDisconnect = () => {
    if (!integrationId) return
    deleteMutation.mutate({ id: integrationId })
  }

  const disconnecting = deleteMutation.isPending

  if (isConnected) {
    return (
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
          title={intl.formatMessage(PROVIDER_WORDS.disconnectTitle, { name: 'Freshdesk' })}
          description={disconnectDescription(intl, 'ticketSynchronization', 'Freshdesk')}
          confirmLabel={intl.formatMessage(PROVIDER_WORDS.disconnect)}
          isPending={disconnecting}
          onConfirm={handleDisconnect}
        />
      </div>
    )
  }

  return (
    <>
      {showSuccess && (
        <div className="flex items-center gap-2 rounded-lg border border-green-500/30 bg-green-500/10 px-3 py-2 text-sm text-green-600 dark:text-green-400">
          <CheckCircleIcon className="h-4 w-4" />
          <span>{intl.formatMessage(WORDS.saved)}</span>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          <ExclamationCircleIcon className="h-4 w-4" />
          <span>{error}</span>
        </div>
      )}

      <div className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="subdomain" className="text-sm">
            {intl.formatMessage(WORDS.subdomain)}
          </Label>
          <Input
            id="subdomain"
            type="text"
            placeholder={intl.formatMessage(WORDS.subdomainPlaceholder)}
            value={subdomainValue}
            onChange={(e) => setSubdomainValue(e.target.value)}
            disabled={saving}
          />
          <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.subdomainHint)}</p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="api-key" className="text-sm">
            {intl.formatMessage(WORDS.apiKey)}
          </Label>
          <Input
            id="api-key"
            type="password"
            placeholder={intl.formatMessage(WORDS.apiKeyPlaceholder)}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            disabled={saving}
          />
          <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.apiKeyHint)}</p>
        </div>

        <Button onClick={handleSave} disabled={saving || !subdomainValue.trim() || !apiKey.trim()}>
          {saving ? (
            <>
              <ArrowPathIcon className="me-2 h-4 w-4 animate-spin" />
              {intl.formatMessage(PROVIDER_WORDS.saving)}
            </>
          ) : (
            intl.formatMessage(PROVIDER_WORDS.save)
          )}
        </Button>
      </div>
    </>
  )
}
