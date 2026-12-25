/**
 * A Heartbeat monitor's ping URL or an Inbound alert monitor's webhook URL,
 * shown once: after create, a switch to that type, or a new URL. It is never
 * kept in the page's address or cache.
 */
import { useState } from 'react'
import { useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

export function PingUrlDialog({
  url,
  kind = 'ping',
  onClose,
}: {
  url: string | null
  kind?: 'ping' | 'webhook'
  onClose: () => void
}) {
  return url ? <IssuedUrl kind={kind} url={url} onClose={onClose} /> : null
}

function IssuedUrl({
  url,
  kind,
  onClose,
}: {
  url: string
  kind: 'ping' | 'webhook'
  onClose: () => void
}) {
  const intl = useIntl()
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {kind === 'webhook'
              ? intl.formatMessage({
                  id: 'admin.status.monitors.inbound.webhookUrl',
                  defaultMessage: 'Webhook URL',
                })
              : intl.formatMessage({
                  id: 'admin.status.monitors.ping.title',
                  defaultMessage: 'Ping URL',
                })}
          </DialogTitle>
          <DialogDescription>
            {kind === 'webhook'
              ? intl.formatMessage({
                  id: 'admin.status.monitors.inbound.once',
                  defaultMessage:
                    'Copy this private URL now. It appears only once. Configure your tool to POST JSON here for both Down and Up events.',
                })
              : intl.formatMessage({
                  id: 'admin.status.monitors.ping.once',
                  defaultMessage:
                    'Have your job request this URL each time it runs. Copy it now: it is shown only once.',
                })}
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Input
            readOnly
            value={url}
            className="font-mono text-xs"
            onFocus={(e) => e.target.select()}
          />
          <Button
            type="button"
            variant="outline"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(url)
                setCopyState('copied')
              } catch {
                setCopyState('failed')
              }
            }}
          >
            {copyState === 'copied'
              ? intl.formatMessage({
                  id: 'admin.status.monitors.ping.copied',
                  defaultMessage: 'Copied',
                })
              : intl.formatMessage({
                  id: 'admin.status.monitors.ping.copy',
                  defaultMessage: 'Copy',
                })}
          </Button>
        </div>
        {copyState === 'failed' && (
          <p role="alert" className="text-sm text-destructive">
            {intl.formatMessage({
              id: 'admin.status.monitors.ping.copyFailed',
              defaultMessage: 'Copy failed. Select the URL and copy it manually before closing.',
            })}
          </p>
        )}
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            {intl.formatMessage({ id: 'admin.status.monitors.ping.done', defaultMessage: 'Done' })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
