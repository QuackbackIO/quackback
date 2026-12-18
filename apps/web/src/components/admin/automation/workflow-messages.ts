import type { MessageDescriptor } from 'react-intl'

export const workflowMessages = {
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
    defaultMessage: 'Route customer messages by keyword when no team is assigned.',
  },
  issueBenefit: {
    id: 'admin.automation.templates.routeByIssueType.benefit',
    defaultMessage: 'Send each issue to a team after Quackback AI hands it off.',
  },
} satisfies Record<string, MessageDescriptor>
