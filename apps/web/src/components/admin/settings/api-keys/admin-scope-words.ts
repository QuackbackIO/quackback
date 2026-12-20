/**
 * The API key access words on the admin's Developers pages: the domain picker
 * on the new workspace key page and the one-line access summary in the key
 * lists. The portal's own keys page has its words in its own area.
 */
import { defineMessage, defineMessages, type IntlShape } from 'react-intl'
import type { DomainAccessWords } from '@/components/domain-access-picker'
import {
  ACCESS_DOMAINS,
  domainAccessLevels,
  type AccessDomainId,
  type ApiKeyScope,
} from '@/lib/shared/api-key-scopes'

const scope = defineMessages({
  feedback: { id: 'admin.settings.developers.scope.feedback', defaultMessage: 'Feedback' },
  feedbackDescription: {
    id: 'admin.settings.developers.scope.feedbackDescription',
    defaultMessage: 'Posts, comments, boards, and roadmaps',
  },
  changelog: { id: 'admin.settings.developers.scope.changelog', defaultMessage: 'Changelog' },
  changelogDescription: {
    id: 'admin.settings.developers.scope.changelogDescription',
    defaultMessage: 'Changelog entries and releases',
  },
  article: { id: 'admin.settings.developers.scope.article', defaultMessage: 'Help Center' },
  articleDescription: {
    id: 'admin.settings.developers.scope.articleDescription',
    defaultMessage: 'Categories and articles',
  },
  chat: { id: 'admin.settings.developers.scope.chat', defaultMessage: 'Conversations' },
  chatDescription: {
    id: 'admin.settings.developers.scope.chatDescription',
    defaultMessage: 'Support inbox conversations and messages',
  },
  settings: { id: 'apiKeys.scopes.settings', defaultMessage: 'Settings' },
  settingsDescription: {
    id: 'apiKeys.scopes.settingsDescription',
    defaultMessage: 'Branding, Messenger, modules, office hours, and webhooks',
  },
  read: { id: 'apiKeys.scopes.read', defaultMessage: 'Read' },
  readWrite: { id: 'apiKeys.scopes.readWrite', defaultMessage: 'Read and write' },
  write: { id: 'admin.settings.developers.scope.write', defaultMessage: 'Write' },
  highImpact: { id: 'apiKeys.highImpact', defaultMessage: 'High impact' },
  billing: { id: 'admin.settings.developers.scope.billing', defaultMessage: 'Plan & billing' },
  summaryLegacy: {
    id: 'admin.settings.developers.scope.summaryLegacy',
    defaultMessage: 'Legacy key (standard scopes only)',
  },
  summaryAll: {
    id: 'admin.settings.developers.scope.summaryAll',
    defaultMessage: 'All standard scopes',
  },
  summaryNone: {
    id: 'admin.settings.developers.scope.summaryNone',
    defaultMessage: 'No API scopes',
  },
})

const chipName = defineMessage<{ domain: string; level: string }>({
  id: 'admin.settings.developers.scope.chipName',
  defaultMessage: '{domain}: {level}',
})

const summaryLevel = {
  read: defineMessage<{ domain: string }>({
    id: 'admin.settings.developers.scope.summaryRead',
    defaultMessage: '{domain} (read)',
  }),
  read_write: defineMessage<{ domain: string }>({
    id: 'admin.settings.developers.scope.summaryReadWrite',
    defaultMessage: '{domain} (read and write)',
  }),
  write: defineMessage<{ domain: string }>({
    id: 'admin.settings.developers.scope.summaryWrite',
    defaultMessage: '{domain} (write)',
  }),
} as const

/** Settings reads as its own phrase in the summary. */
const settingsSummary = defineMessages({
  read: { id: 'apiKeys.scopes.settingsReadSummary', defaultMessage: 'Settings (read)' },
  read_write: {
    id: 'apiKeys.scopes.settingsReadWriteSummary',
    defaultMessage: 'Settings (read and write)',
  },
})

const LABELS = {
  feedback: 'feedback',
  changelog: 'changelog',
  article: 'article',
  chat: 'chat',
  settings: 'settings',
} as const satisfies Record<AccessDomainId, keyof typeof scope>

const DESCRIPTIONS = {
  feedback: 'feedbackDescription',
  changelog: 'changelogDescription',
  article: 'articleDescription',
  chat: 'chatDescription',
  settings: 'settingsDescription',
} as const satisfies Record<AccessDomainId, keyof typeof scope>

/** The domain picker's words. */
export function adminScopeWords(intl: IntlShape): DomainAccessWords {
  return {
    label: (domain) => intl.formatMessage(scope[LABELS[domain]]),
    description: (domain) => intl.formatMessage(scope[DESCRIPTIONS[domain]]),
    read: intl.formatMessage(scope.read),
    readWrite: intl.formatMessage(scope.readWrite),
    write: intl.formatMessage(scope.write),
    chipName: (domain, level) => intl.formatMessage(chipName, { domain, level }),
    highImpact: intl.formatMessage(scope.highImpact),
  }
}

/** A key's access in one line. Null scopes are a key made before scopes. */
export function summarizeKeyAccess(
  intl: IntlShape,
  scopes: readonly ApiKeyScope[] | null | undefined
): string {
  if (scopes == null) return intl.formatMessage(scope.summaryLegacy)
  if (scopes.length === 0) return intl.formatMessage(scope.summaryNone)
  const levels = domainAccessLevels(scopes)
  const allOn = ACCESS_DOMAINS.every(
    (d) => levels[d.domain] === (d.kind === 'write_only' ? 'write' : 'read_write')
  )
  const billing = scopes.includes('write:billing')
    ? 'read_write'
    : scopes.includes('read:billing')
      ? 'read'
      : null
  const parts = allOn
    ? [intl.formatMessage(scope.summaryAll)]
    : ACCESS_DOMAINS.flatMap((d) => {
        const level = levels[d.domain]
        if (level === 'off') return []
        if (d.domain === 'settings' && level !== 'write') {
          return [intl.formatMessage(settingsSummary[level])]
        }
        const domain = intl.formatMessage(scope[LABELS[d.domain]])
        return [intl.formatMessage(summaryLevel[level], { domain })]
      })
  if (billing)
    parts.push(
      intl.formatMessage(summaryLevel[billing], { domain: intl.formatMessage(scope.billing) })
    )
  return parts.join(', ')
}
