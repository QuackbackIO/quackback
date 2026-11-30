import { describe, expect, it, vi } from 'vitest'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  EMAIL_SWITCHES_QUERY_KEY,
  emailTabsFor,
  invalidateEmailSwitches,
  isOldSenderLink,
  oldSenderLinkTarget,
  resolveEmailTab,
} from '@/lib/shared/email-settings-tabs'
import { EMAIL_PAGE_PERMISSIONS } from '@/lib/shared/email-sending-permissions'
import { EMAIL_SWITCH_READ_PERMISSIONS } from '@/lib/shared/email-switch-permissions'
import { canOpenSettingsPage } from '@/lib/shared/settings-page-access'

describe('Settings > Email tabs', () => {
  it('opens the page to exactly the permissions that change an email switch', () => {
    expect([...EMAIL_PAGE_PERMISSIONS].sort()).toEqual([...EMAIL_SWITCH_READ_PERMISSIONS].sort())
    for (const p of EMAIL_SWITCH_READ_PERMISSIONS)
      expect(canOpenSettingsPage([p], '/admin/settings/email'), p).toBe(true)
    expect(canOpenSettingsPage([PERMISSIONS.POST_CREATE], '/admin/settings/email')).toBe(false)
  })

  it('gives Sender only to whoever may change how the workspace sends', () => {
    expect(emailTabsFor([PERMISSIONS.SETTINGS_MANAGE])).toEqual(['emails', 'sender'])
    expect(emailTabsFor([PERMISSIONS.CHANGELOG_MANAGE])).toEqual(['emails'])
    expect(emailTabsFor([PERMISSIONS.CHANNEL_ACCOUNT_MANAGE])).toEqual(['emails'])
  })

  it('opens on Emails unless the viewer asked for a tab they have', () => {
    expect(resolveEmailTab(undefined, ['emails', 'sender'])).toBe('emails')
    expect(resolveEmailTab('sender', ['emails', 'sender'])).toBe('sender')
    expect(resolveEmailTab('sender', ['emails'])).toBe('emails')
    expect(resolveEmailTab('nope', ['emails', 'sender'])).toBe('emails')
  })

  it('reads an old link to the Send from card as the Sender tab', () => {
    expect(isOldSenderLink(undefined, '#send-from')).toBe(true)
    expect(isOldSenderLink(undefined, '#send-from-support')).toBe(true)
    expect(isOldSenderLink(undefined, '')).toBe(false)
    expect(isOldSenderLink(undefined, '#fwd')).toBe(false)
    // A tab in the link is the viewer's own choice.
    expect(isOldSenderLink('emails', '#send-from')).toBe(false)
  })

  it('sends an old #send-from link to Sender only when the link names no tab and the viewer has it', () => {
    const both = ['emails', 'sender'] as const
    expect(oldSenderLinkTarget(undefined, '#send-from', both)).toBe('send-from')
    expect(oldSenderLinkTarget('emails', '#send-from', both)).toBeNull()
    expect(oldSenderLinkTarget('sender', '#send-from', both)).toBeNull()
    expect(oldSenderLinkTarget(undefined, '#send-from', ['emails'])).toBeNull()
    expect(oldSenderLinkTarget(undefined, '', both)).toBeNull()
  })

  it('invalidates the switch list under the key its query uses', async () => {
    const { emailSwitchQueries } = await import('@/lib/client/queries/email-switches')
    expect(emailSwitchQueries.list().queryKey).toEqual(EMAIL_SWITCHES_QUERY_KEY)
    const invalidateQueries = vi.fn()
    invalidateEmailSwitches({ invalidateQueries } as never)
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: EMAIL_SWITCHES_QUERY_KEY })
  })
})
