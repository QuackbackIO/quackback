import { describe, it, expect } from 'vitest'
import { SUPPORTED_LOCALES, DEFAULT_LOCALE } from '@/lib/shared/i18n'
import { icuArgumentNames } from './icu-arguments'

// Derive the catalog registry from the JSON files on disk rather than a
// hand-maintained import list — adding a locale is then just dropping its
// `xx.json` next to en.json and adding it to SUPPORTED_LOCALES, with no edit
// here. The `*.json` glob stays one level deep, so it never picks up the
// compiled output. (Eager import is fine: this is test-only and never reaches
// the app bundle, where `loadMessages` keeps catalogs lazily code-split.)
const modules = import.meta.glob('../*.json', { eager: true, import: 'default' })
const catalogs: Record<string, Record<string, string>> = Object.fromEntries(
  Object.entries(modules).map(([path, catalog]) => [
    /([^/]+)\.json$/.exec(path)?.[1] ?? path,
    catalog as Record<string, string>,
  ])
)

const en = catalogs[DEFAULT_LOCALE]
const enKeys = Object.keys(en)
const enKeySet = new Set(enKeys)
const localesToCheck = SUPPORTED_LOCALES.filter((l) => l !== DEFAULT_LOCALE)

// The ICU argument names in a message, including those inside a plural's
// branches; branch keywords, a branch's own words and `#` are not arguments.
const icuArgNames = (message: string) => icuArgumentNames(message)

