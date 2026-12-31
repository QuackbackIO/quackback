'use client'

import { useState } from 'react'
import { ArrowPathIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { saveShortcutTokenFn } from '@/integrations/shortcut/server/functions'
import { useDeleteIntegration } from '@/lib/client/mutations'
import { useQueryClient } from '@tanstack/react-query'
import { errorText } from '@/lib/client/error-text'
import { disconnectDescription } from '@/components/admin/settings/integrations/disconnect-words'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { PROVIDER_WORDS } from '@/components/admin/settings/integrations/provider-words'

interface ShortcutConnectionActionsProps {
  integrationId?: string
  isConnected: boolean
}

const WORDS = {
  saveFailed: {
    id: 'admin.integrationProviders.shortcut.saveFailed',
    defaultMessage: 'Failed to save API token',
  },
  token: { id: 'admin.integrationProviders.shortcut.token', defaultMessage: 'API Token' },
  tokenPlaceholder: {
    id: 'admin.integrationProviders.shortcut.tokenPlaceholder',
    defaultMessage: 'Paste your Shortcut API token',
  },
} satisfies Record<string, MessageDescriptor>

export function ShortcutConnectionActions({
  integrationId,
  isConnected,
}: ShortcutConnectionActionsProps) {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const deleteMutation = useDeleteIntegration()
  const [apiToken, setApiToken] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [disconnectDialogOpen, setDisconnectDialogOpen] = useState(false)

  const handleSaveToken = async () => {
    if (!apiToken.trim()) return
    setSaving(true)
    setError(null)
    try {
      await saveShortcutTokenFn({ data: { apiToken: apiToken.trim() } })
      setApiToken('')
      queryClient.invalidateQueries({ queryKey: ['admin', 'integrations'] })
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

  return (
    <>
      {error && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      )}

      {!isConnected && (
        <div className="flex flex-col gap-2">
          <Label htmlFor="shortcut-token" className="text-sm">
            {intl.formatMessage(WORDS.token)}
          </Label>
          <div className="flex items-center gap-2">
            <Input
              id="shortcut-token"
              type="password"
              placeholder={intl.formatMessage(WORDS.tokenPlaceholder)}
              value={apiToken}
              onChange={(e) => setApiToken(e.target.value)}
              disabled={saving}
              className="w-64"
            />
            <Button onClick={handleSaveToken} disabled={saving || !apiToken.trim()}>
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
            title={intl.formatMessage(PROVIDER_WORDS.disconnectTitle, { name: 'Shortcut' })}
            description={disconnectDescription(intl, 'storySyncing', 'Shortcut')}
            confirmLabel={intl.formatMessage(PROVIDER_WORDS.disconnect)}
            isPending={disconnecting}
            onConfirm={handleDisconnect}
          />
        </div>
      )}
    </>
  )
}
