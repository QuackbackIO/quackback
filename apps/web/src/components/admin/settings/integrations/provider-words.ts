/**
 * Words the providers' settings panels share: the switches, pickers and
 * event lists most panels show. A provider's own sentences live beside its
 * panel; a provider's name is a value here, never a translated word.
 */
import { type IntlShape, type MessageDescriptor } from 'react-intl'
import type { EventConfig } from './shared/notification-channel-router'
import { trackerNoun } from '@/lib/shared/tracker-words'
import { itemWords, words } from '@/components/admin/linked-items/words'

export function automaticCreationLabel(intl: IntlShape, integrationType: string) {
  const { item } = itemWords(intl, trackerNoun(integrationType))
  return intl.formatMessage(words.automatic, { item })
}

export const PROVIDER_WORDS = {
  integrationEnabled: {
    id: 'admin.integrationProviders.common.integrationEnabled',
    defaultMessage: 'Integration enabled',
  },
  notificationsEnabled: {
    id: 'admin.integrationProviders.common.notificationsEnabled',
    defaultMessage: 'Notifications enabled',
  },
  webhookEnabled: {
    id: 'admin.integrationProviders.common.webhookEnabled',
    defaultMessage: 'Webhook enabled',
  },
  refresh: { id: 'admin.integrationProviders.common.refresh', defaultMessage: 'Refresh' },
  saving: { id: 'admin.integrationProviders.common.saving', defaultMessage: 'Saving…' },
  saveFailed: {
    id: 'admin.integrationProviders.common.saveFailed',
    defaultMessage: 'Failed to save changes',
  },
  events: { id: 'admin.integrationProviders.common.events', defaultMessage: 'Events' },
  save: { id: 'admin.integrationProviders.common.save', defaultMessage: 'Save' },
  connect: { id: 'admin.integrationProviders.common.connect', defaultMessage: 'Connect' },
  connecting: {
    id: 'admin.integrationProviders.common.connecting',
    defaultMessage: 'Connecting…',
  },
  disconnect: { id: 'admin.integrationProviders.common.disconnect', defaultMessage: 'Disconnect' },
  disconnecting: {
    id: 'admin.integrationProviders.common.disconnecting',
    defaultMessage: 'Disconnecting…',
  },
  disconnectTitle: {
    id: 'admin.integrationProviders.common.disconnectTitle',
    defaultMessage: 'Disconnect {name}?',
  },
  optional: { id: 'admin.integrationProviders.common.optional', defaultMessage: '(optional)' },
  project: { id: 'admin.integrationProviders.common.project', defaultMessage: 'Project' },
  team: { id: 'admin.integrationProviders.common.team', defaultMessage: 'Team' },
  channel: { id: 'admin.integrationProviders.common.channel', defaultMessage: 'Channel' },
  issueType: { id: 'admin.integrationProviders.common.issueType', defaultMessage: 'Issue type' },
  loadingProjects: {
    id: 'admin.integrationProviders.common.loadingProjects',
    defaultMessage: 'Loading projects…',
  },
  loadingTeams: {
    id: 'admin.integrationProviders.common.loadingTeams',
    defaultMessage: 'Loading teams…',
  },
  loadingChannels: {
    id: 'admin.integrationProviders.common.loadingChannels',
    defaultMessage: 'Loading channels…',
  },
  loadingBoards: {
    id: 'admin.integrationProviders.common.loadingBoards',
    defaultMessage: 'Loading boards…',
  },
  loadingIssueTypes: {
    id: 'admin.integrationProviders.common.loadingIssueTypes',
    defaultMessage: 'Loading issue types…',
  },
  selectProject: {
    id: 'admin.integrationProviders.common.selectProject',
    defaultMessage: 'Select a project',
  },
  selectProjectFirst: {
    id: 'admin.integrationProviders.common.selectProjectFirst',
    defaultMessage: 'Select a project first',
  },
  selectTeam: {
    id: 'admin.integrationProviders.common.selectTeam',
    defaultMessage: 'Select a team',
  },
  selectTeamFirst: {
    id: 'admin.integrationProviders.common.selectTeamFirst',
    defaultMessage: 'Select a team first',
  },
  selectChannel: {
    id: 'admin.integrationProviders.common.selectChannel',
    defaultMessage: 'Select a channel',
  },
  selectBoard: {
    id: 'admin.integrationProviders.common.selectBoard',
    defaultMessage: 'Select a board',
  },
  selectBoardFirst: {
    id: 'admin.integrationProviders.common.selectBoardFirst',
    defaultMessage: 'Select a board first',
  },
  selectIssueType: {
    id: 'admin.integrationProviders.common.selectIssueType',
    defaultMessage: 'Select an issue type',
  },
  projectsFailed: {
    id: 'admin.integrationProviders.common.projectsFailed',
    defaultMessage: 'Failed to load projects. Please try again.',
  },
  teamsFailed: {
    id: 'admin.integrationProviders.common.teamsFailed',
    defaultMessage: 'Failed to load teams. Please try again.',
  },
  channelsFailed: {
    id: 'admin.integrationProviders.common.channelsFailed',
    defaultMessage: 'Failed to load channels. Please try again.',
  },
  boardsFailed: {
    id: 'admin.integrationProviders.common.boardsFailed',
    defaultMessage: 'Failed to load boards. Please try again.',
  },
  issueTypesFailed: {
    id: 'admin.integrationProviders.common.issueTypesFailed',
    defaultMessage: 'Failed to load issue types. Please try again.',
  },
  pauseTaskSyncing: {
    id: 'admin.integrationProviders.common.pauseTaskSyncing',
    defaultMessage: 'Turn off to pause all {name} task syncing',
  },
  pauseIssueSyncing: {
    id: 'admin.integrationProviders.common.pauseIssueSyncing',
    defaultMessage: 'Turn off to pause all {name} issue syncing',
  },
  pauseSynchronization: {
    id: 'admin.integrationProviders.common.pauseSynchronization',
    defaultMessage: 'Turn off to pause all {name} synchronization',
  },
  pauseNotifications: {
    id: 'admin.integrationProviders.common.pauseNotifications',
    defaultMessage: 'Turn off to pause all {name} notifications',
  },
  pauseWebhookNotifications: {
    id: 'admin.integrationProviders.common.pauseWebhookNotifications',
    defaultMessage: 'Turn off to pause all {name} webhook notifications',
  },
  chooseTaskEvents: {
    id: 'admin.integrationProviders.common.chooseTaskEvents',
    defaultMessage: 'Choose which events trigger task creation',
  },
  chooseIssueEvents: {
    id: 'admin.integrationProviders.common.chooseIssueEvents',
    defaultMessage: 'Choose which events trigger issue creation',
  },
  chooseNotificationEvents: {
    id: 'admin.integrationProviders.common.chooseNotificationEvents',
    defaultMessage: 'Choose which events trigger notifications',
  },
  chooseProviderEvents: {
    id: 'admin.integrationProviders.common.chooseProviderEvents',
    defaultMessage: 'Choose which events trigger {name} actions',
  },
  routeEvents: {
    id: 'admin.integrationProviders.common.routeEvents',
    defaultMessage: 'Choose which events reach each {name} channel',
  },
  notificationRouting: {
    id: 'admin.integrationProviders.common.notificationRouting',
    defaultMessage: 'Notification routing',
  },
  createTaskEvent: {
    id: 'admin.integrationProviders.common.createTaskEvent',
    defaultMessage: 'Create task from new feedback',
  },
  createIssueEvent: {
    id: 'admin.integrationProviders.common.createIssueEvent',
    defaultMessage: 'Create issue from new feedback',
  },
} satisfies Record<string, MessageDescriptor>

