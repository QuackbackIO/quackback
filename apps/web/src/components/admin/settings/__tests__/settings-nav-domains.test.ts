import { describe, expect, it } from 'vitest'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { DOMAINS_PAGE_PERMISSIONS } from '@/lib/shared/domains-permissions'
import { SETTINGS_PAGE_ACCESS } from '@/lib/shared/settings-page-access'
import { buildNavSections, isNavModule, navSectionsFor } from '../settings-nav-sections'

const FLAGS = { supportInbox: true, supportTickets: true }

const workspaceLabels = (permissions: PermissionKey[]) =>
  navSectionsFor(buildNavSections(FLAGS), new Set(permissions))
    .find((s) => s.label === 'Workspace')
    ?.items.map((item) => item.label) ?? []

describe('settings nav Domains row', () => {
  it('is listed on every install, once, after Languages', () => {
    const workspace = buildNavSections(FLAGS).find((s) => s.label === 'Workspace')!
    const domains = workspace.items.filter(
      (item) => !isNavModule(item) && item.to === '/admin/settings/domains'
    )
    expect(domains).toEqual([
      {
        label: 'Domains',
        to: '/admin/settings/domains',
        gate: SETTINGS_PAGE_ACCESS['/admin/settings/domains'],
        overview: { owner: PERMISSIONS.SETTINGS_MANAGE },
      },
    ])
    const labels = workspace.items.map((item) => item.label)
    expect(labels.indexOf('Domains')).toBe(labels.indexOf('Languages') + 1)
  })

  it('opens to a holder of any permission that owns a kind of domain', () => {
    expect(DOMAINS_PAGE_PERMISSIONS).toEqual([
      PERMISSIONS.SETTINGS_CUSTOM_DOMAIN,
      PERMISSIONS.SETTINGS_MANAGE,
      PERMISSIONS.AUTH_MANAGE,
    ])
    for (const permission of DOMAINS_PAGE_PERMISSIONS) {
      expect(workspaceLabels([permission]), permission).toContain('Domains')
    }
  })

  it('keeps custom domains on Portal, which opens to a holder of settings.custom_domain alone', () => {
    const workspace = buildNavSections(FLAGS).find((s) => s.label === 'Workspace')!
    expect(workspace.items.find((item) => item.label === 'Portal')).toEqual({
      label: 'Portal',
      to: '/admin/settings/portal',
      gate: [[PERMISSIONS.SETTINGS_BRANDING], [PERMISSIONS.SETTINGS_CUSTOM_DOMAIN]],
    })
    expect(workspaceLabels([PERMISSIONS.SETTINGS_CUSTOM_DOMAIN])).toContain('Portal')
    expect(workspaceLabels([PERMISSIONS.SETTINGS_BRANDING, PERMISSIONS.SETTINGS_MANAGE])).toContain(
      'Portal'
    )
    // Its Design tab reads what it shows of the portal config with settings.branding alone.
    expect(workspaceLabels([PERMISSIONS.SETTINGS_BRANDING])).toContain('Portal')
    expect(workspaceLabels([PERMISSIONS.SETTINGS_MANAGE])).not.toContain('Portal')
    expect(workspace.items.map((item) => item.label)).not.toContain('Custom domains')
  })

  it('is hidden from a viewer who holds none of them', () => {
    expect(
      workspaceLabels([PERMISSIONS.CHANNEL_ACCOUNT_MANAGE, PERMISSIONS.HELP_CENTER_MANAGE])
    ).not.toContain('Domains')
  })
})
