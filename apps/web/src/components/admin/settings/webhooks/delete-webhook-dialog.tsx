'use client'

import { useState, useTransition } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { deleteWebhookFn } from '@/lib/server/functions/webhooks'
import type { Webhook } from '@/lib/shared/types'
import { errorText } from '@/lib/client/error-text'

interface DeleteWebhookDialogProps {
  webhook: Webhook
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function DeleteWebhookDialog({ webhook, open, onOpenChange }: DeleteWebhookDialogProps) {
  const intl = useIntl()
  const router = useRouter()
  const queryClient = useQueryClient()
  const [isPending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  const handleDelete = async () => {
    setError(null)

    try {
      await deleteWebhookFn({ data: { webhookId: webhook.id } })

      startTransition(() => {
        queryClient.invalidateQueries({ queryKey: ['admin', 'webhooks'] })
        router.invalidate()
      })

      onOpenChange(false)
    } catch (err) {
      setError(
        errorText(
          err,
          intl.formatMessage({
            id: 'admin.settings.developers.deleteWebhook.failed',
            defaultMessage: 'Failed to delete webhook',
          })
        )
      )
    }
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={intl.formatMessage({
        id: 'admin.settings.developers.deleteWebhook.title',
        defaultMessage: 'Delete webhook?',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.developers.deleteWebhook.description',
        defaultMessage: 'Are you sure you want to delete this webhook?',
      })}
      warning={{
        title: intl.formatMessage({
          id: 'admin.settings.developers.deleteWebhook.cannotBeUndone',
          defaultMessage: 'This action cannot be undone',
        }),
        description: (
          <FormattedMessage
            id="admin.settings.developers.deleteWebhook.warning"
            defaultMessage="The webhook to <code>{url}</code> will be permanently deleted and will no longer receive events."
            values={{
              url: webhook.url,
              code: (chunks) => (
                <code className="bg-muted px-1 rounded text-xs" dir="ltr">
                  {chunks}
                </code>
              ),
            }}
          />
        ),
      }}
      variant="destructive"
      confirmLabel={
        isPending
          ? intl.formatMessage({
              id: 'admin.settings.developers.deleteWebhook.deleting',
              defaultMessage: 'Deleting…',
            })
          : intl.formatMessage({
              id: 'admin.settings.developers.deleteWebhook.confirm',
              defaultMessage: 'Delete webhook',
            })
      }
      isPending={isPending}
      onConfirm={handleDelete}
    >
      {error && <p className="text-sm text-destructive">{error}</p>}
    </ConfirmDialog>
  )
}
