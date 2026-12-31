import { canChangeAiItem } from '@/lib/shared/ai-permissions'
import type { ConnectorAssignments } from '@/lib/shared/assistant/connectors'
import type { PermissionKey } from '@/lib/shared/permissions'
import { ForbiddenError } from '@/lib/shared/errors'

export type ConnectorGuard = (
  current: ConnectorAssignments | null,
  next?: ConnectorAssignments
) => void
export const connectorManagementScopes = [
  'write:feedback',
  'write:settings',
  'write:access',
] as const

export function connectorGuard(held: ReadonlySet<PermissionKey>): ConnectorGuard {
  return (current, next) => {
    if (!canChangeAiItem(held, current, next ?? null))
      throw new ForbiddenError(
        'FORBIDDEN',
        'Manage every assistant currently or newly assigned this connector.'
      )
  }
}
