import { expect, it } from 'vitest'
import { WORKSPACE_EXPORT_PERMISSIONS, canExportWorkspace } from '../workspace-export-access'

// Keep this list independent of the implementation. Adding fields to any part
// of the archive should prompt a review of the permissions for the bundle.
const archiveGrants = [
  'settings.manage',
  'post.export',
  'post.view_private',
  'post.approve',
  'comment.view_private',
  'comment.moderate',
  'status.view',
  'tag.view',
  'member.view',
  'people.view',
  'segment.view',
  'company.view',
  'user_attribute.view',
  'conversation.view',
  'conversation.view_all',
  'ticket.view',
  'ticket.view_all',
  'changelog.view_draft',
  'help_center.manage',
]

it('documents every permission needed by the unfiltered archive', () => {
  expect([...WORKSPACE_EXPORT_PERMISSIONS].sort()).toEqual([...archiveGrants].sort())
  expect(canExportWorkspace(archiveGrants)).toBe(true)
})

it.each(archiveGrants)('denies a workspace archive missing %s', (missing) => {
  const held = new Set(archiveGrants)
  held.delete(missing)
  expect(canExportWorkspace(held)).toBe(false)
})
