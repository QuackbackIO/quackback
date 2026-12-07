import type { MessageDescriptor } from 'react-intl'

/** The words of analytics-quinn-section.tsx, kept beside it. */
export const AI_MESSAGES = {
  search: { id: 'admin.analytics.ai.tool.search', defaultMessage: 'Find an answer' },
  setAttribute: {
    id: 'admin.analytics.ai.tool.setAttribute',
    defaultMessage: 'Update customer details',
  },
  endConversation: {
    id: 'admin.analytics.ai.tool.endConversation',
    defaultMessage: 'End a conversation',
  },
  createTicket: { id: 'admin.analytics.ai.tool.createTicket', defaultMessage: 'Create a ticket' },
  captureFeedback: {
    id: 'admin.analytics.ai.tool.captureFeedback',
    defaultMessage: 'Capture feedback',
  },
  sharePost: { id: 'admin.analytics.ai.tool.sharePost', defaultMessage: 'Share a feedback post' },
  unknown: { id: 'admin.analytics.ai.tool.unknown', defaultMessage: 'Action' },
  confirmed: { id: 'admin.analytics.ai.outcome.confirmed', defaultMessage: 'Resolved confirmed' },
  assumed: { id: 'admin.analytics.ai.outcome.assumed', defaultMessage: 'Resolved assumed' },
  escalated: { id: 'admin.analytics.ai.outcome.escalated', defaultMessage: 'Escalated' },
  pending: { id: 'admin.analytics.ai.outcome.pending', defaultMessage: 'Pending' },
  systemErrors: { id: 'admin.analytics.ai.outcome.systemErrors', defaultMessage: 'System errors' },
  loadError: {
    id: 'admin.analytics.ai.loadError',
    defaultMessage: 'AI agent results could not be loaded.',
  },
  empty: {
    id: 'admin.analytics.ai.empty',
    defaultMessage: "The AI agent hasn't handled any conversations this period",
  },
  involved: { id: 'admin.analytics.ai.stat.involved', defaultMessage: 'Conversations involved' },
  involvedCaption: {
    id: 'admin.analytics.ai.stat.involvedCaption',
    defaultMessage: '{rate} of conversations',
  },
  resolved: { id: 'admin.analytics.ai.stat.resolved', defaultMessage: 'Resolved' },
  resolvedCaption: {
    id: 'admin.analytics.ai.stat.resolvedCaption',
    defaultMessage: '{confirmed} confirmed, {assumed} assumed',
  },
  statEscalated: { id: 'admin.analytics.ai.stat.escalated', defaultMessage: 'Escalated' },
  escalatedCaption: {
    id: 'admin.analytics.ai.stat.escalatedCaption',
    defaultMessage: '{count} handed off',
  },
  csat: { id: 'admin.analytics.ai.stat.csat', defaultMessage: 'AI CSAT' },
  ratings: {
    id: 'admin.analytics.ai.stat.ratings',
    defaultMessage: '{count, plural, one {# rating} other {# ratings}}',
  },
  actionsLoadError: {
    id: 'admin.analytics.ai.actionsLoadError',
    defaultMessage: 'Actions could not be loaded.',
  },
  noActions: { id: 'admin.analytics.ai.noActions', defaultMessage: 'No actions in this period' },
  copilotLoadError: {
    id: 'admin.analytics.ai.copilotLoadError',
    defaultMessage: 'Copilot usage could not be loaded.',
  },
  noCopilot: {
    id: 'admin.analytics.ai.noCopilot',
    defaultMessage: 'No Copilot activity in this period',
  },
  questions: { id: 'admin.analytics.ai.copilot.questions', defaultMessage: 'Questions answered' },
  inserted: { id: 'admin.analytics.ai.copilot.inserted', defaultMessage: 'Suggestions used' },
  proposed: { id: 'admin.analytics.ai.copilot.proposed', defaultMessage: 'Actions proposed' },
  approved: { id: 'admin.analytics.ai.copilot.approved', defaultMessage: 'Actions accepted' },
  technicalName: {
    id: 'admin.analytics.ai.technicalName',
    defaultMessage: 'Technical name: {name}',
  },
  outcomes: { id: 'admin.analytics.ai.outcomes', defaultMessage: 'Outcomes' },
  actions: { id: 'admin.analytics.ai.actions', defaultMessage: 'Actions' },
  action: { id: 'admin.analytics.ai.action', defaultMessage: 'Action' },
  attempted: { id: 'admin.analytics.ai.attempted', defaultMessage: 'Attempted' },
  completed: { id: 'admin.analytics.ai.completed', defaultMessage: 'Completed' },
  failed: { id: 'admin.analytics.ai.failed', defaultMessage: 'Failed' },
  copilot: { id: 'admin.analytics.ai.copilot', defaultMessage: 'Copilot' },
  activity: { id: 'admin.analytics.ai.activity', defaultMessage: 'Activity' },
} satisfies Record<string, MessageDescriptor>
