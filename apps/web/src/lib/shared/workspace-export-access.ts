import { PERMISSIONS, type PermissionKey } from './permissions'

// A workspace ZIP is unfiltered. It includes email addresses, pending and
// private feedback, segment names, notes, conversation messages, linked tickets,
// drafts and restricted articles. Check the entire bundle for each request.
export const WORKSPACE_EXPORT_PERMISSIONS = [
  PERMISSIONS.SETTINGS_MANAGE,
  PERMISSIONS.POST_EXPORT,
  PERMISSIONS.POST_VIEW_PRIVATE,
  PERMISSIONS.POST_APPROVE,
  PERMISSIONS.COMMENT_VIEW_PRIVATE,
  PERMISSIONS.COMMENT_MODERATE,
  PERMISSIONS.STATUS_VIEW,
  PERMISSIONS.TAG_VIEW,
  PERMISSIONS.MEMBER_VIEW,
  PERMISSIONS.PEOPLE_VIEW,
  PERMISSIONS.SEGMENT_VIEW,
  PERMISSIONS.COMPANY_VIEW,
  PERMISSIONS.USER_ATTRIBUTE_VIEW,
  PERMISSIONS.CONVERSATION_VIEW,
  PERMISSIONS.CONVERSATION_VIEW_ALL,
  PERMISSIONS.TICKET_VIEW,
  PERMISSIONS.TICKET_VIEW_ALL,
  PERMISSIONS.CHANGELOG_VIEW_DRAFT,
  PERMISSIONS.HELP_CENTER_MANAGE,
] as const satisfies readonly PermissionKey[]

export function canExportWorkspace(permissions: Iterable<string>) {
  const held = new Set(permissions)
  return WORKSPACE_EXPORT_PERMISSIONS.every((permission) => held.has(permission))
}
