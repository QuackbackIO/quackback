import type { MessageDescriptor } from 'react-intl'

// The conversational step editors' own words.

export const BLOCK_EDITOR_MESSAGES = {
  prompt: { id: 'admin.automation.builder.blocks.prompt', defaultMessage: 'Prompt' },
  message: { id: 'admin.automation.builder.blocks.message', defaultMessage: 'Message' },
  writeMessage: {
    id: 'admin.automation.builder.blocks.writeMessage',
    defaultMessage: 'Write the message…',
  },
  insertVariable: {
    id: 'admin.automation.builder.blocks.insertVariable',
    defaultMessage: 'Insert variable',
  },
  variablesHint: {
    id: 'admin.automation.builder.blocks.variablesHint',
    defaultMessage:
      'Variables insert as <code>{example}</code>. Edit the fallback text after the “|”. An unresolved token never reaches the customer.',
  },
  ticketFormHint: {
    id: 'admin.automation.builder.blocks.ticketFormHint',
    defaultMessage:
      'Posts the ticket intake form into the conversation, so the customer files a ticket right in the thread. The intro text above is optional; the run continues immediately.',
  },
  messageHint: {
    id: 'admin.automation.builder.blocks.messageHint',
    defaultMessage:
      'Posted as an ordinary message from the workspace assistant, then continues immediately.',
  },
  replyTimeHint: {
    id: 'admin.automation.builder.blocks.replyTimeHint',
    defaultMessage:
      'Posts a quiet system-style line derived from your office hours, then continues immediately. No configuration. The copy is fixed:',
  },
  replyTimeOnline: {
    id: 'admin.automation.builder.blocks.replyTimeOnline',
    defaultMessage: 'We’re online, typically replies in under an hour.',
  },
  replyTimeAway: {
    id: 'admin.automation.builder.blocks.replyTimeAway',
    defaultMessage: 'We’re away right now. We’ll get back to you as soon as we’re back online.',
  },
  waitFor: { id: 'admin.automation.builder.blocks.waitFor', defaultMessage: 'Wait for' },
  waitHint: {
    id: 'admin.automation.builder.blocks.waitHint',
    defaultMessage: 'The run pauses here, then continues. A reply or close ends the wait.',
  },
  howDidWeDo: {
    id: 'admin.automation.builder.blocks.howDidWeDo',
    defaultMessage: 'How did we do?',
  },
  letType: {
    id: 'admin.automation.builder.blocks.letType',
    defaultMessage: 'Let customer type instead',
  },
  letTypeFace: {
    id: 'admin.automation.builder.blocks.letTypeFace',
    defaultMessage: 'When off, the composer disables until a face is tapped.',
  },
  letTypeButton: {
    id: 'admin.automation.builder.blocks.letTypeButton',
    defaultMessage: 'When off, the composer disables until a button is tapped.',
  },
  askComment: {
    id: 'admin.automation.builder.blocks.askComment',
    defaultMessage: 'Ask for a comment',
  },
  branchOnRating: {
    id: 'admin.automation.builder.blocks.branchOnRating',
    defaultMessage: 'Branch on rating',
  },
  remove: { id: 'admin.automation.builder.blocks.remove', defaultMessage: 'Remove' },
  addRatingPath: {
    id: 'admin.automation.builder.blocks.addRatingPath',
    defaultMessage: 'Add path for rating',
  },
  ratingHint: {
    id: 'admin.automation.builder.blocks.ratingHint',
    defaultMessage:
      'A rating with no path still records, and the run just ends there. Add a path only where the journey diverges (e.g. a low rating routes to an apology + hand-off).',
  },
  assistantIntro: {
    id: 'admin.automation.builder.blocks.assistantIntro',
    defaultMessage:
      'Hands the turn to the AI agent using its <link>Agent settings</link>, plus any one-time instruction below for just this step. Escalates after {minutes, plural, one {# minute} other {# minutes}} if the agent can’t reply.',
  },
  agentSettings: {
    id: 'admin.automation.builder.blocks.agentSettings',
    defaultMessage: 'Agent settings',
  },
  assistantInstructions: {
    id: 'admin.automation.builder.blocks.assistantInstructions',
    defaultMessage: 'Instructions for this step (optional)',
  },
  assistantPlaceholder: {
    id: 'admin.automation.builder.blocks.assistantPlaceholder',
    defaultMessage: 'e.g. Focus only on billing questions; hand off anything else.',
  },
  assistantHint: {
    id: 'admin.automation.builder.blocks.assistantHint',
    defaultMessage:
      'Added to the agent’s prompt for this turn only. It never changes the workspace-wide configuration.',
  },
  assistantPaths: {
    id: 'admin.automation.builder.blocks.assistantPaths',
    defaultMessage:
      'Continues on its default path once the agent answers. If the conversation escalates to a human, the run instead follows the “If escalated to a human” path below.',
  },
  howCanWeHelp: {
    id: 'admin.automation.builder.blocks.howCanWeHelp',
    defaultMessage: 'How can we help?',
  },
  buttons: { id: 'admin.automation.builder.blocks.buttons', defaultMessage: 'Buttons' },
  moveButtonUp: {
    id: 'admin.automation.builder.blocks.moveButtonUp',
    defaultMessage: 'Move button up',
  },
  moveButtonDown: {
    id: 'admin.automation.builder.blocks.moveButtonDown',
    defaultMessage: 'Move button down',
  },
  addButton: { id: 'admin.automation.builder.blocks.addButton', defaultMessage: 'Add button' },
  tooManyButtons: {
    id: 'admin.automation.builder.blocks.tooManyButtons',
    defaultMessage:
      '{count} buttons is a lot to scan at once. Most journeys read best with 2 to 6.',
  },
  orderNumber: {
    id: 'admin.automation.builder.blocks.orderNumber',
    defaultMessage: 'What’s your order number?',
  },
  attribute: { id: 'admin.automation.builder.blocks.attribute', defaultMessage: 'Attribute' },
  chooseAttribute: {
    id: 'admin.automation.builder.blocks.chooseAttribute',
    defaultMessage: 'Choose an attribute',
  },
  unsupportedAttribute: {
    id: 'admin.automation.builder.blocks.unsupportedAttribute',
    defaultMessage:
      'This attribute no longer supports collect_data (its field type changed or it was archived). Choose another.',
  },
  noCollectAttributes: {
    id: 'admin.automation.builder.blocks.noCollectAttributes',
    defaultMessage:
      'No text, number, select, or date attributes yet. Add one under Settings → Conversations.',
  },
  required: { id: 'admin.automation.builder.blocks.required', defaultMessage: 'Required' },
  requiredHint: {
    id: 'admin.automation.builder.blocks.requiredHint',
    defaultMessage: 'The customer must answer to continue.',
  },
  anythingElse: {
    id: 'admin.automation.builder.blocks.anythingElse',
    defaultMessage: 'Anything else we should know?',
  },
  saveReplyTo: {
    id: 'admin.automation.builder.blocks.saveReplyTo',
    defaultMessage: 'Save reply to',
  },
  chooseTextAttribute: {
    id: 'admin.automation.builder.blocks.chooseTextAttribute',
    defaultMessage: 'Choose a text attribute',
  },
  noTextAttributes: {
    id: 'admin.automation.builder.blocks.noTextAttributes',
    defaultMessage: 'No text attributes yet. Add one under Settings → Conversations.',
  },
  collectReplyHint: {
    id: 'admin.automation.builder.blocks.collectReplyHint',
    defaultMessage:
      'Leaves the composer enabled; any reply that doesn’t match resumes as an interrupt.',
  },
  variableFirstName: {
    id: 'admin.automation.builder.blocks.variableFirstName',
    defaultMessage: 'First name',
  },
  variableName: { id: 'admin.automation.builder.blocks.variableName', defaultMessage: 'Full name' },
  variableEmail: { id: 'admin.automation.builder.blocks.variableEmail', defaultMessage: 'Email' },
  variableWorkspace: {
    id: 'admin.automation.builder.blocks.variableWorkspace',
    defaultMessage: 'Workspace name',
  },
} satisfies Record<string, MessageDescriptor>