// English strings a locale legitimately keeps as-is: cognates ("Status" in
// German), loanwords the catalog uses on purpose ("Roadmap" in pt-br) and
// example emails. Anything else identical to English is a string someone
// copied over to satisfy the key-parity check and never translated, which
// renders English to that locale's users. Only add a string here when a native
// UI really would show the English word.
const SAME_AS_ENGLISH_EVERYWHERE = [
  'AI',
  'Copilot',
  'PDF',
  'Word',
  'Quackback AI',
  'jane@example.com',
  'you@example.com',
  'name@company.com',
  'GitHub',
  'Copilot.',
  'Quackback AI.',
  'YouTube',
  'URL',
  'HTTP(S)',
  '{ms} ms',
  'DNS',
  'HTML',
  'Markdown',
]
const SAME_AS_ENGLISH: Record<string, readonly string[]> = {
  th: ['Heartbeat', 'Ping URL', 'Webhook URL'],
  de: [
    'Webhooks',
    'Training',
    'Websites',
    'Badges',
    'Chat',
    '{name} (Team)',
    '(optional)',
    'Optional',
    'Admin',
    'Agent',
    'Agents',
    'Audio',
    'Avatar',
    'Board',
    'Board:',
    'Boards',
    'Code',
    'Connectors',
    'Details',
    'Domains',
    'Feedback',
    'Feedback & Roadmaps',
    'Feedback.',
    'Labs',
    'Lead',
    'Logo',
    'Messenger',
    'Moderation',
    'Name',
    'Name (optional)',
    'Performance',
    'Person',
    'Portal',
    'Powered by {brand}',
    'Roadmap',
    'Roadmap.',
    'Roadmaps',
    'Routing',
    'Segment',
    'Segment:',
    'Skills',
    'Start',
    'Status',
    'Status.',
    'Status:',
    'Support',
    'Support.',
    'System',
    'Tag',
    'Tag:',
    'Tags',
    'Tags:',
    'Team',
    'Test',
    'Text',
    'Ticket',
    'Tickets',
    'Top',
    'Updates',
    'Video',
    'Widget',
    'Workflows',
    'Workspace',
    'Workspaces',
    'Zoom',
    'Heartbeat',
    'Monitor',
    'Timeout',
    '{count} s',
    'Host',
    'Port',
  ],
  fr: [
    'Segments',
    'Question',
    'Badges',
    'Accent',
    'Actions',
    'Admin',
    'Agent',
    'Agents',
    'Archive',
    'Article',
    'Articles',
    'Assistant',
    'Audience',
    'Audio',
    'Avatar',
    'Code',
    'Conversation',
    'Conversations',
    'Date',
    'Document',
    'Documentation',
    'Documents',
    'Feedback',
    'Image',
    'Labs',
    'Logo',
    'Macros',
    'Maintenance',
    'Message...',
    'Messages',
    'Modules',
    'Notifications',
    'Page {number}',
    'Pages',
    'Performance',
    'Public',
    'Segment',
    'Source',
    'Sources',
    'Support',
    'Support.',
    'Tag',
    'Tags',
    'Test',
    'Ticket',
    'Tickets',
    'Type',
    'Votes',
    'Widget',
    'Workflows',
    'Zoom',
    'via {workflowName}',
    '{count, plural, one {# article} other {# articles}}',
    '{count, plural, one {# collection} other {# collections}}',
    '{count, plural, one {# page} other {# pages}}',
    '{count, plural, one {# vote} other {# votes}}',
    '{count}+ votes',
    'Description',
    'Heartbeat',
    'Incidents',
    'Segments',
    'minutes',
    '{count} h',
    '{count} min',
    '{count} s',
    'Port',
  ],
  es: [
    'Chat',
    'Audio',
    'Color {color}',
    'Error',
    'Avatar',
    'ETA',
    'Feedback',
    'General',
    'Ideas',
    'Labs',
    'Lead',
    'Macros',
    'No',
    'Personal',
    'Portal',
    'Roadmap',
    'Roadmaps',
    'Ticket',
    'Tickets',
    'Top',
    'Video',
    'Widget',
    'Zoom',
    'Heartbeat',
    'Monitor',
    '{count} d',
    '{count} h',
    '{count} min',
    '{count} s',
    'Host',
  ],
  ar: [],
  ru: ['Heartbeat'],
  'pt-br': [
    'Chat',
    'Admin',
    'Avatar',
    'Changelog',
    'Changelog.',
    'Feedback',
    'Feedback.',
    'Lead',
    'Logo',
    'Macros',
    'Portal',
    'Post',
    'Post: {title}',
    'Posts',
    'Roadmap',
    'Roadmaps',
    'Status',
    'Status.',
    'Status:',
    'Tag',
    'Tag:',
    'Tags',
    'Tags:',
    'Ticket',
    'Tickets',
    'Widget',
    'Workflows',
    'Workspace',
    'Workspaces',
    'Zoom',
    'via {workflowName}',
    '{count, plural, one {# post} other {# posts}}',
    'Heartbeat',
    'Monitor',
    '{count} d',
    '{count} h',
    '{count} min',
    '{count} s',
    'Host',
  ],
  'zh-cn': ['Ping URL'],
  'zh-tw': ['Ping URL'],
  nl: [
    'Single sign-on',
    'Webhooks',
    'Training',
    'Websites',
    'Badges',
    'Chat',
    'webhooks',
    'workflows',
    '{name} (Team)',
    'Incident: {title}',
    'Accent',
    'Account',
    'Agent',
    'Agents',
    'Audio',
    'Avatar',
    'Changelog',
    'Changelog.',
    'Code',
    'Details',
    'Document',
    'Feedback',
    'Feedback.',
    'Filters',
    'Help',
    'Home',
    'Labs',
    'Later',
    'Later: {items}',
    'Lead',
    'Logo',
    'Messenger',
    'Modules',
    'Monitoring',
    'Open',
    'Post',
    'Post: {title}',
    'Posts',
    'Roadmap',
    'Roadmap.',
    'Roadmaps',
    'Segment',
    'Segment:',
    'Spreadsheet',
    'Start',
    'Status',
    'Status.',
    'Status:',
    'Support',
    'Support.',
    'Tag',
    'Tag:',
    'Tags',
    'Tags:',
    'Team',
    'Test',
    'Ticket',
    'Tickets',
    'Top',
    'Type',
    'Updates',
    'Video',
    'Warm',
    'Widget',
    'Workflows',
    'Zoom',
    'single sign-on',
    'via {workflowName}',
    '{count, plural, one {# post} other {# posts}}',
    '{pct}% uptime',
    // The language's own name in Dutch.
    'Thai',
    'Headers',
    'Heartbeat',
    'Monitor',
    'Monitors',
    '{count, plural, one {# header} other {# headers}}',
    '{count, plural, one {# monitor} other {# monitors}}',
    '{count} d',
    '{count} min',
    '{count} s',
    'Host',
  ],
  pl: [
    'Agent',
    'Audio',
    'Labs',
    'Lead',
    'Logo',
    'Messenger',
    'Portal',
    'Segment',
    'Segment:',
    'Start',
    'Status',
    'Status.',
    'Status:',
    'System',
    'Tag',
    'Tag:',
    'Test',
    'Widget',
    'Heartbeat',
    'Monitor',
    '{count} d',
    '{count} min',
    '{count} s',
    'Host',
    'Port',
  ],
  // Messenger is the product's name for the chat surface; the catalog keeps it
  // in Latin script in running text too.
  uk: ['Messenger', 'Heartbeat'],
}