/** A provider event a panel lists, worded by descriptors. */
export interface EventWords {
  id: EventConfig['id']
  label: MessageDescriptor
  description: MessageDescriptor
}

const FEEDBACK = {
  createdLabel: {
    id: 'admin.integrationProviders.event.feedbackCreated',
    defaultMessage: 'New feedback submitted',
  },
  createdDescription: {
    id: 'admin.integrationProviders.event.feedbackCreatedDescription',
    defaultMessage: 'When a user submits new feedback',
  },
  statusLabel: {
    id: 'admin.integrationProviders.event.feedbackStatus',
    defaultMessage: 'Feedback status changed',
  },
  statusDescription: {
    id: 'admin.integrationProviders.event.feedbackStatusDescription',
    defaultMessage: 'When the status of a feedback post is updated',
  },
  commentLabel: {
    id: 'admin.integrationProviders.event.feedbackComment',
    defaultMessage: 'New comment on feedback',
  },
  commentDescription: {
    id: 'admin.integrationProviders.event.feedbackCommentDescription',
    defaultMessage: 'When someone comments on a feedback post',
  },
} satisfies Record<string, MessageDescriptor>

/** "New feedback submitted", for a panel that words what it does with it. */
export const FEEDBACK_CREATED_LABEL = FEEDBACK.createdLabel

