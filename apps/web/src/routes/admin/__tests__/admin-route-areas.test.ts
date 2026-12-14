/**
 * Guard: every admin page belongs to one admin message area or to the shell,
 * and the route that renders it seeds that area in its loader
 * (`seedAdminAreas`), so a translated page carries its own strings and no one
 * else's. A new admin page fails here until it is given its area.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AREA_MESSAGE_PREFIXES, type MessageArea } from '@/lib/shared/i18n'

const ADMIN_ROUTES = resolve(__dirname, '..')

/**
 * 'shell': the shell's strings, which the admin layout seeds.
 * 'parent': the page renders inside a layout route that seeds its area.
 */
type Expected = MessageArea[] | 'shell' | 'parent'

const PAGES: Record<string, Expected> = {
  'index.tsx': 'shell',
  'getting-started.tsx': 'shell',
  'search.tsx': 'shell',
  'notifications.tsx': 'shell',
  'settings.tsx': 'shell',
  'settings.index.tsx': 'shell',
  'settings.notifications.tsx': 'shell',

  'inbox.tsx': ['adminInbox', 'adminStatusLinks'],

  'feedback.tsx': ['adminProduct'],
  'feedback.index.tsx': 'parent',
  'feedback.moderation.tsx': 'parent',
  'roadmap.tsx': ['adminProduct'],
  'changelog.tsx': ['adminProduct'],
  'analytics.tsx': ['adminProduct'],

  'users.tsx': ['adminPeople', 'adminTeamDialogs'],

  'help-center.tsx': ['adminHelpCenter'],
  'help-center.index.tsx': 'parent',
  'help-center.articles.$articleId.tsx': 'parent',
  'status.tsx': ['adminHelpCenter', 'adminStatusLinks'],
  'status.index.tsx': 'parent',
  'status.incidents.$incidentId.tsx': 'parent',
  'status.maintenance.$windowId.tsx': 'parent',
  'status.maintenance.new.tsx': 'parent',
  'status.monitors.index.tsx': 'parent',
  'status.monitors.new.tsx': 'parent',
  'status.monitors.$monitorId.tsx': 'parent',
  'status.monitors.$monitorId_.edit.tsx': 'parent',

  'settings.ai_.setup.tsx': ['adminAutomation'],
  'settings.ai_.training.tsx': ['adminAutomation'],
  'settings.ai_.skills.tsx': ['adminAutomation'],
  'settings.ai_.actions.tsx': ['adminAutomation'],
  'settings.ai_.actions_.$connectorId.tsx': ['adminAutomation'],
  'settings.workflows.tsx': ['adminAutomation'],
  'settings_.workflows.$workflowId.tsx': ['adminAutomation', 'adminWorkflowBuilder'],

  'settings.general.tsx': ['adminWorkspaceSettings'],
  'settings.languages.tsx': ['languageSettings'],
  'settings.members.tsx': ['adminWorkspaceSettings', 'adminTeamDialogs'],
  'settings.members_.roles.$roleId.tsx': ['adminWorkspaceSettings'],
  'settings.members_.roles.new.tsx': ['adminWorkspaceSettings'],
  'settings.billing.tsx': ['adminWorkspaceSettings'],
  'settings.billing_.checkout.tsx': ['adminWorkspaceSettings'],
  'settings.billing_.limits.tsx': ['adminWorkspaceSettings'],
  'settings.security.authentication.tsx': [
    'adminWorkspaceSettings',
    'adminDomainSettings',
    'adminSsoTest',
  ],
  'settings.security.sso_.$providerId.tsx': [
    'adminWorkspaceSettings',
    'adminDomainSettings',
    'adminTeamDialogs',
    'adminSsoTest',
  ],
  'settings.security.sso_.new.tsx': [
    'adminWorkspaceSettings',
    'adminDomainSettings',
    'adminTeamDialogs',
    'adminSsoTest',
  ],
  'settings.domains.tsx': ['adminWorkspaceSettings', 'adminDomainSettings'],
  'settings.domains_.$domain.tsx': ['adminWorkspaceSettings', 'adminDomainSettings'],
  'settings.email.tsx': ['adminWorkspaceSettings', 'adminDomainSettings'],
  'settings.labs.tsx': ['adminWorkspaceSettings'],

  'settings.portal.tsx': ['adminPortalSettings', 'adminDomainSettings'],
  'settings_.portal.customise.tsx': ['adminPortalSettings'],
  'settings.widget.index.tsx': ['adminWidgetSettings'],
  'settings.widget.install.tsx': ['adminWidgetSettings'],
  'settings.boards.index.tsx': ['adminChannelSettings', 'adminCreateBoard'],
  'settings.boards.$slug.tsx': ['adminChannelSettings'],
  'settings.help-center.tsx': ['adminChannelSettings', 'adminDomainSettings', 'languageSettings'],
  'settings.channels.tsx': ['adminChannelPages', 'adminDomainSettings'],
  'settings.channels_.email.tsx': ['adminChannelPages', 'adminDomainSettings'],
  'settings.channels_.github.tsx': ['adminChannelPages', 'adminIntegrationConnect'],
  'settings.channels_.messenger.tsx': ['adminChannelPages', 'languageSettings'],
  'settings.changelog.tsx': ['adminChangelogSettings'],
  'settings.statuses.tsx': ['adminChannelSettings'],
  'settings.status.tsx': ['adminStatusSettings', 'adminDomainSettings'],
  'settings.moderation.tsx': ['adminModerationSettings'],
  'settings.macros.tsx': ['adminMacroSettings'],
  'settings.tags.tsx': ['adminChannelSettings'],
  'settings.ticket-statuses.tsx': ['adminTicketSettings'],
  'settings.ticket-types.tsx': ['adminTicketSettings'],
  'settings.sla.tsx': ['adminSupportHours'],
  'settings.office-hours.tsx': ['adminSupportHours'],

  'settings.integrations.tsx': 'shell',
  'settings.integrations.index.tsx': [
    'adminIntegrationConnect',
    'adminIntegrationSettings',
    'adminIntegrationCatalog',
    'adminIntegrationProviders',
  ],
  'settings/integrations/$type.tsx': [
    'adminIntegrationConnect',
    'adminIntegrationSettings',
    'adminIntegrationCatalog',
    'adminIntegrationProviders',
  ],
  'settings.developers.tsx': ['adminDeveloperSettings'],
  'settings.developers_.workspace-keys.new.tsx': ['adminDeveloperSettings'],
  'settings.imports.tsx': ['adminImportSettings'],
  'settings.conversation-data.tsx': ['adminDataFieldSettings'],
  'settings.people.tsx': ['adminDataFieldSettings'],
  'settings.companies.tsx': ['adminDataFieldSettings'],
}

function routeFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      if (name !== '__tests__') routeFiles(path, out)
    } else if (name.endsWith('.tsx')) out.push(path)
  }
  return out
}

const pages = routeFiles(ADMIN_ROUTES)
  .map((path) => ({ file: relative(ADMIN_ROUTES, path), source: readFileSync(path, 'utf8') }))
  // A page renders something; a retired path only redirects.
  .filter(({ source }) => /\n {2}component: /.test(source))

/** The areas a route's loader seeds, in order. */
function seededAreas(source: string): string[] {
  return [...source.matchAll(/seedAdminAreas\(\s*context\.personLocale,\s*([^)]*)\)/g)].flatMap(
    (match) => [...match[1]!.matchAll(/'([A-Za-z]+)'/g)].map((area) => area[1]!)
  )
}

describe('admin pages seed their message area', () => {
  it('finds the admin pages', () => {
    expect(pages.length).toBeGreaterThan(50)
  })

  it('every admin page is given an area or the shell', () => {
    expect(pages.map(({ file }) => file).filter((file) => !(file in PAGES))).toEqual([])
  })

  it('names only pages that exist', () => {
    const files = new Set(pages.map(({ file }) => file))
    expect(Object.keys(PAGES).filter((file) => !files.has(file))).toEqual([])
  })

  it('names only real areas', () => {
    const areas = Object.values(PAGES).flatMap((expected) =>
      Array.isArray(expected) ? expected : []
    )
    expect(areas.filter((area) => !(area in AREA_MESSAGE_PREFIXES))).toEqual([])
  })

  it.each(pages.map(({ file }) => file))('%s seeds its areas', (file) => {
    const source = pages.find((page) => page.file === file)!.source
    const expected = PAGES[file]
    expect(seededAreas(source)).toEqual(Array.isArray(expected) ? expected : [])
  })

  it('each layout route that seeds for its pages renders them in an Outlet', () => {
    for (const parent of ['feedback.tsx', 'help-center.tsx']) {
      expect(pages.find((page) => page.file === parent)!.source).toContain('<Outlet')
    }
  })
})
