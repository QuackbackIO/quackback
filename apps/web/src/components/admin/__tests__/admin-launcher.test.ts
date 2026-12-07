/**
 * The Cloud help launcher sits fixed in the bottom-right corner, where admin
 * pages keep their own controls (the inbox send button among them), so it
 * shows on Home only. Help, Contact us opens the panel from any page.
 */
import { describe, expect, it } from 'vitest'
import { isLauncherShownAdminPath } from '../admin-full-page'

describe('isLauncherShownAdminPath', () => {
  it.each(['/admin', '/admin/'])('%s (Home) shows the launcher', (path) =>
    expect(isLauncherShownAdminPath(path)).toBe(true)
  )

  it.each([
    '/admin/inbox',
    '/admin/inbox/conv_1',
    '/admin/feedback',
    '/admin/roadmap',
    '/admin/settings/portal',
    '/admin/home',
    '/administrator',
  ])('%s hides the launcher', (path) => expect(isLauncherShownAdminPath(path)).toBe(false))
})