/** The feedback events a webhook or notification panel lists. */
export const FEEDBACK_EVENTS: EventWords[] = [
  { id: 'post.created', label: FEEDBACK.createdLabel, description: FEEDBACK.createdDescription },
  {
    id: 'post.status_changed',
    label: FEEDBACK.statusLabel,
    description: FEEDBACK.statusDescription,
  },
  { id: 'comment.created', label: FEEDBACK.commentLabel, description: FEEDBACK.commentDescription },
]

const ROUTED = {
  postLabel: { id: 'admin.integrationProviders.event.post', defaultMessage: 'New post submitted' },
  postShort: { id: 'admin.integrationProviders.event.postShort', defaultMessage: 'New post' },
  postDescription: {
    id: 'admin.integrationProviders.event.postDescription',
    defaultMessage: 'When someone submits a new post',
  },
  statusLabel: {
    id: 'admin.integrationProviders.event.status',
    defaultMessage: 'Post status changed',
  },
  statusShort: { id: 'admin.integrationProviders.event.statusShort', defaultMessage: 'Status' },
  statusDescription: {
    id: 'admin.integrationProviders.event.statusDescription',
    defaultMessage: "When a post's status is updated",
  },
  commentLabel: {
    id: 'admin.integrationProviders.event.comment',
    defaultMessage: 'New comment posted',
  },
  commentShort: { id: 'admin.integrationProviders.event.commentShort', defaultMessage: 'Comment' },
  commentDescription: {
    id: 'admin.integrationProviders.event.commentDescription',
    defaultMessage: 'When someone comments on a post',
  },
  changelogLabel: {
    id: 'admin.integrationProviders.event.changelog',
    defaultMessage: 'Changelog published',
  },
  changelogShort: {
    id: 'admin.integrationProviders.event.changelogShort',
    defaultMessage: 'Published',
  },
  changelogDescription: {
    id: 'admin.integrationProviders.event.changelogDescription',
    defaultMessage: 'When a changelog entry is published',
  },
  conversationLabel: {
    id: 'admin.integrationProviders.event.conversation',
    defaultMessage: 'New conversation',
  },
  conversationShort: {
    id: 'admin.integrationProviders.event.conversationShort',
    defaultMessage: 'New chat',
  },
  conversationDescription: {
    id: 'admin.integrationProviders.event.conversationDescription',
    defaultMessage: 'When a customer starts a conversation. Quotes their first message.',
  },
  messageLabel: {
    id: 'admin.integrationProviders.event.message',
    defaultMessage: 'Customer message',
  },
  messageShort: { id: 'admin.integrationProviders.event.messageShort', defaultMessage: 'Message' },
  messageDescription: {
    id: 'admin.integrationProviders.event.messageDescription',
    defaultMessage:
      'When a customer sends a message. Skipped while their assigned teammate is online.',
  },
  feedbackGroup: {
    id: 'admin.integrationProviders.event.groupFeedback',
    defaultMessage: 'Feedback',
  },
  changelogGroup: {
    id: 'admin.integrationProviders.event.groupChangelog',
    defaultMessage: 'Changelog',
  },
  supportGroup: { id: 'admin.integrationProviders.event.groupSupport', defaultMessage: 'Support' },
} satisfies Record<string, MessageDescriptor>

type RoutedEvent = 'post' | 'status' | 'comment' | 'changelog' | 'conversation' | 'message'

const ROUTED_EVENT: Record<RoutedEvent, { id: EventConfig['id']; group: MessageDescriptor }> = {
  post: { id: 'post.created', group: ROUTED.feedbackGroup },
  status: { id: 'post.status_changed', group: ROUTED.feedbackGroup },
  comment: { id: 'comment.created', group: ROUTED.feedbackGroup },
  changelog: { id: 'changelog.published', group: ROUTED.changelogGroup },
  conversation: { id: 'conversation.created', group: ROUTED.supportGroup },
  message: { id: 'message.created', group: ROUTED.supportGroup },
}

/**
 * The events a channel router lists, in the teammate's language, in the
 * order given.
 */
export function routedEvents(intl: IntlShape, events: RoutedEvent[]): EventConfig[] {
  return events.map((event) => ({
    id: ROUTED_EVENT[event].id,
    label: intl.formatMessage(ROUTED[`${event}Label`]),
    shortLabel: intl.formatMessage(ROUTED[`${event}Short`]),
    description: intl.formatMessage(ROUTED[`${event}Description`]),
    group: intl.formatMessage(ROUTED_EVENT[event].group),
  }))
}
