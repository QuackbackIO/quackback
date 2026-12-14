/**
 * The incident page's linked support conversations: how many, the reply
 * planned for all of them when it resolves, and, once it has, where each
 * reply stands (sent, skipped, failed) with Send again for the failures.
 * Conversations the viewer cannot open are counted, not listed. A
 * conversation can be linked from here by searching the inbox.
 */
import { useState } from 'react'
import { useIntl } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { XMarkIcon } from '@heroicons/react/24/outline'
import type { ConversationId } from '@quackback/ids'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { toastError, toastErrorLine } from '@/lib/client/error-notice'
import { listConversationsFn } from '@/lib/server/functions/conversation'
import {
  statusLinkQueries,
  useLinkConversationToIncident,
  useRetryLinkedReplies,
  useUnlinkConversationFromIncident,
  type IncidentLinkedConversation,
  type IncidentLinks,
} from '@/lib/client/queries/status-links'
import { StatusCard } from '../status-cards'
import { linkRefusalLabel, replyStateLabel, waitingLabel } from './linked-labels'
import { PlannedReply } from './planned-reply'

export function LinkedConversations({
  targetId,
  compact = false,
}: {
  targetId: string
  /** A section of the incident page's details column, not a card; one line
   *  when nothing is linked. */
  compact?: boolean
}) {
  const intl = useIntl()
  const canReply = usePermission(PERMISSIONS.CONVERSATION_REPLY)
  const canView = usePermission(PERMISSIONS.CONVERSATION_VIEW)
  const { data } = useQuery(statusLinkQueries.incident(targetId))
  if (!data) return null
  const total = data.conversations.length + data.hiddenCount
  const open = data.target.end === null
  const title = intl.formatMessage(
    {
      id: 'admin.status.links.cardTitle',
      defaultMessage: 'Linked conversations ({count})',
    },
    { count: total }
  )
  const picker =
    canReply && canView && open ? <ConversationPicker targetId={data.target.id} /> : undefined
  const content = (
    <>
      {total > 0 && <ConversationList data={data} canEdit={canReply && open} />}
      {open && total > 0 && (
        <PlannedReply key={data.target.reply.body} target={data.target} canEdit={canReply} />
      )}
      {!open && <ReplyResults data={data} canRetry={canReply} />}
    </>
  )

  if (compact) {
    return (
      <section className="space-y-2" data-testid="linked-conversations">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold text-muted-foreground">{title}</h2>
          {picker}
        </div>
        {content}
      </section>
    )
  }

  return (
    <StatusCard title={title} action={picker}>
      <div className="space-y-4" data-testid="linked-conversations">
        {total === 0 && (
          <p className="text-sm text-muted-foreground">
            {intl.formatMessage({
              id: 'admin.status.links.none',
              defaultMessage:
                'No conversations linked. Link them from the inbox to reply to all of them when this resolves.',
            })}
          </p>
        )}
        {content}
      </div>
    </StatusCard>
  )
}

function ConversationList({ data, canEdit }: { data: IncidentLinks; canEdit: boolean }) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const unlink = useUnlinkConversationFromIncident()
  const onUnlink = async (c: IncidentLinkedConversation) => {
    try {
      const result = await unlink.mutateAsync(c.linkId)
      if (!result.ok) toastErrorLine(linkRefusalLabel(intl, result))
    } catch (error) {
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.status.links.unlinkFailed',
          defaultMessage: 'The conversation could not be unlinked',
        })
      )
    }
  }
  return (
    <ul className="divide-y divide-border/50 text-sm">
      {data.conversations.map((c) => (
        <li key={c.linkId} className="flex items-start justify-between gap-3 py-2">
          <div className="min-w-0">
            <Link
              to="/admin/inbox"
              search={{ i: c.conversationId }}
              className="line-clamp-1 font-medium underline-offset-2 hover:underline"
            >
              {c.contactName ??
                intl.formatMessage({ id: 'admin.status.links.visitor', defaultMessage: 'Visitor' })}
              {c.subject ? ` · ${c.subject}` : ''}
            </Link>
            {c.preview && <p className="line-clamp-1 text-xs text-muted-foreground">{c.preview}</p>}
            <p
              className={
                c.replyState === 'failed'
                  ? 'text-xs text-destructive'
                  : 'text-xs text-muted-foreground'
              }
            >
              {replyStateLabel(intl, formatDate, c, data.target.end)}
            </p>
          </div>
          {canEdit && c.replyState === 'pending' && (
            <button
              type="button"
              onClick={() => void onUnlink(c)}
              className="shrink-0 text-muted-foreground hover:text-foreground"
              aria-label={intl.formatMessage({
                id: 'admin.status.links.unlink',
                defaultMessage: 'Unlink from incident',
              })}
            >
              <XMarkIcon className="size-4" />
            </button>
          )}
        </li>
      ))}
      {data.hiddenCount > 0 && (
        <li className="py-2 text-xs text-muted-foreground">
          {intl.formatMessage(
            {
              id: 'admin.status.links.hidden',
              defaultMessage: '{count} more you cannot open',
            },
            { count: data.hiddenCount }
          )}
        </li>
      )}
    </ul>
  )
}

