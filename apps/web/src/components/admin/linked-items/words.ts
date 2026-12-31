import { type MessageDescriptor, type IntlShape } from 'react-intl'
import type { TrackerNoun } from '@/lib/shared/tracker-words'

export const words = {
  issue: { id: 'admin.shell.linkedItems.issue', defaultMessage: 'issue' },
  issues: { id: 'admin.shell.linkedItems.issues', defaultMessage: 'issues' },
  workItem: { id: 'admin.shell.linkedItems.workItem', defaultMessage: 'work item' },
  workItems: { id: 'admin.shell.linkedItems.workItems', defaultMessage: 'work items' },
  task: { id: 'admin.shell.linkedItems.task', defaultMessage: 'task' },
  tasks: { id: 'admin.shell.linkedItems.tasks', defaultMessage: 'tasks' },
  story: { id: 'admin.shell.linkedItems.story', defaultMessage: 'story' },
  stories: { id: 'admin.shell.linkedItems.stories', defaultMessage: 'stories' },
  page: { id: 'admin.shell.linkedItems.page', defaultMessage: 'page' },
  pages: { id: 'admin.shell.linkedItems.pages', defaultMessage: 'pages' },
  card: { id: 'admin.shell.linkedItems.card', defaultMessage: 'card' },
  cards: { id: 'admin.shell.linkedItems.cards', defaultMessage: 'cards' },
  item: { id: 'admin.shell.linkedItems.item', defaultMessage: 'item' },
  items: { id: 'admin.shell.linkedItems.items', defaultMessage: 'items' },
  heading: { id: 'admin.shell.linkedItems.heading', defaultMessage: 'Linked {items}' },
  button: { id: 'admin.shell.linkedItems.button', defaultMessage: 'Create or link {item}' },
  new: { id: 'admin.shell.linkedItems.new', defaultMessage: 'New {item}' },
  existing: { id: 'admin.shell.linkedItems.existing', defaultMessage: 'Existing {item}' },
  title: { id: 'admin.shell.linkedItems.title', defaultMessage: '{item} title' },
  create: { id: 'admin.shell.linkedItems.create', defaultMessage: 'Create {item}' },
  link: { id: 'admin.shell.linkedItems.link', defaultMessage: 'Link {item}' },
  search: { id: 'admin.shell.linkedItems.search', defaultMessage: 'Search {tracker} {items}' },
  empty: { id: 'admin.shell.linkedItems.empty', defaultMessage: 'No matching {items}' },
  hint: { id: 'admin.shell.linkedItems.hint', defaultMessage: 'Enter a title, key or URL' },
  unlinked: { id: 'admin.shell.linkedItems.unlinked', defaultMessage: 'Unlinked {key}' },
  unlink: { id: 'admin.shell.linkedItems.unlink', defaultMessage: 'Unlink {key}' },
  linked: { id: 'admin.shell.linkedItems.linked', defaultMessage: '{item} {key} linked' },
  created: {
    id: 'admin.shell.linkedItems.created',
    defaultMessage: '{item} {key} created and linked',
  },
  queued: { id: 'admin.shell.linkedItems.queued', defaultMessage: '{item} creation queued' },
  failed: { id: 'admin.shell.linkedItems.failed', defaultMessage: 'Could not update the link' },
  review: {
    id: 'admin.shell.linkedItems.review',
    defaultMessage: 'Check the integration’s sync history.',
  },
  choose: {
    id: 'admin.shell.linkedItems.choose',
    defaultMessage: 'Choose a destination in integration settings.',
  },
  automatic: {
    id: 'admin.shell.linkedItems.automatic',
    defaultMessage:
      'Create {item, select, issue {an issue} item {an item} other {a {item}}} automatically',
  },
  reviewDeleted: {
    id: 'admin.shell.linkedItems.reviewDeleted',
    defaultMessage: 'Review linked {items} in Sync history when a post is deleted.',
  },
  mapping: {
    id: 'admin.shell.linkedItems.mapping',
    defaultMessage: 'Map {item} states to ticket statuses.',
  },
} satisfies Record<string, MessageDescriptor>

const plural = {
  issue: 'issues',
  workItem: 'workItems',
  task: 'tasks',
  story: 'stories',
  page: 'pages',
  card: 'cards',
  item: 'items',
} as const
export function itemWords(intl: IntlShape, noun: TrackerNoun) {
  const item = intl.formatMessage(words[noun])
  const items = intl.formatMessage(words[plural[noun]])
  const capital = item.charAt(0).toLocaleUpperCase(intl.locale) + item.slice(1)
  return { item, items, capital }
}
