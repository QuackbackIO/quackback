'use client'

import { FormattedMessage, useIntl } from 'react-intl'
import { useState, useTransition } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { SecretRevealDialog } from '@/components/shared/secret-reveal-dialog'
import { Button } from '@/components/ui/button'
import { CheckboxGroup } from '@/components/ui/checkbox-group'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { createWebhookFn } from '@/lib/server/functions/webhooks'
import { isPlanRefusal } from '@/lib/shared/describe-upgrade'
import { WEBHOOK_EVENTS, WEBHOOK_EVENT_CONFIG } from '@/lib/shared/webhook-events'
import { webhookEventLabel } from './webhook-event-words'
import { webhookEventDescription } from './webhook-event-descriptions'
import { errorText } from '@/lib/client/error-text'

interface CreateWebhookDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onPlanRefusal?: () => void
}

export function CreateWebhookDialog({
  open,
  onOpenChange,
  onPlanRefusal,
}: CreateWebhookDialogProps) {
  const intl = useIntl()
  const router = useRouter()
  const queryClient = useQueryClient()
  const [isPending, startTransition] = useTransition()

  // Form state
  const [url, setUrl] = useState('')
  const [selectedEvents, setSelectedEvents] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)

  // Secret reveal state
  const [createdSecret, setCreatedSecret] = useState<string | null>(null)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)

    if (selectedEvents.length === 0) {
      setError(
        intl.formatMessage({
          id: 'admin.settings.developers.webhookForm.selectAnEvent',
          defaultMessage: 'Select at least one event',
        })
      )
      return
    }

    try {
      const result = await createWebhookFn({
        data: {
          url,
          events: selectedEvents as (typeof WEBHOOK_EVENTS)[number][],
        },
      })

      startTransition(() => {
        queryClient.invalidateQueries({ queryKey: ['admin', 'webhooks'] })
        router.invalidate()
      })

      // Show secret reveal
      setCreatedSecret(result.secret)
    } catch (err) {
      if (isPlanRefusal(err)) {
        onPlanRefusal?.()
        return
      }
      setError(
        errorText(
          err,
          intl.formatMessage({
            id: 'admin.settings.developers.webhookForm.createFailed',
            defaultMessage: 'Failed to create webhook',
          })
        )
      )
    }
  }

  const handleClose = () => {
    setUrl('')
    setSelectedEvents([])
    setError(null)
    setCreatedSecret(null)
    onOpenChange(false)
  }

  const toggleEvent = (eventId: string) => {
    setSelectedEvents((prev) =>
      prev.includes(eventId) ? prev.filter((e) => e !== eventId) : [...prev, eventId]
    )
  }

  // Secret reveal view
  if (createdSecret) {
    return (
      <SecretRevealDialog
        open={open}
        onOpenChange={handleClose}
        title={intl.formatMessage({
          id: 'admin.settings.developers.webhookForm.createdTitle',
          defaultMessage: 'Webhook created',
        })}
        description={intl.formatMessage({
          id: 'admin.settings.developers.webhookForm.createdDescription',
          defaultMessage: "Save your signing secret now. You won't be able to see it again.",
        })}
        secretLabel={intl.formatMessage({
          id: 'admin.settings.developers.webhookForm.signingSecret',
          defaultMessage: 'Signing secret',
        })}
        secretValue={createdSecret}
        confirmLabel={intl.formatMessage({
          id: 'admin.settings.developers.webhookForm.savedSecret',
          defaultMessage: "I've saved my secret",
        })}
      >
        <div className="text-xs text-muted-foreground space-y-1">
          <p>
            <FormattedMessage
              id="admin.settings.developers.webhookForm.verificationHeader"
              defaultMessage="<b>Verification:</b> Each webhook includes an {header} header."
              values={{
                b: (chunks) => <strong>{chunks}</strong>,
                header: (
                  <code className="bg-muted px-1 rounded" dir="ltr">
                    X-Quackback-Signature
                  </code>
                ),
              }}
            />
          </p>
          <p>
            <FormattedMessage
              id="admin.settings.developers.webhookForm.verificationCompute"
              defaultMessage="Compute {formula} and compare with the signature."
              values={{
                formula: (
                  <code className="bg-muted px-1 rounded" dir="ltr">
                    HMAC-SHA256(timestamp.payload, secret)
                  </code>
                ),
              }}
            />
          </p>
        </div>
      </SecretRevealDialog>
    )
  }

  // Create form view
  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <FormattedMessage
              id="admin.settings.developers.webhookForm.createTitle"
              defaultMessage="Create webhook"
            />
          </DialogTitle>
          <DialogDescription>
            <FormattedMessage
              id="admin.settings.developers.webhookForm.createDescription"
              defaultMessage="Configure an endpoint to receive event notifications."
            />
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit}>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="url">
                <FormattedMessage
                  id="admin.settings.developers.webhookForm.endpointUrl"
                  defaultMessage="Endpoint URL"
                />
              </Label>
              <Input
                id="url"
                type="url"
                placeholder="https://example.com/webhook"
                dir="ltr"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                disabled={isPending}
                required
              />
              <p className="text-xs text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.developers.webhookForm.httpsInProduction"
                  defaultMessage="Must be HTTPS in production"
                />
              </p>
            </div>

            <div className="space-y-2">
              <Label>
                <FormattedMessage
                  id="admin.settings.developers.webhookForm.events"
                  defaultMessage="Events"
                />
              </Label>
              <CheckboxGroup
                className="space-y-2"
                items={WEBHOOK_EVENT_CONFIG.map((event) => ({
                  value: event.id,
                  label: webhookEventLabel(intl, event.id),
                  description: webhookEventDescription(intl, event.id),
                  ariaLabel: intl.formatMessage(
                    {
                      id: 'admin.settings.developers.webhookForm.subscribeTo',
                      defaultMessage: 'Subscribe to {event} events',
                    },
                    { event: webhookEventLabel(intl, event.id) }
                  ),
                }))}
                selected={selectedEvents}
                onToggle={toggleEvent}
                disabled={isPending}
              />
            </div>

            {error && <p className="text-sm text-destructive">{error}</p>}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={handleClose} disabled={isPending}>
              <FormattedMessage
                id="admin.settings.developers.webhookForm.cancel"
                defaultMessage="Cancel"
              />
            </Button>
            <Button type="submit" disabled={isPending || !url || selectedEvents.length === 0}>
              {isPending
                ? intl.formatMessage({
                    id: 'admin.settings.developers.webhookForm.creating',
                    defaultMessage: 'Creating…',
                  })
                : intl.formatMessage({
                    id: 'admin.settings.developers.webhookForm.createTitle',
                    defaultMessage: 'Create webhook',
                  })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
