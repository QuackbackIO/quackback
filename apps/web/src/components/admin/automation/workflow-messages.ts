import type { MessageDescriptor } from 'react-intl'

export const workflowMessages = {
  notifyAssignee: {
    id: 'admin.automation.graph.notifyAssignee',
    defaultMessage: 'Assignee, else the team',
  },
  chooseDate: { id: 'admin.automation.graph.chooseDate', defaultMessage: 'Choose a date field' },
  tomorrow: { id: 'admin.automation.templates.tomorrow', defaultMessage: 'Due tomorrow' },
  overdue: { id: 'admin.automation.templates.overdue', defaultMessage: 'Overdue' },
  all: { id: 'admin.automation.workflows.editor.all', defaultMessage: 'All' },
  newName: { id: 'admin.automation.workflows.editor.newName', defaultMessage: 'Untitled workflow' },
  setLive: { id: 'admin.automation.workflows.setLive', defaultMessage: 'Set live' },
  pause: { id: 'admin.automation.workflows.pause', defaultMessage: 'Pause' },
  publish: { id: 'admin.automation.workflows.editor.publish', defaultMessage: 'Publish changes' },
  confirmPublish: {
    id: 'admin.automation.workflows.editor.confirmPublish',
    defaultMessage: 'Publish these changes?',
  },
  publishHint: {
    id: 'admin.automation.workflows.editor.publishHint',
    defaultMessage:
      'New runs will use these changes immediately. Runs in progress keep their current version.',
  },
  confirmPause: {
    id: 'admin.automation.workflows.editor.confirmPause',
    defaultMessage: 'Pause this workflow?',
  },
  pauseHint: {
    id: 'admin.automation.workflows.editor.pauseHint',
    defaultMessage:
      'No new runs will start. Waiting runs will stop if they try to resume while the workflow is paused.',
  },
  confirmLive: {
    id: 'admin.automation.workflows.editor.confirmLive',
    defaultMessage: 'Set this workflow live?',
  },
  liveHint: {
    id: 'admin.automation.workflows.editor.liveHint',
    defaultMessage: 'New matches can start this workflow immediately.',
  },
  otherwise: { id: 'admin.automation.workflows.editor.otherwise', defaultMessage: 'Otherwise' },
  configure: {
    id: 'admin.automation.workflows.editor.configure',
    defaultMessage: 'Choose a condition',
  },
  triggerTitle: {
    id: 'admin.automation.workflows.editor.triggerTitle',
    defaultMessage: 'What starts this workflow?',
  },
  moreTriggers: {
    id: 'admin.automation.workflows.editor.moreTriggers',
    defaultMessage: 'More triggers',
  },
  previewWhen: { id: 'admin.automation.templates.when', defaultMessage: 'When' },
  previewThen: { id: 'admin.automation.templates.then', defaultMessage: 'Then' },
  previewNext: {
    id: 'admin.automation.templates.previewNext',
    defaultMessage: 'What happens next',
  },
  previewTry: {
    id: 'admin.automation.templates.previewTry',
    defaultMessage: 'Choose a reply to see the next step.',
  },
  emptyEmail: {
    id: 'admin.automation.templates.emptyEmail',
    defaultMessage: 'If the email address is missing',
  },
  replyTime: { id: 'admin.automation.templates.replyTime', defaultMessage: 'Expected reply time' },
  previewBack: {
    id: 'admin.automation.templates.previewBack',
    defaultMessage: 'Back to templates',
  },
  previewCreate: { id: 'admin.automation.templates.previewCreate', defaultMessage: 'Create draft' },
  previewNote: {
    id: 'admin.automation.templates.previewNote',
    defaultMessage: 'Nothing runs until you set it live.',
  },
  previewSetup: { id: 'admin.automation.templates.previewSetup', defaultMessage: 'What to set up' },
  previewMessage: {
    id: 'admin.automation.templates.previewMessage',
    defaultMessage: 'Message in the draft',
  },
  previewAgent: {
    id: 'admin.automation.templates.previewAgent',
    defaultMessage: 'Turn on the AI Agent for AI replies and handoffs.',
  },
  clear: { id: 'admin.automation.templates.clear', defaultMessage: 'Clear filters' },
  pickTemplate: {
    id: 'admin.automation.workflows.editor.pickTemplate',
    defaultMessage: 'Choose a template',
  },
  scratch: {
    id: 'admin.automation.workflows.editor.scratch',
    defaultMessage: 'Start from scratch',
  },
  findTemplate: {
    id: 'admin.automation.workflows.editor.findTemplate',
    defaultMessage: 'Find a template…',
  },
  empty: { id: 'admin.automation.workflows.editor.empty', defaultMessage: 'No templates found' },
  runs: { id: 'admin.automation.workflows.editor.runs', defaultMessage: 'Runs · 7 days' },
  edited: { id: 'admin.automation.workflows.editor.edited', defaultMessage: 'Edited' },
  helpNew: {
    id: 'admin.automation.workflows.editor.helpNew',
    defaultMessage: 'When a customer starts a conversation',
  },
  helpMessage: {
    id: 'admin.automation.workflows.editor.helpMessage',
    defaultMessage: 'On each new message',
  },
  helpAI: {
    id: 'admin.automation.workflows.editor.helpAI',
    defaultMessage: 'When the AI agent hands over to your team',
  },
  helpQuiet: {
    id: 'admin.automation.workflows.editor.helpQuiet',
    defaultMessage: 'When a customer stops replying',
  },
  helpSla: {
    id: 'admin.automation.workflows.editor.helpSla',
    defaultMessage: 'Before a response deadline',
  },
  helpTicket: {
    id: 'admin.automation.workflows.editor.helpTicket',
    defaultMessage: 'When a ticket is opened',
  },
  routeHint: {
    id: 'admin.automation.workflows.editor.routeHint',
    defaultMessage: 'Automate routing, replies and follow-ups in your inbox.',
  },
  filter: { id: 'admin.automation.workflows.editor.filter', defaultMessage: 'Filter' },
  templateHint: {
    id: 'admin.automation.workflows.editor.templateHint',
    defaultMessage: 'Start with a routing rule or a follow-up.',
  },
  triggerShort: {
    id: 'admin.automation.workflows.editor.triggerShort',
    defaultMessage: 'Customer went quiet',
  },
  triggerAI: { id: 'admin.automation.workflows.editor.triggerAI', defaultMessage: 'AI handoff' },
  triggerSLA: {
    id: 'admin.automation.workflows.editor.triggerSLA',
    defaultMessage: 'SLA nearly due',
  },
  workflowTemplate: {
    id: 'admin.automation.workflows.editor.workflowTemplate',
    defaultMessage: 'Workflow templates',
  },
  resolve: { id: 'admin.automation.workflows.editor.resolve', defaultMessage: 'Finish setup' },
  byChannel: {
    id: 'admin.automation.workflows.editor.byChannel',
    defaultMessage: 'Route by channel',
  },
  channelBenefit: {
    id: 'admin.automation.workflows.editor.channelBenefit',
    defaultMessage: 'Send email, Messenger and other conversations to different teams.',
  },
  keywordBenefit: {
    id: 'admin.automation.templates.routeByKeywords.benefit',
    defaultMessage: 'Match words in customer messages when no team is assigned.',
  },
  issueBenefit: {
    id: 'admin.automation.templates.routeByIssueType.benefit',
    defaultMessage: 'Route chats the AI Agent hands off by topic.',
  },
} satisfies Record<string, MessageDescriptor>

