import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import { englishIntl } from '@/test/english-intl'
import * as providers from '@/lib/shared/integration-catalog'
import de from '@/locales/de.json'
import { directoryTask, searchDirectory } from '../directory-entries'

const catalog = Object.values(providers)
const ids = (query: string) =>
  searchDirectory(englishIntl, catalog, query)
    .map((entry) => entry.id)
    .sort()

describe('integration directory search', () => {
  it('finds every registered app by display name and localises its task', () => {
    const german = createIntl({ locale: 'de', messages: de })
    expect(catalog).toHaveLength(25)
    for (const entry of catalog) {
      expect(ids(entry.name)).toContain(entry.id)
      expect(directoryTask(german, entry)).not.toBe(directoryTask(englishIntl, entry))
    }
  })

  it('recognises exact product areas independently of app categories and post status changes', () => {
    expect(ids('  STATUS  ')).toEqual(['discord', 'ntfy', 'slack', 'teams'])
    expect(ids('Feedback')).toHaveLength(18)
    expect(ids('Support')).toEqual(['azure_devops', 'discord', 'github', 'jira', 'linear', 'slack'])
    expect(ids('Users')).toEqual([
      'freshdesk',
      'hubspot',
      'intercom',
      'salesforce',
      'segment',
      'stripe',
      'zendesk',
    ])
    expect(ids('Changelog')).toEqual(['slack'])
    const german = createIntl({ locale: 'de', messages: de })
    expect(searchDirectory(german, catalog, de['admin.nav.users'])).toHaveLength(7)
  })

  it('finds work tracking under both category names and familiar task names', () => {
    const trackers = catalog
      .filter((entry) => entry.category === 'issue_tracking')
      .map((entry) => entry.id)
      .sort()
    for (const term of [
      'work tracking',
      'issue tracking',
      'issues',
      'work items',
      'tasks',
      'stories',
      'cards',
    ]) {
      expect(ids(term), term).toEqual(expect.arrayContaining(trackers))
    }
  })

  it('finds tasks and combined terms', () => {
    expect(ids('incidents')).toEqual(ids('status'))
    expect(ids('billing')).toContain('stripe')
    expect(ids('webhook')).toEqual(['make', 'n8n', 'zapier'])
    expect(ids('github tickets')).toEqual(['github'])
    expect(ids('azure-devops')).toEqual(['azure_devops'])
  })

  it('does not search credentials, configuration, private URLs or settings paths', () => {
    const entry = {
      ...providers.slackCatalog,
      settingsPath: '/private-path',
      docsUrl: 'https://private-docs.example',
      platformCredentialFields: [
        { key: 'secret-key', label: 'secret-title', placeholder: 'secret-token', sensitive: true },
      ],
      config: { channelId: '#private-channel', email: 'test@example.com' },
    }
    for (const query of [
      'private-path',
      'private-docs',
      'secret-key',
      'secret-title',
      'secret-token',
      '#private-channel',
      'test@example.com',
    ]) {
      expect(searchDirectory(englishIntl, [entry], query)).toEqual([])
    }
  })
})
