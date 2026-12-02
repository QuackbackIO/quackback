/**
 * Each workspace and data page in the settings nav checks a permission when
 * it opens. The nav offers a page only to a viewer who holds it, so a role
 * that may see the members list is not shown General, Portal, Widget or
 * Developers only to land on Access denied.
 */
import { describe, expect, it } from 'vitest'
import { PERMISSIONS, SYSTEM_ROLE_PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import {
  buildNavSections,
  canOpenSettings,
  firstSettingsPath,
  navSectionsFor,
} from '../settings-nav-sections'

type Sections = ReturnType<typeof buildNavSections>

const labels = (sections: Sections, section: string) =>
  sections.find((s) => s.label === section)?.items.map((item) => item.label) ?? null

describe('navSectionsFor', () => {
  it('shows a member.view role only the workspace pages it can open', () => {
    const sections = navSectionsFor(
      buildNavSections({}, false),
      new Set<PermissionKey>([PERMISSIONS.MEMBER_VIEW])
    )

    expect(labels(sections, 'Workspace')).toEqual(['Notifications', 'Members & Teams'])
    // No data page is open to it, so the section goes.
    expect(labels(sections, 'Data')).toBeNull()
  })

  it('gates each page on the permission it checks', () => {
    const only = (permission: PermissionKey) =>
      navSectionsFor(buildNavSections({ supportInbox: true }, true), new Set([permission]))

    expect(labels(only(PERMISSIONS.SETTINGS_MANAGE), 'Workspace')).toEqual([
      'General',
      'Domains',
      'Email',
      'Notifications',
      'Widget',
      'Labs',
    ])
    expect(labels(only(PERMISSIONS.SETTINGS_MANAGE), 'Data')).toEqual(['Imports & exports'])
    // Portal's Design tab reads what it shows with settings.branding alone.
    expect(labels(only(PERMISSIONS.SETTINGS_BRANDING), 'Workspace')).toEqual([
      'Notifications',
      'Portal',
    ])
    expect(labels(only(PERMISSIONS.SETTINGS_CUSTOM_DOMAIN), 'Workspace')).toEqual([
      'Domains',
      'Notifications',
      'Portal',
    ])
    expect(labels(only(PERMISSIONS.AUTH_MANAGE), 'Workspace')).toEqual([
      'Domains',
      'Notifications',
      'Access & Security',
    ])
    expect(labels(only(PERMISSIONS.API_KEY_MANAGE), 'Workspace')).toEqual([
      'Notifications',
      'Developers',
    ])
    expect(labels(only(PERMISSIONS.INTEGRATION_VIEW), 'Workspace')).toEqual([
      'Notifications',
      'Integrations',
    ])
    expect(labels(only(PERMISSIONS.BILLING_MANAGE), 'Workspace')).toEqual([
      'Notifications',
      'Plan & billing',
    ])
    expect(labels(only(PERMISSIONS.USER_ATTRIBUTE_VIEW), 'Data')).toEqual(['Users'])
    expect(labels(only(PERMISSIONS.COMPANY_VIEW), 'Data')).toEqual(['Companies'])
    // Conversation data lists under conversation.view and changes under conversation.manage.
    expect(labels(only(PERMISSIONS.CONVERSATION_MANAGE), 'Data')).toBeNull()
    expect(
      labels(
        navSectionsFor(
          buildNavSections({ supportInbox: true }, true),
          new Set([PERMISSIONS.CONVERSATION_MANAGE, PERMISSIONS.CONVERSATION_VIEW])
        ),
        'Data'
      )
    ).toEqual(['Conversations'])
  })

  it('offers the AI & Automation pages by the permission each one checks', () => {
    const only = (permission: PermissionKey) =>
      navSectionsFor(buildNavSections({ supportInbox: true }, true), new Set([permission]))

    // One Quackback AI row for either AI permission, with every tab: inside a
    // tab, each control shows only to the holder of its own permission.
    const tabs = (sections: Sections) =>
      sections
        .find((s) => s.label === 'AI & Automation')
        ?.items.flatMap((item) => ('pages' in item ? item.pages.map((page) => page.to) : []))
    for (const permission of [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE]) {
      expect(labels(only(permission), 'AI & Automation')).toEqual(['Quackback AI'])
      expect(tabs(only(permission))).toEqual([
        '/admin/settings/ai/setup',
        '/admin/settings/ai/knowledge',
        '/admin/settings/ai/guidance',
        '/admin/settings/ai/skills',
        '/admin/settings/ai/actions',
      ])
    }
    // Workflows are read under routing.manage and changed under workflow.manage.
    expect(labels(only(PERMISSIONS.WORKFLOW_MANAGE), 'AI & Automation')).toBeNull()
    expect(
      labels(
        navSectionsFor(
          buildNavSections({ supportInbox: true }, true),
          new Set([PERMISSIONS.WORKFLOW_MANAGE, PERMISSIONS.ROUTING_MANAGE])
        ),
        'AI & Automation'
      )
    ).toEqual(['Workflows'])
    expect(labels(only(PERMISSIONS.MEMBER_VIEW), 'AI & Automation')).toBeNull()
  })

  it('leaves the AI & Automation heading out when no row is visible', () => {
    // Workflows needs the inbox; with it off a workflow manager has no row.
    const sections = navSectionsFor(
      buildNavSections({ supportInbox: false }, false),
      new Set<PermissionKey>([PERMISSIONS.WORKFLOW_MANAGE])
    )
    expect(sections.map((s) => s.label)).not.toContain('AI & Automation')
  })

  it('shows an owner every page', () => {
    const sections = buildNavSections({ supportInbox: true }, true)
    expect(navSectionsFor(sections, new Set(SYSTEM_ROLE_PERMISSIONS.owner))).toEqual(sections)
  })

  it('leaves Plan & billing out for an admin, who cannot manage billing', () => {
    const sections = navSectionsFor(
      buildNavSections({}, true),
      new Set(SYSTEM_ROLE_PERMISSIONS.admin)
    )
    expect(labels(sections, 'Workspace')).not.toContain('Plan & billing')
    expect(labels(sections, 'Workspace')).toContain('General')
  })

  it('shows a module only the pages the viewer can open', () => {
    const flags = { supportInbox: true, supportTickets: true }
    const sections = navSectionsFor(
      buildNavSections(flags, false),
      new Set<PermissionKey>([PERMISSIONS.OFFICE_HOURS_MANAGE])
    )
    const modules = sections.find((s) => s.label === 'Modules')!.items
    expect(modules).toHaveLength(1)
    const support = modules[0] as unknown as { label: string; pages: { to: string }[] }
    expect(support.pages.map((k) => k.to)).toEqual(['/admin/settings/office-hours'])
  })

  it('drops a module with no openable pages', () => {
    const sections = navSectionsFor(
      buildNavSections({ supportInbox: true }, false),
      new Set<PermissionKey>([PERMISSIONS.MEMBER_VIEW])
    )
    expect(labels(sections, 'Modules')).toBeNull()
  })
})

describe('canOpenSettings', () => {
  const sections = buildNavSections({ supportInbox: true }, false)
  const can = (...permissions: PermissionKey[]) => canOpenSettings(sections, new Set(permissions))

  it('is true for a holder of any page permission, however small', () => {
    expect(can(PERMISSIONS.AI_CUSTOMER_MANAGE)).toBe(true)
    expect(can(PERMISSIONS.WORKFLOW_MANAGE, PERMISSIONS.ROUTING_MANAGE)).toBe(true)
    expect(can(PERMISSIONS.MEMBER_VIEW)).toBe(true)
  })

  it('is false when nothing but the personal Notifications page is open', () => {
    expect(can()).toBe(false)
    expect(can(PERMISSIONS.POST_CREATE)).toBe(false)
  })

  it('follows the flags: a workflow manager has no page while the inbox is off', () => {
    const off = buildNavSections({ supportInbox: false }, false)
    expect(canOpenSettings(off, new Set([PERMISSIONS.WORKFLOW_MANAGE]))).toBe(false)
  })
})

describe('firstSettingsPath', () => {
  const preset = (role: 'owner' | 'manager' | 'contributor') =>
    new Set<PermissionKey>(SYSTEM_ROLE_PERMISSIONS[role])
  const flags = { supportInbox: true }
  const sections = buildNavSections(flags, false)
  const first = (permissions: Set<PermissionKey>, s = sections) => firstSettingsPath(s, permissions)

  it('opens General for a viewer who holds settings.manage', () => {
    expect(first(preset('owner'))).toBe('/admin/settings/general')
  })

  it('opens a page the Manager preset can open, not General', () => {
    const manager = preset('manager')
    expect(manager.has(PERMISSIONS.SETTINGS_MANAGE)).toBe(false)
    const path = first(manager)
    expect(path).not.toBe('/admin/settings/general')
    expect(path).not.toBe('/admin/settings/notifications')
    expect(canOpenSettings(sections, manager)).toBe(true)
  })

  it('opens a page the Contributor preset can open', () => {
    const contributor = preset('contributor')
    expect(first(contributor)).toBe('/admin/settings/members')
  })

  it('opens Quackback AI Setup for a role with only one AI permission', () => {
    expect(first(new Set([PERMISSIONS.AI_CUSTOMER_MANAGE]))).toBe('/admin/settings/ai/setup')
    expect(first(new Set([PERMISSIONS.AI_TEAMMATE_MANAGE]))).toBe('/admin/settings/ai/setup')
  })

  it('opens Workflows for a workflow manager while the inbox is on', () => {
    expect(first(new Set([PERMISSIONS.WORKFLOW_MANAGE, PERMISSIONS.ROUTING_MANAGE]))).toBe(
      '/admin/settings/workflows'
    )
  })

  it('never lands on the Domains overview; a domain owner opens their own page', () => {
    expect(first(new Set([PERMISSIONS.AUTH_MANAGE]))).toBe(
      '/admin/settings/security/authentication'
    )
    // With the inbox on, the inbox email page is under Channels, which needs
    // more; the support emails' switches are on Settings > Email.
    expect(first(new Set([PERMISSIONS.CHANNEL_ACCOUNT_MANAGE]))).toBe('/admin/settings/email')
    const email = buildNavSections({ supportTickets: true }, false)
    expect(first(new Set([PERMISSIONS.CHANNEL_ACCOUNT_MANAGE]), email)).toBe(
      '/admin/settings/channels/email'
    )
    // Custom domains are set on Settings > Portal, so their owner lands there.
    expect(first(new Set([PERMISSIONS.SETTINGS_CUSTOM_DOMAIN]))).toBe('/admin/settings/portal')
    // A viewer who only reaches Domains through another page's permission does not.
    expect(first(new Set([PERMISSIONS.AUTH_MANAGE]))).not.toBe('/admin/settings/domains')
  })

  it('opens Notifications for a viewer with no settings permission', () => {
    expect(first(new Set())).toBe('/admin/settings/notifications')
    expect(first(new Set([PERMISSIONS.WORKFLOW_MANAGE]), buildNavSections({}, false))).toBe(
      '/admin/settings/notifications'
    )
  })
})
