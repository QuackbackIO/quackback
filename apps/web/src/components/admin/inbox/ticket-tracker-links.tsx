'use client'

import { lazy, Suspense } from 'react'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowPathIcon } from '@heroicons/react/24/outline'
import { toast } from 'sonner'
import type { TicketId, TicketExternalLinkId } from '@quackback/ids'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { toastError } from '@/lib/client/error-notice'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ticketQueries, ticketKeys } from '@/lib/client/queries/inbox'
import {
  createTicketIssueFn,
  linkTicketIssueFn,
  searchTicketIssuesFn,
  syncTicketIntegrationsFn,
  unlinkTicketIssueFn,
} from '@/lib/server/functions/tickets'

const LinkedItems = lazy(() =>
  import('@/components/admin/linked-items/linked-items').then(({ LinkedItems }) => ({
    default: LinkedItems,
  }))
)

export function TicketTrackerLinks({
  ticketId,
  title,
  onChanged,
}: {
  ticketId: TicketId
  title: string
  onChanged: () => void
}) {
  const qc = useQueryClient()
  const canEdit = usePermission(PERMISSIONS.TICKET_ASSIGN)
  const { data: context } = useQuery(ticketQueries.links(ticketId))
  const enabled = context?.hasExternalTrackers === true
  const { data } = useQuery({
    ...ticketQueries.externalLinks(ticketId),
    enabled,
    refetchInterval: enabled ? 10000 : false,
  })
  if (!enabled || !data || (!data.links.length && (!canEdit || !data.trackers.length))) return null
  const refresh = () => void qc.invalidateQueries({ queryKey: ticketKeys.externalLinks(ticketId) })
  // A tracker that mirrors replies and comments offers a resync while one of its issues is linked.
  const syncable = [
    ...new Map(
      data.trackers
        .filter((t) => t.canSync && data.links.some((l) => l.integrationType === t.integrationType))
        .map((t) => [t.integrationType, t.name])
    ),
  ]
  return (
    <Suspense fallback={null}>
      <LinkedItems
        key={ticketId}
        sourceId={ticketId}
        title={title}
        links={data.links}
        trackers={data.trackers}
        canEdit={canEdit}
        onRefresh={refresh}
        onChanged={onChanged}
        onSearch={(input) => searchTicketIssuesFn({ data: { ticketId, ...input } })}
        onLink={(input) => linkTicketIssueFn({ data: { ticketId, ...input } })}
        onCreate={(input) => createTicketIssueFn({ data: { ticketId, ...input } })}
        onUnlink={(id) =>
          unlinkTicketIssueFn({ data: { ticketId, linkId: id as TicketExternalLinkId } })
        }
      />
      {canEdit &&
        syncable.map(([type, name]) => (
          <TrackerSync
            key={type}
            ticketId={ticketId}
            name={name}
            onSynced={() => {
              refresh()
              onChanged()
            }}
          />
        ))}
    </Suspense>
  )
}

/** Catch up on what live sync missed: replies with no comment yet go out, comments not on the ticket yet come in. */
function TrackerSync({
  ticketId,
  name,
  onSynced,
}: {
  ticketId: TicketId
  name: string
  onSynced: () => void
}) {
  const intl = useOptionalIntl()
  const sync = useMutation({
    mutationFn: () => syncTicketIntegrationsFn({ data: { ticketId } }),
    onSuccess: (result) => {
      onSynced()
      toast.message(
        intl.formatMessage(
          { id: 'admin.ticketTracker.synced', defaultMessage: 'Sync with {tracker} queued' },
          { tracker: name }
        ),
        {
          description: intl.formatMessage(
            {
              id: 'admin.ticketTracker.syncCounts',
              defaultMessage: 'Comments to bring in: {inbound}. Replies to post: {outbound}.',
            },
            { inbound: result.inbound, outbound: result.outbound }
          ),
        }
      )
    },
    onError: (e: unknown) =>
      toastError(
        e,
        intl.formatMessage(
          { id: 'admin.ticketTracker.syncFailed', defaultMessage: 'Could not sync with {tracker}' },
          { tracker: name }
        )
      ),
  })
  return (
    <button
      type="button"
      onClick={() => sync.mutate()}
      disabled={sync.isPending}
      className="mt-2 inline-flex items-center gap-1 text-[13px] font-medium text-muted-foreground hover:text-foreground"
    >
      <ArrowPathIcon className={`size-4 ${sync.isPending ? 'animate-spin' : ''}`} />
      {sync.isPending
        ? intl.formatMessage({ id: 'admin.ticketTracker.syncing', defaultMessage: 'Syncing…' })
        : intl.formatMessage(
            { id: 'admin.ticketTracker.sync', defaultMessage: 'Sync with {tracker}' },
            { tracker: name }
          )}
    </button>
  )
}
