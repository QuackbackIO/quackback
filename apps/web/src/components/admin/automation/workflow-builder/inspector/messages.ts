import type { MessageDescriptor } from 'react-intl'

// The condition, trigger, branch and action editors' own words.

export const RULE_MESSAGES = {
  advancedFallback: {
    id: 'admin.automation.builder.rules.advancedFallback',
    defaultMessage:
      "This condition nests groups the visual editor can't show. Use JSON mode to change it.",
  },
  or: { id: 'admin.automation.builder.rules.or', defaultMessage: 'OR' },
  addGroup: { id: 'admin.automation.builder.rules.addGroup', defaultMessage: 'Add group (OR)' },
  all: { id: 'admin.automation.builder.rules.all', defaultMessage: 'all' },
  any: { id: 'admin.automation.builder.rules.any', defaultMessage: 'any' },
  ofTheseMatch: {
    id: 'admin.automation.builder.rules.ofTheseMatch',
    defaultMessage: 'of these match',
  },
  removeGroup: { id: 'admin.automation.builder.rules.removeGroup', defaultMessage: 'Remove group' },
  emptyGroup: {
    id: 'admin.automation.builder.rules.emptyGroup',
    defaultMessage: "No rules in this group. It's ignored until you add one.",
  },
  noRules: {
    id: 'admin.automation.builder.rules.noRules',
    defaultMessage: 'No rules yet, so everything matches.',
  },
  addRule: { id: 'admin.automation.builder.rules.addRule', defaultMessage: 'Add rule' },
  conversationAttribute: {
    id: 'admin.automation.builder.rules.conversationAttribute',
    defaultMessage: 'Conversation attribute',
  },
  userAttribute: {
    id: 'admin.automation.builder.rules.userAttribute',
    defaultMessage: 'User attribute',
  },
  companyAttribute: {
    id: 'admin.automation.builder.rules.companyAttribute',
    defaultMessage: 'Company attribute',
  },
  removeRule: { id: 'admin.automation.builder.rules.removeRule', defaultMessage: 'Remove rule' },
  choose: { id: 'admin.automation.builder.rules.choose', defaultMessage: 'Choose…' },
  yes: { id: 'admin.automation.builder.rules.yes', defaultMessage: 'Yes' },
  no: { id: 'admin.automation.builder.rules.no', defaultMessage: 'No' },
  value: { id: 'admin.automation.builder.rules.value', defaultMessage: 'Value' },
} satisfies Record<string, MessageDescriptor>

export const TRIGGER_EDITOR_MESSAGES = {
  whenThisHappens: {
    id: 'admin.automation.builder.trigger.whenThisHappens',
    defaultMessage: 'When this happens',
  },
  silenceThreshold: {
    id: 'admin.automation.builder.trigger.silenceThreshold',
    defaultMessage: 'Silence threshold',
  },
  after: { id: 'admin.automation.builder.trigger.after', defaultMessage: 'After' },
  leadTime: { id: 'admin.automation.builder.trigger.leadTime', defaultMessage: 'Lead time' },
  warn: { id: 'admin.automation.builder.trigger.warn', defaultMessage: 'Warn' },
  leadTimeHint: {
    id: 'admin.automation.builder.trigger.leadTimeHint',
    defaultMessage: 'Each workflow uses its own lead time.',
  },
  anyField: { id: 'admin.automation.builder.trigger.anyField', defaultMessage: 'Any field' },
  statusFilter: {
    id: 'admin.automation.builder.trigger.statusFilter',
    defaultMessage: 'Status category filter',
  },
  anyStatusChange: {
    id: 'admin.automation.builder.trigger.anyStatusChange',
    defaultMessage: 'Any status change',
  },
  statusFilterHint: {
    id: 'admin.automation.builder.trigger.statusFilterHint',
    defaultMessage:
      'Fires only when the ticket enters this status category. Only fires for a ticket with a linked conversation.',
  },
  channels: { id: 'admin.automation.builder.trigger.channels', defaultMessage: 'Channels' },
  channelsHint: {
    id: 'admin.automation.builder.trigger.channelsHint',
    defaultMessage: 'No channels selected runs the workflow for every channel.',
  },
  onActionFailure: {
    id: 'admin.automation.builder.trigger.onActionFailure',
    defaultMessage: 'If an action fails',
  },
  stopOnFailure: {
    id: 'admin.automation.builder.trigger.stopOnFailure',
    defaultMessage: 'Stop',
  },
  continueOnFailure: {
    id: 'admin.automation.builder.trigger.continueOnFailure',
    defaultMessage: 'Continue',
  },
  uncertainOutcome: {
    id: 'admin.automation.builder.trigger.uncertainOutcome',
    defaultMessage: 'The workflow always stops if the outcome is unknown.',
  },
  frequencyCap: {
    id: 'admin.automation.builder.trigger.frequencyCap',
    defaultMessage: 'Frequency cap',
  },
  every: { id: 'admin.automation.builder.trigger.every', defaultMessage: 'Every' },
  days: { id: 'admin.automation.builder.trigger.days', defaultMessage: 'days' },
  atMost: { id: 'admin.automation.builder.trigger.atMost', defaultMessage: 'At most' },
  times: { id: 'admin.automation.builder.trigger.times', defaultMessage: 'times' },
  frequencyCapHint: {
    id: 'admin.automation.builder.trigger.frequencyCapHint',
    defaultMessage: 'Limits how many times this workflow can run for the same user.',
  },
  sendWindow: { id: 'admin.automation.builder.trigger.sendWindow', defaultMessage: 'Send window' },
  sendWindowHint: {
    id: 'admin.automation.builder.trigger.sendWindowHint',
    defaultMessage:
      'Restricts this trigger to fire only inside or outside the workspace’s office hours.',
  },
  audience: { id: 'admin.automation.builder.trigger.audience', defaultMessage: 'Audience' },
  onlyRunFor: { id: 'admin.automation.builder.trigger.onlyRunFor', defaultMessage: 'Only run for' },
  audienceHint: {
    id: 'admin.automation.builder.trigger.audienceHint',
    defaultMessage:
      'Limits this trigger to conversations, users, and companies matching these rules. No rules runs for everyone. Use this for a deterministic gate; use guidance rules when the AI agent should interpret the situation.',
  },
  audienceAdvanced: {
    id: 'admin.automation.builder.trigger.audienceAdvanced',
    defaultMessage:
      'This audience condition is nested more deeply than this editor supports. It still applies as configured. Remove it here to replace it.',
  },
  workflowClass: {
    id: 'admin.automation.builder.trigger.workflowClass',
    defaultMessage: 'Workflow class',
  },
  minutesOfSilence: {
    id: 'admin.automation.builder.trigger.minutesOfSilence',
    defaultMessage: 'minutes of silence',
  },
  minutesBeforeDeadline: {
    id: 'admin.automation.builder.trigger.minutesBeforeDeadline',
    defaultMessage: 'minutes before the deadline',
  },
} satisfies Record<string, MessageDescriptor>