/** After it ended: how many replies went out, and Send again for the failures. */
function ReplyResults({ data, canRetry }: { data: IncidentLinks; canRetry: boolean }) {
  const intl = useIntl()
  const retry = useRetryLinkedReplies()
  const failed = data.conversations.filter((c) => c.replyState === 'failed').length
  const waiting = data.conversations.filter(
    (c) => c.replyState === 'pending' || c.replyState === 'sending'
  ).length
  const total = data.conversations.length + data.hiddenCount
  if (total === 0) return null
  const summary =
    waiting === 0
      ? intl.formatMessage(
          {
            id: 'admin.status.links.repliedCount',
            defaultMessage:
              '{count, plural, one {Replied to # conversation} other {Replied to # conversations}}',
          },
          { count: data.repliedCount }
        )
      : data.target.end === 'resolved'
        ? intl.formatMessage(
            {
              id: 'admin.status.links.sendingCount',
              defaultMessage: 'Sending the reply: {sent} of {total} done',
            },
            { sent: data.repliedCount, total }
          )
        : waitingLabel(intl, data.target.end)
  return (
    <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
      <div role="status">
        <span data-testid="linked-reply-summary">{summary}</span>
        {failed > 0 && (
          <span>
            {' '}
            ·{' '}
            {intl.formatMessage(
              { id: 'admin.status.links.replyResults.failed', defaultMessage: '{count} failed' },
              { count: failed }
            )}
          </span>
        )}
        {!data.hiddenCount &&
          total > 1 &&
          (waiting > 0 || failed > 0 || data.repliedCount === total) && (
            <div
              aria-hidden="true"
              className="mt-1.5 flex h-1.5 w-full rounded overflow-hidden bg-muted"
            >
              <span
                className="bg-success"
                style={{ width: `${(data.repliedCount * 100) / total}%` }}
              />
              <span className="bg-warning" style={{ width: `${(failed * 100) / total}%` }} />
            </div>
          )}
      </div>
      {canRetry && failed > 0 && waiting === 0 && (
        <Button
          size="sm"
          variant="outline"
          disabled={retry.isPending}
          onClick={() =>
            retry.mutate(data.target.id, {
              onError: (error) =>
                toastError(
                  error,
                  intl.formatMessage({
                    id: 'admin.status.links.retryFailed',
                    defaultMessage: 'The replies could not be sent again',
                  })
                ),
            })
          }
        >
          {intl.formatMessage(
            {
              id: 'admin.status.links.replyResults.retry',
              defaultMessage:
                'Retry {count, plural, one {# failed reply} other {# failed replies}}',
            },
            { count: failed }
          )}
        </Button>
      )}
    </div>
  )
}

/** Link a conversation from here: search the inbox and pick one. */
function ConversationPicker({ targetId }: { targetId: string }) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const term = query.trim()
  const { data } = useQuery({
    queryKey: ['status', 'incidents', 'conversation-links', 'pick', term],
    queryFn: () => listConversationsFn({ data: { search: term || undefined, status: 'open' } }),
    enabled: open,
    staleTime: 15_000,
  })
  const link = useLinkConversationToIncident()
  const onPick = async (conversationId: ConversationId) => {
    try {
      const result = await link.mutateAsync({ conversationId, targetId })
      if (!result.ok) {
        toastErrorLine(linkRefusalLabel(intl, result))
        return
      }
      setOpen(false)
      setQuery('')
    } catch (error) {
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.status.links.linkFailed',
          defaultMessage: 'The conversation could not be linked',
        })
      )
    }
  }
  const label = intl.formatMessage({
    id: 'admin.status.links.linkConversation',
    defaultMessage: 'Link conversation',
  })
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="text-xs font-medium text-primary hover:underline">
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-2">
        <Input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={intl.formatMessage({
            id: 'admin.status.links.searchConversations',
            defaultMessage: 'Search open conversations',
          })}
          aria-label={label}
          className="h-8 text-sm"
        />
        <ul className="mt-2 max-h-64 space-y-0.5 overflow-y-auto">
          {(data?.conversations ?? []).map((c) => (
            <li key={c.id}>
              <button
                type="button"
                disabled={link.isPending}
                onClick={() => void onPick(c.id as ConversationId)}
                className="w-full rounded-md px-2 py-1.5 text-start hover:bg-muted/60"
              >
                <span className="line-clamp-1 text-sm">
                  {c.visitor.displayName ??
                    intl.formatMessage({
                      id: 'admin.status.links.visitor',
                      defaultMessage: 'Visitor',
                    })}
                </span>
                <span className="block line-clamp-1 text-xs text-muted-foreground">
                  {c.subject ?? c.lastMessagePreview ?? ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
