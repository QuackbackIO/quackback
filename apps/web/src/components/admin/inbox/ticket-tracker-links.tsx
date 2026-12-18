'use client'

import { lazy, Suspense } from 'react'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { TicketId, TicketExternalLinkId } from '@quackback/ids'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ticketQueries, ticketKeys } from '@/lib/client/queries/inbox'
import {
  createTicketIssueFn,
  linkTicketIssueFn,
  searchTicketIssuesFn,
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
  return (
    <Suspense fallback={null}>
      <LinkedItems
        key={ticketId}
        sourceId={ticketId}
        title={title}
        links={data.links}
        trackers={data.trackers}
        canEdit={canEdit}
        onRefresh={() =>
          void qc.invalidateQueries({ queryKey: ticketKeys.externalLinks(ticketId) })
        }
        onChanged={onChanged}
        onSearch={(input) => searchTicketIssuesFn({ data: { ticketId, ...input } })}
        onLink={(input) => linkTicketIssueFn({ data: { ticketId, ...input } })}
        onCreate={(input) => createTicketIssueFn({ data: { ticketId, ...input } })}
        onUnlink={(id) =>
          unlinkTicketIssueFn({ data: { ticketId, linkId: id as TicketExternalLinkId } })
        }
      />
    </Suspense>
  )
}