export const WORKFLOW_SKIPS = {
  'notification_skipped:limit': {
    id: 'admin.automation.runs.event.notificationLimit',
    defaultMessage: 'Notification limit reached',
  },
  'notification_skipped:empty': {
    id: 'admin.automation.runs.event.notificationEmpty',
    defaultMessage: 'No notifications sent',
  },
  'ticket_skipped:wrong_type': {
    id: 'admin.automation.runs.event.wrongTicketType',
    defaultMessage: 'Different ticket type',
  },
  'field_skipped:empty': {
    id: 'admin.automation.runs.event.emptyField',
    defaultMessage: 'Source field is empty',
  },
  'ticket_skipped:no_ticket': {
    id: 'admin.automation.runs.event.noTicket',
    defaultMessage: 'Skipped: this conversation has no ticket',
  },
  'ticket_skipped:no_conversation': {
    id: 'admin.automation.runs.event.noConversation',
    defaultMessage: 'Skipped: this ticket has no conversation',
  },
  'assignment_skipped:missing_agent': {
    id: 'admin.automation.runs.event.missingAgent',
    defaultMessage: 'Skipped: this teammate is no longer here',
  },
  'assignment_skipped:missing_team': {
    id: 'admin.automation.runs.event.missingTeam',
    defaultMessage: 'Skipped: this team no longer exists',
  },
  'status_skipped:already_posted': {
    id: 'admin.automation.runs.event.alreadyPosted',
    defaultMessage: 'Skipped: this update was already posted',
  },
} as const
