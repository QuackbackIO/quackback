import { useState } from 'react'
import { ArrowPathIcon, CheckCircleIcon, ExclamationCircleIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { saveStripeKeyFn } from '@/integrations/stripe/server/functions'
import { useDeleteIntegration } from '@/lib/client/mutations'
import { errorText } from '@/lib/client/error-text'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { PROVIDER_WORDS } from '@/components/admin/settings/integrations/provider-words'

interface StripeConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
  apiKey?: string
}

const WORDS = {
  saveFailed: {
    id: 'admin.integrationProviders.stripe.saveFailed',
    defaultMessage: 'Failed to save API key',
  },
  saved: {
    id: 'admin.integrationProviders.stripe.saved',
    defaultMessage: 'API key saved and verified!',
  },
  apiKey: { id: 'admin.integrationProviders.stripe.apiKey', defaultMessage: 'Stripe API Key' },
  apiKeyPlaceholder: {
    id: 'admin.integrationProviders.stripe.apiKeyPlaceholder',
    defaultMessage: 'sk_live_... or rk_live_...',
  },
  apiKeyHint: {
    id: 'admin.integrationProviders.stripe.apiKeyHint',
    defaultMessage: 'Use a restricted API key with read-only access to customer and payment data.',
  },
} satisfies Record<string, MessageDescriptor>

export function StripeConnectionActions({
  integrationId,
  isConnected,
  apiKey,
}: StripeConnectionActionsProps) {
  const intl = useIntl()
  const deleteMutation = useDeleteIntegration()
  const [key, setKey] = useState(apiKey || '')
  const [saving, setSaving] = useState(false)
  const [showSuccess, setShowSuccess] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [disconnectDialogOpen, setDisconnectDialogOpen] = useState(false)

  const handleSave = async () => {
    if (!key.trim()) return

    setSaving(true)
    setError(null)
    setShowSuccess(false)
    try {
      await saveStripeKeyFn({ data: { apiKey: key.trim() } })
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
          title={intl.formatMessage(PROVIDER_WORDS.disconnectTitle, { name: 'Stripe' })}
          description={disconnectDescription(intl, 'customerLookups', 'Stripe')}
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

      <div className="flex flex-col gap-2">
        <Label htmlFor="api-key" className="text-sm">
          {intl.formatMessage(WORDS.apiKey)}
        </Label>
        <div className="flex gap-2">
          <Input
            id="api-key"
            type="password"
            placeholder={intl.formatMessage(WORDS.apiKeyPlaceholder)}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            disabled={saving}
            className="flex-1"
          />
          <Button onClick={handleSave} disabled={saving || !key.trim()}>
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
        <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.apiKeyHint)}</p>
      </div>
    </>
  )
}
