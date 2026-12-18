import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { useQuery } from '@tanstack/react-query'
import { BookmarkIcon } from '@heroicons/react/24/solid'
import type { ConversationId, ConversationMessageId, TicketId } from '@quackback/ids'
import { listFlaggedMessagesFn } from '@/lib/server/functions/conversation'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Spinner } from '@/components/shared/spinner'
import { TimeAgo } from '@/components/ui/time-ago'
import { cn } from '@/lib/shared/utils'
import { ViaApiBadge } from './via-api-badge'

/** A flagged-message row's navigation target, discriminated by which parent it
 *  belongs to (exactly one of `conversationId`/`ticketId` is ever set on the
 *  DTO — see `FlaggedMessageDTO`). A conversation flag deep-links the specific
 *  message (`?i=&m=`, the thread scrolls to + flashes it); a ticket flag just
 *  opens the ticket (`?i=` only) — the unified thread's ticket adapter has no
 *  deep-link-jump capability yet (§2.5). */
export type SavedMessageTarget =
  { conversationId: ConversationId; messageId: ConversationMessageId } | { ticketId: TicketId }

/**
 * The middle column for the "Saved messages" view: the agent's own flagged
 * messages (newest flag first), each previewing the message and the conversation
 * it lives in. Clicking opens that conversation in the thread pane.
 */
export function SavedMessagesColumn({
  selectedId,
  onSelect,
}: {
  /** The currently-open item's id (either kind), for row highlighting. */
  selectedId: string | null
  /** Open the flagged message's parent — a conversation (deep-linking the
   *  message) or a ticket (just the ticket itself, see `SavedMessageTarget`). */
  onSelect: (target: SavedMessageTarget) => void
}) {
  const intl = useOptionalIntl()
  const { data, isLoading } = useQuery({
    queryKey: ['admin', 'inbox', 'flagged'],
    queryFn: () => listFlaggedMessagesFn(),
    staleTime: 30_000,
  })
  const messages = data ?? []

  return (
    <div
      className={cn(
        'flex min-h-0 w-full shrink-0 flex-col border-e border-border/50 md:w-80 md:max-xl:short:flex-1 md:max-xl:short:min-w-0',
        selectedId && 'hidden md:flex md:max-xl:short:hidden'
      )}
    >
      <div className="border-b border-border/50 px-4 py-[1.1rem]">
        <h2 className="flex items-center gap-1.5 truncate text-sm font-semibold leading-tight">
          <BookmarkIcon className="h-3.5 w-3.5 shrink-0 text-warning" />
          {intl.formatMessage({
            id: 'admin.inbox.savedMessagesColumn.savedMessages',
            defaultMessage: 'Saved messages',
          })}
        </h2>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        {isLoading ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : messages.length === 0 ? (
          <div className="px-4 py-10 text-center text-sm text-muted-foreground">
            {intl.formatMessage({
              id: 'admin.inbox.savedMessagesColumn.nothingSavedYetFlag',
              defaultMessage: 'Nothing saved yet. Flag a message to find it here.',
            })}
          </div>
        ) : (
          messages.map((m) => (
            <button
              key={m.messageId}
              type="button"
              onClick={() => {
                if (m.conversationId)
                  onSelect({ conversationId: m.conversationId, messageId: m.messageId })
                else if (m.ticketId) onSelect({ ticketId: m.ticketId })
              }}
              className={cn(
                'flex w-full flex-col gap-0.5 border-b border-border/30 px-3 py-3 text-start transition-colors',
                selectedId === (m.conversationId ?? m.ticketId)
                  ? 'bg-muted/60'
                  : 'hover:bg-muted/30'
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-sm font-medium">
                    {m.authorName ??
                      intl.formatMessage({
                        id: 'admin.inbox.savedMessagesColumn.unknown',
                        defaultMessage: 'Unknown',
                      })}
                  </span>
                  <ViaApiBadge author={{ viaApi: m.authorViaApi }} />
                </span>
                <TimeAgo
                  date={m.flaggedAt}
                  short
                  className="shrink-0 text-xs text-muted-foreground"
                />
              </div>
              <p className="truncate text-xs text-muted-foreground">{m.preview}</p>
              <p className="truncate text-xs text-muted-foreground/60">
                {intl.formatMessage(
                  { id: 'admin.inbox.savedMessagesColumn.inPlace', defaultMessage: 'in {place}' },
                  {
                    place:
                      m.conversationLabel ??
                      (m.ticketId
                        ? intl.formatMessage({
                            id: 'admin.inbox.savedMessagesColumn.ticket',
                            defaultMessage: 'ticket',
                          })
                        : intl.formatMessage({
                            id: 'admin.inbox.savedMessagesColumn.conversation',
                            defaultMessage: 'conversation',
                          })),
                  }
                )}
              </p>
            </button>
          ))
        )}
      </ScrollArea>
    </div>
  )
}
