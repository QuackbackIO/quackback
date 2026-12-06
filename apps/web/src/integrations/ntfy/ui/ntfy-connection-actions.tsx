import { useState, useRef, useEffect } from 'react'
import { ArrowPathIcon, CheckCircleIcon, ExclamationCircleIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { useDeleteIntegration } from '@/lib/client/mutations'
import { saveNtfyFn } from '@/integrations/ntfy/server/functions'
import { errorText } from '@/lib/client/error-text'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { PROVIDER_WORDS } from '@/components/admin/settings/integrations/provider-words'

interface NtfyConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
}

const WORDS = {
  saveFailed: {
    id: 'admin.integrationProviders.ntfy.saveFailed',
    defaultMessage: 'Failed to save ntfy settings',
  },
  saved: {
    id: 'admin.integrationProviders.ntfy.saved',
    defaultMessage: 'ntfy connected and verified!',
  },
  topicUrl: { id: 'admin.integrationProviders.ntfy.topicUrl', defaultMessage: 'ntfy Topic URL' },
  topicHint: {
    id: 'admin.integrationProviders.ntfy.topicHint',
    defaultMessage: 'The full URL of your ntfy topic, e.g. https://ntfy.sh/my-topic',
  },
  token: { id: 'admin.integrationProviders.ntfy.token', defaultMessage: 'Access token' },
  tokenPlaceholder: {
    id: 'admin.integrationProviders.ntfy.tokenPlaceholder',
    defaultMessage: 'tk_… (optional, for protected topics)',
  },
  tokenHint: {
    id: 'admin.integrationProviders.ntfy.tokenHint',
    defaultMessage: 'Required only for protected or self-hosted topics',
  },
} satisfies Record<string, MessageDescriptor>

export function NtfyConnectionActions({ integrationId, isConnected }: NtfyConnectionActionsProps) {
  const intl = useIntl()
  const deleteMutation = useDeleteIntegration()
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  const [saving, setSaving] = useState(false)
  const [showSuccess, setShowSuccess] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [disconnectDialogOpen, setDisconnectDialogOpen] = useState(false)
  const successTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (successTimer.current) clearTimeout(successTimer.current)
    },
    []
  )

  const handleSave = async () => {
    if (!url.trim()) return

    setSaving(true)
    setError(null)
    setShowSuccess(false)
    try {
      await saveNtfyFn({
        data: {
          url: url.trim(),
          token: token.trim() || undefined,
        },
      })
      setShowSuccess(true)
      if (successTimer.current) clearTimeout(successTimer.current)
      successTimer.current = setTimeout(() => setShowSuccess(false), 3000)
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
          title={intl.formatMessage(PROVIDER_WORDS.disconnectTitle, { name: 'ntfy' })}
          description={disconnectDescription(intl, 'pushNotifications', 'ntfy')}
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

      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Label htmlFor="ntfy-url" className="text-sm">
            {intl.formatMessage(WORDS.topicUrl)}
          </Label>
          <Input
            id="ntfy-url"
            type="url"
            placeholder="https://ntfy.sh/my-topic"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            disabled={saving}
          />
          <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.topicHint)}</p>
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="ntfy-token" className="text-sm">
            {intl.formatMessage(WORDS.token)}
            <span className="ms-1 text-muted-foreground font-normal">
              {intl.formatMessage(PROVIDER_WORDS.optional)}
            </span>
          </Label>
          <Input
            id="ntfy-token"
            type="password"
            placeholder={intl.formatMessage(WORDS.tokenPlaceholder)}
            value={token}
            onChange={(e) => setToken(e.target.value)}
            disabled={saving}
          />
          <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.tokenHint)}</p>
        </div>

        <Button onClick={handleSave} disabled={saving || !url.trim()} className="self-start">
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
