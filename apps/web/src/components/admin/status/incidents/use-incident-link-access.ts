import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS } from '@/lib/shared/permissions'

/** Linking acts on one visible thread. The planned reply and retries apply to
 * every linked thread, including ones linked after the reply was written. */
export function useIncidentLinkAccess() {
  const canPublish = usePermission(PERMISSIONS.STATUS_PAGE_PUBLISH)
  const canView = usePermission(PERMISSIONS.CONVERSATION_VIEW)
  const canReply = usePermission(PERMISSIONS.CONVERSATION_REPLY)
  const canViewAll = usePermission(PERMISSIONS.CONVERSATION_VIEW_ALL)
  const canRead = canPublish && canView
  const canLink = canRead && canReply
  return { canPublish, canRead, canLink, canReplyToAll: canLink && canViewAll }
}
