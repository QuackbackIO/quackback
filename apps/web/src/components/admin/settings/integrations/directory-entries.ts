import type { IntlShape, MessageDescriptor } from 'react-intl'
import type {
  IntegrationCatalogEntry,
  IntegrationDirectorySummary,
} from '@/lib/shared/integration-types'
import { categoryWord } from './catalogue-words'
import { PROVIDER_WORDS, routedEvents } from './provider-words'
import { MONITOR_ALERT_ROWS, STATUS_EVENT_ROWS } from './shared/status-events'

const AREAS = {
  feedback: { id: 'admin.nav.feedback', defaultMessage: 'Feedback' },
  support: { id: 'admin.nav.support', defaultMessage: 'Support' },
  status: { id: 'admin.nav.status', defaultMessage: 'Status' },
  changelog: { id: 'admin.nav.changelog', defaultMessage: 'Changelog' },
  users: { id: 'admin.nav.users', defaultMessage: 'Users' },
}
type Area = keyof typeof AREAS

// Product areas describe the job, independently of the catalogue category.
// In particular, "Support & CRM" is not a list of Quackback inbox integrations.
function areasFor({ id, category }: IntegrationCatalogEntry): Area[] {
  switch (category) {
    case 'notifications':
      if (id === 'slack') return ['feedback', 'support', 'status', 'changelog']
      if (id === 'discord') return ['feedback', 'support', 'status']
      return ['feedback', 'status']
    case 'issue_tracking':
      return ['github', 'jira', 'linear', 'azure_devops'].includes(id)
        ? ['feedback', 'support']
        : ['feedback']
    case 'automation':
      return ['feedback']
    case 'support_crm':
    case 'user_data':
      return ['users']
  }
}

const SHORT_TASKS: Record<string, MessageDescriptor> = {
  github: PROVIDER_WORDS.createIssueEvent,
  gitlab: PROVIDER_WORDS.createIssueEvent,
  linear: PROVIDER_WORDS.createIssueEvent,
  asana: PROVIDER_WORDS.createTaskEvent,
  clickup: PROVIDER_WORDS.createTaskEvent,
  azure_devops: {
    id: 'admin.integrationProviders.azureDevOps.eventLabel',
    defaultMessage: 'Create work item from new feedback',
  },
  shortcut: {
    id: 'admin.integrationProviders.shortcut.eventLabel',
    defaultMessage: 'Create story from new feedback',
  },
  trello: {
    id: 'admin.integrationProviders.trello.eventDescription',
    defaultMessage: 'Create a Trello card when a user submits new feedback',
  },
  segment: {
    id: 'admin.integrationCatalog.directory.profiles',
    defaultMessage: 'Sync profiles and audiences',
  },
  intercom: {
    id: 'admin.integrationCatalog.directory.plans',
    defaultMessage: 'Show customer plans and companies',
  },
  ntfy: {
    id: 'admin.integrationCatalog.directory.push',
    defaultMessage: 'Send push alerts to a topic',
  },
}

export function directoryTask(intl: IntlShape, entry: IntegrationCatalogEntry) {
  if (entry.category === 'automation') {
    return intl.formatMessage(
      {
        id: 'admin.integrationCatalog.directory.automation',
        defaultMessage: 'Send feedback to {name}',
      },
      { name: entry.name }
    )
  }
  return intl.formatMessage(
    SHORT_TASKS[entry.id] ?? {
      id: `admin.integrationProviders.${entry.id}.setup.summary`,
      defaultMessage: entry.description,
    }
  )
}

const normalize = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[-_\s]+/g, ' ')

/** Match only public catalogue metadata. Never index saved settings, account
 * names, credential fields, destinations or customer records. */
