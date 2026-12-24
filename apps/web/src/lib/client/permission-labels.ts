/**
 * Display labels for the 15 permission-catalogue categories. Pinned complete
 * against PERMISSION_CATEGORIES by permission-labels.test.ts, so a new
 * category can't silently render as its raw snake_case key.
 */
import type { MessageDescriptor } from 'react-intl'
import type { PermissionCategory } from '@/lib/shared/permissions'

export const CATEGORY_LABELS: Record<PermissionCategory, MessageDescriptor> = {
  workspace: {
    id: 'admin.settings.workspace.permissionCategory.workspace',
    defaultMessage: 'Workspace',
  },
  members: {
    id: 'admin.settings.workspace.permissionCategory.members',
    defaultMessage: 'Members',
  },
  people: {
    id: 'admin.settings.workspace.permissionCategory.people',
    defaultMessage: 'Users',
  },
  company: {
    id: 'admin.settings.workspace.permissionCategory.company',
    defaultMessage: 'Companies',
  },
  audience: {
    id: 'admin.settings.workspace.permissionCategory.audience',
    defaultMessage: 'Audience',
  },
  feedback: {
    id: 'admin.settings.workspace.permissionCategory.feedback',
    defaultMessage: 'Feedback',
  },
  changelog: {
    id: 'admin.settings.workspace.permissionCategory.changelog',
    defaultMessage: 'Changelog',
  },
  help_center: {
    id: 'admin.settings.workspace.permissionCategory.helpCenter',
    defaultMessage: 'Help Center',
  },
  survey: {
    id: 'admin.settings.workspace.permissionCategory.survey',
    defaultMessage: 'Surveys',
  },
  conversation: {
    id: 'admin.settings.workspace.permissionCategory.conversation',
    defaultMessage: 'Conversations',
  },
  analytics: {
    id: 'admin.settings.workspace.permissionCategory.analytics',
    defaultMessage: 'Analytics',
  },
  integration: {
    id: 'admin.settings.workspace.permissionCategory.integration',
    defaultMessage: 'Integrations',
  },
  support: {
    id: 'admin.settings.workspace.permissionCategory.support',
    defaultMessage: 'Support',
  },
  ai: {
    id: 'admin.settings.workspace.permissionCategory.ai',
    defaultMessage: 'AI',
  },
  status_page: {
    id: 'admin.settings.workspace.permissionCategory.statusPage',
    defaultMessage: 'Status page',
  },
}
