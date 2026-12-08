import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'

/**
 * Everything an uploaded file can be attached to has its own permission, and
 * uploading is only ever a step toward attaching: any one of them is enough,
 * together with the scope that carries it.
 */
export const FILE_UPLOAD_PERMISSIONS: readonly PermissionKey[] = [
  PERMISSIONS.CONVERSATION_REPLY,
  PERMISSIONS.TICKET_CREATE,
  PERMISSIONS.POST_CREATE,
  PERMISSIONS.POST_EDIT,
  PERMISSIONS.COMMENT_MODERATE,
  PERMISSIONS.COMMENT_EDIT,
]