export const BRANCH_EDITOR_MESSAGES = {
  paths: { id: 'admin.automation.builder.branch.paths', defaultMessage: 'Paths' },
  moveUp: { id: 'admin.automation.builder.branch.moveUp', defaultMessage: 'Move path up' },
  moveDown: { id: 'admin.automation.builder.branch.moveDown', defaultMessage: 'Move path down' },
  runsWhen: { id: 'admin.automation.builder.branch.runsWhen', defaultMessage: 'Runs when' },
  removePath: { id: 'admin.automation.builder.branch.removePath', defaultMessage: 'Remove path' },
  addPath: { id: 'admin.automation.builder.branch.addPath', defaultMessage: 'Add path' },
  hint: {
    id: 'admin.automation.builder.branch.hint',
    defaultMessage:
      'The first matching path runs, top to bottom. Keep a no-condition path last so nothing falls through.',
  },
  duplicateName: {
    id: 'admin.automation.builder.branch.duplicateName',
    defaultMessage: 'Another path already uses this name.',
  },
  pathName: { id: 'admin.automation.builder.branch.pathName', defaultMessage: 'Path name' },
} satisfies Record<string, MessageDescriptor>

export const ACTION_EDITOR_MESSAGES = {
  field: { id: 'admin.automation.builder.action.field', defaultMessage: 'Field' },
  fixed: { id: 'admin.automation.builder.action.fixed', defaultMessage: 'Fixed value' },
  copy: { id: 'admin.automation.builder.action.copy', defaultMessage: 'Copy from field' },
  clear: { id: 'admin.automation.builder.action.clear', defaultMessage: 'Clear' },
  action: { id: 'admin.automation.builder.action.action', defaultMessage: 'Action' },
  teammate: { id: 'admin.automation.builder.action.teammate', defaultMessage: 'Teammate' },
  chooseTeammate: {
    id: 'admin.automation.builder.action.chooseTeammate',
    defaultMessage: 'Choose teammate',
  },
  team: { id: 'admin.automation.builder.action.team', defaultMessage: 'Team' },
  chooseTeam: { id: 'admin.automation.builder.action.chooseTeam', defaultMessage: 'Choose team' },
  tag: { id: 'admin.automation.builder.action.tag', defaultMessage: 'Tag' },
  chooseTag: { id: 'admin.automation.builder.action.chooseTag', defaultMessage: 'Choose tag' },
  priority: { id: 'admin.automation.builder.action.priority', defaultMessage: 'Priority' },
  snooze: { id: 'admin.automation.builder.action.snooze', defaultMessage: 'Snooze' },
  untilReply: {
    id: 'admin.automation.builder.action.untilReply',
    defaultMessage: 'Until they reply',
  },
  forDuration: {
    id: 'admin.automation.builder.action.forDuration',
    defaultMessage: 'For a duration',
  },
  untilDate: {
    id: 'admin.automation.builder.action.untilDate',
    defaultMessage: 'Until a date & time',
  },
  duration: { id: 'admin.automation.builder.action.duration', defaultMessage: 'Duration' },
  applyTo: { id: 'admin.automation.builder.action.applyTo', defaultMessage: 'Apply to' },
  conversation: {
    id: 'admin.automation.builder.action.conversation',
    defaultMessage: 'Conversation',
  },
  linkedTicket: {
    id: 'admin.automation.builder.action.linkedTicket',
    defaultMessage: 'Linked ticket (time to resolve)',
  },
  linkedTicketHint: {
    id: 'admin.automation.builder.action.linkedTicketHint',
    defaultMessage:
      'Applies to the conversation’s linked customer ticket. No linked ticket, or a policy with no time-to-resolve target, does nothing.',
  },
  slaPolicy: { id: 'admin.automation.builder.action.slaPolicy', defaultMessage: 'SLA policy' },
  chooseSla: {
    id: 'admin.automation.builder.action.chooseSla',
    defaultMessage: 'Choose SLA policy',
  },
  noResolveTarget: {
    id: 'admin.automation.builder.action.noResolveTarget',
    defaultMessage: '(no resolve target)',
  },
  attribute: { id: 'admin.automation.builder.action.attribute', defaultMessage: 'Attribute' },
  chooseAttribute: {
    id: 'admin.automation.builder.action.chooseAttribute',
    defaultMessage: 'Choose attribute',
  },
  value: { id: 'admin.automation.builder.action.value', defaultMessage: 'Value' },
  note: { id: 'admin.automation.builder.action.note', defaultMessage: 'Note' },
  notePlaceholder: {
    id: 'admin.automation.builder.action.notePlaceholder',
    defaultMessage: 'e.g. Escalated per the customer’s VIP tier, routing to the billing team.',
  },
  noteHint: {
    id: 'admin.automation.builder.action.noteHint',
    defaultMessage:
      'Posted as an internal note, visible to teammates only, never to the customer. Plain text for now.',
  },
  closeHint: {
    id: 'admin.automation.builder.action.closeHint',
    defaultMessage: 'Closes the conversation and ends the run for this path.',
  },
  reopenHint: {
    id: 'admin.automation.builder.action.reopenHint',
    defaultMessage: 'Reopens a closed conversation, moving it back into an active queue.',
  },
  ticketStatus: {
    id: 'admin.automation.builder.action.ticketStatus',
    defaultMessage: 'Ticket status',
  },
  chooseTicketStatus: {
    id: 'admin.automation.builder.action.chooseTicketStatus',
    defaultMessage: 'Choose ticket status',
  },
  ticketStatusHint: {
    id: 'admin.automation.builder.action.ticketStatusHint',
    defaultMessage:
      'Applies to the conversation’s linked customer ticket. No linked ticket fails this step.',
  },
  ticketType: { id: 'admin.automation.builder.action.ticketType', defaultMessage: 'Ticket type' },
  categoryDefault: {
    id: 'admin.automation.builder.action.categoryDefault',
    defaultMessage: 'Category default',
  },
  convertHint: {
    id: 'admin.automation.builder.action.convertHint',
    defaultMessage:
      'Creates a customer ticket from this conversation and links it. Already linked to a ticket? Does nothing. “Category default” files the customer-category default type.',
  },
  webhookUrl: { id: 'admin.automation.builder.action.webhookUrl', defaultMessage: 'Webhook URL' },
  webhookHint: {
    id: 'admin.automation.builder.action.webhookHint',
    defaultMessage: 'Sends an idempotent POST with the workflow run and conversation context.',
  },
  signingSecret: {
    id: 'admin.automation.builder.action.signingSecret',
    defaultMessage: 'Signing secret',
  },
  copySecret: {
    id: 'admin.automation.builder.action.copySecret',
    defaultMessage: 'Copy signing secret',
  },
  showSecret: { id: 'admin.automation.builder.action.showSecret', defaultMessage: 'Show secret' },
  secretFailed: {
    id: 'admin.automation.builder.action.secretFailed',
    defaultMessage: 'Could not load the secret. Check the URL and try again.',
  },
  secretHint: {
    id: 'admin.automation.builder.action.secretHint',
    defaultMessage: 'Verify the X-Quackback-Signature header with it, as for outgoing webhooks.',
  },
} satisfies Record<string, MessageDescriptor>