// A message with nothing to translate once its placeholders are removed, such
// as `{from} → {to}`.
function hasTranslatableText(message: string): boolean {
  return /[A-Za-z]{2,}/.test(message.replace(/\{[^{}]*\}/g, ''))
}

describe('locale catalogs', () => {
  // Catches both a supported locale with no file AND an orphan `xx.json` that
  // was never wired into SUPPORTED_LOCALES (so it would never load at runtime).
  it('has exactly one catalog file per supported locale', () => {
    expect(new Set(Object.keys(catalogs))).toEqual(new Set(SUPPORTED_LOCALES))
  })

  // A key present in en.json but absent from a locale falls back to the English
  // defaultMessage at runtime, surfacing untranslated strings to the user.
  it.each(localesToCheck)('%s defines every key present in en.json', (locale) => {
    const localeKeys = new Set(Object.keys(catalogs[locale]))
    const missing = enKeys.filter((key) => !localeKeys.has(key))
    expect(missing, `${locale}.json is missing ${missing.length} key(s)`).toEqual([])
  })

  // Extra keys are dead weight (and usually a sign a key was renamed in en.json
  // without updating the locale), so keep every catalog in lockstep with en.
  it.each(localesToCheck)('%s defines no keys absent from en.json', (locale) => {
    const extra = Object.keys(catalogs[locale]).filter((key) => !enKeySet.has(key))
    expect(extra, `${locale}.json has ${extra.length} stale key(s)`).toEqual([])
  })

  // A translation that drops, renames, or invents an ICU placeholder either
  // renders a literal `{name}` to the user or throws when react-intl formats
  // the message. Every locale must use exactly the placeholders en.json does.
  it.each(localesToCheck)('%s preserves every ICU placeholder from en.json', (locale) => {
    const catalog = catalogs[locale]
    const mismatches = enKeys
      .filter((key) => key in catalog)
      .map((key) => ({
        key,
        en: [...icuArgNames(en[key])].sort(),
        locale: [...icuArgNames(catalog[key])].sort(),
      }))
      .filter(({ en: a, locale: b }) => a.length !== b.length || a.some((n, i) => n !== b[i]))
    expect(mismatches, `${locale}.json has ${mismatches.length} placeholder mismatch(es)`).toEqual(
      []
    )
  })

  // react-intl treats an empty message as missing and renders the English
  // defaultMessage, so an empty value is as untranslated as a missing key.
  it.each(localesToCheck)('%s has no empty messages', (locale) => {
    const empty = enKeys.filter((key) => key in catalogs[locale] && !catalogs[locale][key].trim())
    expect(empty, `${locale}.json has ${empty.length} empty message(s)`).toEqual([])
  })

  it.each(localesToCheck)('%s translates every message', (locale) => {
    const allowed = new Set([...SAME_AS_ENGLISH_EVERYWHERE, ...(SAME_AS_ENGLISH[locale] ?? [])])
    const untranslated = enKeys.filter(
      (key) =>
        catalogs[locale][key] === en[key] && hasTranslatableText(en[key]) && !allowed.has(en[key])
    )
    expect(
      untranslated,
      `${locale}.json has ${untranslated.length} message(s) identical to English. Translate them, ` +
        `or add the English string to SAME_AS_ENGLISH if ${locale} genuinely uses it as-is.`
    ).toEqual([])
  })
})
