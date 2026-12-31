import { useMutation } from '@tanstack/react-query'
import { CheckIcon, ChevronDownIcon } from '@heroicons/react/24/solid'
import { UserGroupIcon } from '@heroicons/react/24/outline'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { toast } from 'sonner'
import type { ConversationId } from '@quackback/ids'
import { DetailRow } from '@/components/shared/detail-row'
import { SCOPE_LABELS } from '@/components/admin/conversation/inbox-labels'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useInboxTeams } from '@/lib/client/queries/inbox-teams'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { assignConversationTeamFn } from '@/lib/server/functions/teams'
import { routingMessages as R } from './routing-messages'

/** Same roster and single-conversation action as the inbox sidebar. A team
 * can own the queue even when nobody has picked up the conversation yet. */
export function ConversationTeamRow({
  conversationId,
  assignedTeamId,
  onChanged,
}: {
  conversationId: ConversationId
  assignedTeamId: string | null
  onChanged?: () => void
}) {
  const { data: teams } = useInboxTeams()
  const canAssign = usePermission(PERMISSIONS.CONVERSATION_ASSIGN)
  const canView = usePermission(PERMISSIONS.MEMBER_VIEW)
  const intl = useOptionalIntl()
  const assign = useMutation({
    mutationFn: (teamId: string | null) =>
      assignConversationTeamFn({ data: { conversationId, teamId } }),
    onSuccess: () => onChanged?.(),
    onError: () => toast.error(intl.formatMessage(R.iFailedTeam)),
  })
  const team = teams?.find((item) => item.id === assignedTeamId)
  if (!canView || !teams?.length || (!team && (assignedTeamId || teams.length === 1 || !canAssign)))
    return null
  const label = intl.formatMessage(SCOPE_LABELS.team)
  const name =
    team?.name ??
    intl.formatMessage({
      id: 'admin.inbox.inboxDetailPanel.none',
      defaultMessage: 'None',
    })
  const value = (
    <>
      {team && (
        <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: team.color }} />
      )}
      <bdi dir="auto" className="truncate">
        {name}
      </bdi>
    </>
  )
  return (
    <DetailRow icon={UserGroupIcon} label={label}>
      {canAssign ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              disabled={assign.isPending}
              aria-label={`${label} · ${name}`}
              className="inline-flex min-w-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-muted"
            >
              {value}
              <ChevronDownIcon className="size-3.5 shrink-0" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-72 max-w-64 overflow-y-auto">
            {team && (
              <DropdownMenuItem onClick={() => assign.mutate(null)}>
                {intl.formatMessage(R.iClearTeam)}
              </DropdownMenuItem>
            )}
            {teams.map((item) => (
              <DropdownMenuItem
                key={item.id}
                onClick={() => {
                  if (item.id !== assignedTeamId) assign.mutate(item.id)
                }}
              >
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: item.color }}
                />
                <bdi dir="auto" className="truncate">
                  {item.name}
                </bdi>
                {item.id === assignedTeamId && <CheckIcon className="ms-auto size-3.5 shrink-0" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <span className="inline-flex min-w-0 items-center gap-1.5 text-[13px] font-medium">
          {value}
        </span>
      )}
    </DetailRow>
  )
}