export function searchDirectory(
  intl: IntlShape,
  catalog: IntegrationCatalogEntry[],
  query: string
) {
  const term = normalize(query)
  if (!term) return catalog
  const areas = Object.keys(AREAS) as Area[]
  const labels = areas.map((key) => ({ key, name: normalize(intl.formatMessage(AREAS[key])) }))
  const exactArea = labels.find(({ key, name }) => term === key || term === name)
  // Search synonyms supplement the translated names even when the user's
  // language differs from the workspace language.
  const keywords: Record<Area, string[]> = {
    feedback: ['posts', 'requests', ...routedEvents(intl, ['post']).map((event) => event.label)],
    support: [
      'tickets',
      'inbox',
      'conversations',
      'messages',
      ...routedEvents(intl, ['conversation', 'message']).map((event) => event.label),
    ],
    status: [
      'incidents',
      'maintenance',
      'service',
      'updates',
      'outage',
      'monitors',
      'alerts',
      'downtime',
      ...[...STATUS_EVENT_ROWS, ...MONITOR_ALERT_ROWS].map((row) => intl.formatMessage(row.label)),
    ],
    changelog: [
      'publish',
      'releases',
      'announcements',
      ...routedEvents(intl, ['changelog']).map((event) => event.label),
    ],
    users: ['customer', 'profiles', 'contact', 'details'],
  }
  const words = term.split(' ')
  return catalog.filter((entry) => {
    const applicable = areasFor(entry)
    // "Status" always means service health, even for a tracker syncing post statuses.
    if (exactArea) return applicable.includes(exactArea.key)
    const text = normalize(
      [
        entry.name,
        entry.id,
        entry.description,
        directoryTask(intl, entry),
        categoryWord(intl, entry.category),
        ...applicable.flatMap((key) => keywords[key]),
        ...labels.filter(({ key }) => applicable.includes(key)).map(({ name }) => name),
        ...(entry.capabilities ?? []).map((cap) => cap.label),
        ...(entry.category === 'automation' ? ['webhook', 'workflows'] : []),
        ...(entry.category === 'issue_tracking'
          ? ['issues', 'tracking', 'work', 'items', 'tasks', 'stories', 'cards', 'tracker']
          : []),
      ].join(' ')
    )
    return words.every((word) => text.includes(word))
  })
}

function missingDestination(id: string, hasParent: boolean): MessageDescriptor {
  switch (id) {
    case 'github':
      return {
        id: 'admin.integrationProviders.github.selectRepository',
        defaultMessage: 'Select a repository',
      }
    case 'linear':
    case 'shortcut':
      return PROVIDER_WORDS.selectTeam
    case 'trello':
      return hasParent
        ? { id: 'admin.integrationProviders.trello.selectList', defaultMessage: 'Select a list' }
        : PROVIDER_WORDS.selectBoard
    case 'monday':
      return PROVIDER_WORDS.selectBoard
    case 'notion':
      return {
        id: 'admin.integrationProviders.notion.selectDatabase',
        defaultMessage: 'Select a database',
      }
    case 'clickup':
      return hasParent
        ? { id: 'admin.integrationProviders.clickup.selectList', defaultMessage: 'Select a list' }
        : { id: 'admin.integrationProviders.clickup.selectSpace', defaultMessage: 'Select a space' }
    case 'teams':
      return hasParent ? PROVIDER_WORDS.selectChannel : PROVIDER_WORDS.selectTeam
    case 'discord':
    case 'slack':
      return PROVIDER_WORDS.selectChannel
    default:
      return PROVIDER_WORDS.selectProject
  }
}

export function directoryDescription(
  intl: IntlShape,
  entry: IntegrationCatalogEntry,
  summary?: IntegrationDirectorySummary
) {
  if (!summary || entry.category === 'support_crm' || entry.category === 'user_data') {
    return directoryTask(intl, entry)
  }
  if (entry.category === 'issue_tracking') {
    return !summary.hasDestination
      ? intl.formatMessage(missingDestination(entry.id, summary.hasParent))
      : directoryTask(intl, entry)
  }
  const channelBased = entry.category === 'notifications' && entry.id !== 'ntfy'
  if (channelBased && !summary.hasDestination)
    return intl.formatMessage(missingDestination(entry.id, summary.hasParent))
  if (!summary.eventCount) {
    return intl.formatMessage({
      id: 'admin.integrationCatalog.directory.selectEvents',
      defaultMessage: 'Choose events to send',
    })
  }
  const events = `${intl.formatMessage(PROVIDER_WORDS.events)} ${intl.formatNumber(summary.eventCount)}`
  if (!channelBased) return events
  const channels = intl.formatMessage({
    id: 'admin.shell.settingsNav.channels',
    defaultMessage: 'Channels',
  })
  return `${events} · ${channels} ${intl.formatNumber(summary.channelCount)}`
}
