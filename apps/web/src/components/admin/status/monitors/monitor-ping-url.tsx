/**
 * A Heartbeat monitor's ping URL, shown once: after create, a switch to
 * Heartbeat, or a new URL. It is never kept in the page's address or cache.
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

export function PingUrlDialog({ url, onClose }: { url: string | null; onClose: () => void }) {
  const intl = useIntl()
  const [copied, setCopied] = useState(false)
  return (
    <Dialog open={url !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {intl.formatMessage({
              id: 'admin.status.monitors.ping.title',
              defaultMessage: 'Ping URL',
            })}
          </DialogTitle>
          <DialogDescription>
            {intl.formatMessage({
              id: 'admin.status.monitors.ping.once',
              defaultMessage:
                'Have your job request this URL each time it runs. Copy it now: it is shown only once.',
            })}
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Input
            readOnly
            value={url ?? ''}
            className="font-mono text-xs"
            onFocus={(e) => e.target.select()}
          />
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              if (!url) return
              void navigator.clipboard?.writeText(url).then(() => setCopied(true))
            }}
          >
            {copied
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
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            {intl.formatMessage({ id: 'admin.status.monitors.ping.done', defaultMessage: 'Done' })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
