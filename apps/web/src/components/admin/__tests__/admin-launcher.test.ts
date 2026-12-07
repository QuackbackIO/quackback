/**
 * The Cloud help launcher sits fixed in the bottom-right corner, where the
 * inbox keeps its reply composer's send button, so it stays hidden there.
 */
import { describe, expect, it } from 'vitest'
import { isLauncherHiddenAdminPath } from '../admin-full-page'

describe('isLauncherHiddenAdminPath', () => {
  it.each(['/admin/inbox', '/admin/inbox/', '/admin/inbox/conv_1'])(
    '%s hides the launcher',
    (path) => expect(isLauncherHiddenAdminPath(path)).toBe(true)
  )

  it.each([
    '/admin',
    '/admin/feedback',
    '/admin/inboxes',
    '/admin/settings/inbox',
    '/admin/tickets',
  ])('%s keeps the launcher', (path) => expect(isLauncherHiddenAdminPath(path)).toBe(false))
})
