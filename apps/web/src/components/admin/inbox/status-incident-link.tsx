/**
 * The conversation sidebar's status incident: link the conversation to an
 * open incident (posted or Not posted), see it (name by stage, impact,
 * lifecycle, posted time, how many conversations are linked) and the reply
 * planned for all of them when it resolves. Once it has resolved, this
 * conversation's reply shows how it went, and a new incident can be linked.
 *
 * Shown to people who can read status incidents; linking and the planned
 * reply also need conversation.reply.
 */
import { useState } from 'react'
import { useIntl } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { SignalIcon, XMarkIcon } from '@heroicons/react/24/outline'
import type { ConversationId } from '@quackback/ids'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import { MENU_LABEL } from '@/components/ui/menu'
import { cn } from '@/lib/shared/utils'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { toastError, toastErrorLine } from '@/lib/client/error-notice'
import {
  statusLinkQueries,
  type ConversationIncidentLink,
  useLinkConversationToIncident,
  useUnlinkConversationFromIncident,
} from '@/lib/client/queries/status-links'
import {
  linkRefusalLabel,
  linkedCountLabel,
  linkedTargetName,
  linkedTargetStatus,
  linkedTargetWhen,
  replyStateLabel,
} from '@/components/admin/status/incidents/linked-labels'
import { PlannedReply } from '@/components/admin/status/incidents/planned-reply'

export function StatusIncidentLinkSection({
  conversationId,
  visible,
}: {
  conversationId: ConversationId
  visible: boolean
}) {
  const canRead = usePermission(PERMISSIONS.STATUS_PAGE_PUBLISH)
  const canLink = usePermission(PERMISSIONS.CONVERSATION_REPLY)
  const { data: link, isLoading } = useQuery({
    ...statusLinkQueries.conversation(conversationId),
    enabled: canRead && visible,
  })
  if (!canRead || isLoading || link === undefined) return null
  if (!link && !canLink) return null
  return <LinkSection conversationId={conversationId} link={link} canLink={canLink} />
}

function LinkSection({
  conversationId,
  link,
  canLink,
}: {
  conversationId: ConversationId
  link: ConversationIncidentLink | null
  canLink: boolean
}) {
  const intl = useIntl()
  // A link waiting on an open incident shows its planned reply; one that is
  // done (the reply went out, or the incident ended) leaves room for another.
  const active = !!link && link.target.end === null && isWaiting(link.replyState)
  return (
    <div className="space-y-2.5 border-t border-border/30 pt-4" data-testid="status-incident-link">
      <div className="flex items-center justify-between gap-2">
        <span className={cn(MENU_LABEL, 'flex items-center gap-1.5')}>
          <SignalIcon className="size-4" aria-hidden="true" />
          {intl.formatMessage({
            id: 'admin.status.links.sectionTitle',
            defaultMessage: 'Status incident',
          })}
        </span>
        {canLink && !active && <IncidentPicker conversationId={conversationId} />}
      </div>
      {link && <LinkedIncident link={link} canEdit={canLink} />}
    </div>
  )
}

function LinkedIncident({ link, canEdit }: { link: ConversationIncidentLink; canEdit: boolean }) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const unlink = useUnlinkConversationFromIncident()
  const t = link.target
  const active = t.end === null && isWaiting(link.replyState)
  const removable = canEdit && active && link.replyState === 'pending'

  const onUnlink = async () => {
    try {
      const result = await unlink.mutateAsync(link.linkId)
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
    <div className="space-y-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Link
            to="/admin/status/incidents/$incidentId"
            params={{ incidentId: t.id }}
            className="line-clamp-2 text-sm font-medium text-foreground underline-offset-2 hover:underline"
          >
            {linkedTargetName(intl, t)}
          </Link>
          <p className="text-xs text-muted-foreground">{linkedTargetStatus(intl, t)}</p>
          <p className="text-xs text-muted-foreground">
            {[linkedTargetWhen(intl, formatDate, t), linkedCountLabel(intl, t.linkedCount)]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        {removable && (
          <button
            type="button"
            onClick={() => void onUnlink()}
            disabled={unlink.isPending}
            className="shrink-0 text-muted-foreground hover:text-foreground"
            aria-label={intl.formatMessage({
              id: 'admin.status.links.unlink',
              defaultMessage: 'Unlink from incident',
            })}
          >
            <XMarkIcon className="size-4" />
          </button>
        )}
      </div>
      {active ? (
        <PlannedReply key={t.reply.body} target={t} canEdit={canEdit} compact />
      ) : (
        <p className="text-xs text-muted-foreground" data-testid="linked-reply-state">
          {replyStateLabel(intl, formatDate, link, t.end)}
        </p>
      )}
    </div>
  )
}

function isWaiting(state: ConversationIncidentLink['replyState']): boolean {
  return state === 'pending' || state === 'sending'
}

function IncidentPicker({ conversationId }: { conversationId: ConversationId }) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const { data: incidents, isLoading } = useQuery({
    ...statusLinkQueries.search(query.trim()),
    enabled: open,
  })
  const link = useLinkConversationToIncident()

  const onPick = async (targetId: string) => {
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

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="text-[13px] font-medium text-primary hover:underline"
          data-testid="link-incident"
        >
          {intl.formatMessage({
            id: 'admin.status.links.linkToIncident',
            defaultMessage: 'Link to incident',
          })}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-2">
        <Input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={intl.formatMessage({
            id: 'admin.status.links.searchIncidents',
            defaultMessage: 'Search open incidents',
          })}
          aria-label={intl.formatMessage({
            id: 'admin.status.links.searchIncidents',
            defaultMessage: 'Search open incidents',
          })}
          className="h-8 text-sm"
        />
        <ul className="mt-2 max-h-64 space-y-0.5 overflow-y-auto">
          {!isLoading && (incidents ?? []).length === 0 && (
            <li className="px-2 py-1.5 text-[13px] text-muted-foreground">
              {intl.formatMessage({
                id: 'admin.status.links.noOpenIncidents',
                defaultMessage: 'No open incidents',
              })}
            </li>
          )}
          {(incidents ?? []).map((incident) => (
            <li key={incident.id}>
              <button
                type="button"
                disabled={link.isPending}
                onClick={() => void onPick(incident.id)}
                className="w-full rounded-md px-2 py-1.5 text-start hover:bg-muted/60"
              >
                <span className="line-clamp-1 text-sm">{linkedTargetName(intl, incident)}</span>
                <span className="block text-xs text-muted-foreground">
                  {linkedTargetStatus(intl, incident)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
