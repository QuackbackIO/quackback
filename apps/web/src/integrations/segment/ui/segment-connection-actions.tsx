import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { useDeleteIntegration } from '@/lib/client/mutations'
import { saveSegmentConnectionFn } from '@/lib/server/functions/segment-integration'
import { errorText } from '@/lib/client/error-text'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { PROVIDER_WORDS } from '@/components/admin/settings/integrations/provider-words'

const WORDS = {
  disconnectDescription: {
    id: 'admin.integrationProviders.segment.disconnectDescription',
    defaultMessage: 'Inbound identify events and outbound membership sync will stop immediately.',
  },
  signingSecret: {
    id: 'admin.integrationProviders.segment.signingSecret',
    defaultMessage: 'Inbound signing secret',
  },
  writeKey: {
    id: 'admin.integrationProviders.segment.writeKey',
    defaultMessage: 'Source write key (optional)',
  },
  pushMembership: {
    id: 'admin.integrationProviders.segment.pushMembership',
    defaultMessage: 'Push segment membership changes back to Segment',
  },
  connectFailed: {
    id: 'admin.integrationProviders.segment.connectFailed',
    defaultMessage: 'Failed to connect Segment',
  },
  saving: { id: 'admin.integrationProviders.segment.saving', defaultMessage: 'Saving…' },
  connect: { id: 'admin.integrationProviders.segment.connect', defaultMessage: 'Connect Segment' },
} satisfies Record<string, MessageDescriptor>

export function SegmentConnectionActions(props: { integrationId?: string; isConnected: boolean }) {
  const intl = useIntl()
  const [incomingSecret, setIncomingSecret] = useState('')
  const [writeKey, setWriteKey] = useState('')
  const [outgoingEnabled, setOutgoingEnabled] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const deleteMutation = useDeleteIntegration()

  if (props.isConnected) {
    return (
      <>
        <Button variant="outline" size="sm" onClick={() => setConfirmOpen(true)}>
          {intl.formatMessage(PROVIDER_WORDS.disconnect)}
        </Button>
        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title={intl.formatMessage(PROVIDER_WORDS.disconnectTitle, { name: 'Segment' })}
          description={intl.formatMessage(WORDS.disconnectDescription)}
          confirmLabel={intl.formatMessage(PROVIDER_WORDS.disconnect)}
          isPending={deleteMutation.isPending}
          onConfirm={() => {
            if (props.integrationId) deleteMutation.mutate({ id: props.integrationId })
          }}
        />
      </>
    )
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="segment-incoming-secret">{intl.formatMessage(WORDS.signingSecret)}</Label>
        <Input
          id="segment-incoming-secret"
          type="password"
          autoComplete="new-password"
          value={incomingSecret}
          onChange={(event) => setIncomingSecret(event.target.value)}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="segment-write-key">{intl.formatMessage(WORDS.writeKey)}</Label>
        <Input
          id="segment-write-key"
          type="password"
          autoComplete="new-password"
          value={writeKey}
          onChange={(event) => setWriteKey(event.target.value)}
        />
      </div>
      <label className="flex min-h-11 items-center gap-3 text-sm">
        <Checkbox
          checked={outgoingEnabled}
          onCheckedChange={(checked) => setOutgoingEnabled(checked === true)}
          data-in-label
        />
        {intl.formatMessage(WORDS.pushMembership)}
      </label>
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      <Button
        disabled={saving || incomingSecret.trim().length < 16}
        onClick={async () => {
          setSaving(true)
          setError(null)
          try {
            await saveSegmentConnectionFn({
              data: {
                incomingSecret: incomingSecret.trim(),
                writeKey: writeKey.trim() || undefined,
                outgoingEnabled,
              },
            })
            window.location.reload()
          } catch (cause) {
            setError(errorText(cause, intl.formatMessage(WORDS.connectFailed)))
          } finally {
            setSaving(false)
          }
        }}
      >
        {saving ? intl.formatMessage(WORDS.saving) : intl.formatMessage(WORDS.connect)}
      </Button>
    </div>
  )
}
