/**
 * The reply planned for every conversation linked to an open incident, sent
 * once when it resolves. Shared by the inbox sidebar and the incident page.
 * Saving makes the person who saves it the teammate it is sent as.
 */
import { useState } from 'react'
import { useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { toastError, toastErrorLine } from '@/lib/client/error-notice'
import { useSetLinkedReply, type LinkTargetSummary } from '@/lib/client/queries/status-links'
import { linkRefusalLabel } from './linked-labels'

export function PlannedReply({
  target,
  canEdit,
  compact = false,
}: {
  target: LinkTargetSummary
  canEdit: boolean
  compact?: boolean
}) {
  const intl = useIntl()
  const save = useSetLinkedReply()
  const [body, setBody] = useState(target.reply.body)
  const dirty = body.trim() !== target.reply.body.trim()
  const label = intl.formatMessage(
    {
      id: 'admin.status.links.replyToAll',
      defaultMessage:
        '{count, plural, one {Reply to # conversation when resolved} other {Reply to all # when resolved}}',
    },
    { count: target.linkedCount }
  )

  const onSave = async () => {
    try {
      const result = await save.mutateAsync({ targetId: target.id, body })
      if (!result.ok) toastErrorLine(linkRefusalLabel(intl, result))
    } catch (error) {
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.status.links.saveFailed',
          defaultMessage: 'The reply could not be saved',
        })
      )
    }
  }

  return (
    <div className="space-y-1.5" data-testid="planned-reply">
      <label
        className="block text-xs font-medium text-muted-foreground"
        htmlFor={`reply-${target.id}`}
      >
        {label}
      </label>
      <Textarea
        id={`reply-${target.id}`}
        dir="auto"
        value={body}
        onChange={(e) => setBody(e.target.value)}
        readOnly={!canEdit}
        rows={compact ? 4 : 5}
        className="text-sm"
      />
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {target.reply.authorName
            ? intl.formatMessage(
                { id: 'admin.status.links.sentAs', defaultMessage: 'Sent as {name}' },
                { name: target.reply.authorName }
              )
            : null}
        </span>
        {canEdit && dirty && (
          <Button
            size="sm"
            variant="outline"
            disabled={save.isPending || !body.trim()}
            onClick={() => void onSave()}
          >
            {intl.formatMessage({
              id: 'admin.status.links.saveReply',
              defaultMessage: 'Save reply',
            })}
          </Button>
        )}
      </div>
    </div>
  )
}
