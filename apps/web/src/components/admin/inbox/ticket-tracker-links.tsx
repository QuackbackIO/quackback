'use client'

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
import { LinkedItems } from '@/components/admin/linked-items/linked-items'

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
  const { data } = useQuery({ ...ticketQueries.externalLinks(ticketId), refetchInterval: 10000 })
  if (!data) return null
  return (
    <LinkedItems
      key={ticketId}
      sourceId={ticketId}
      title={title}
      links={data.links}
      trackers={data.trackers}
      canEdit={canEdit}
      onRefresh={() => void qc.invalidateQueries({ queryKey: ticketKeys.externalLinks(ticketId) })}
      onChanged={onChanged}
      onSearch={(input) => searchTicketIssuesFn({ data: { ticketId, ...input } })}
      onLink={(input) => linkTicketIssueFn({ data: { ticketId, ...input } })}
      onCreate={(input) => createTicketIssueFn({ data: { ticketId, ...input } })}
      onUnlink={(id) =>
        unlinkTicketIssueFn({ data: { ticketId, linkId: id as TicketExternalLinkId } })
      }
    />
  )
}
