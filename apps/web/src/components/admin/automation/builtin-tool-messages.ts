import type { MessageDescriptor } from 'react-intl'

/**
 * The built-in actions the settings list, worded by tool name. The server's
 * catalogue carries the English for each; a tool not listed here shows the
 * server's own label and description.
 */
export const BUILTIN_TOOL_MESSAGES: Record<
  string,
  { label: MessageDescriptor; description: MessageDescriptor }
> = {
  set_attribute: {
    label: { id: 'admin.automation.builtinTools.setAttribute', defaultMessage: 'Set attribute' },
    description: {
      id: 'admin.automation.builtinTools.setAttributeDescription',
      defaultMessage:
        'Record a structured fact on the conversation (category, plan tier, etc.) learned from what the customer said.',
    },
  },
  end_conversation: {
    label: {
      id: 'admin.automation.builtinTools.endConversation',
      defaultMessage: 'End conversation',
    },
    description: {
      id: 'admin.automation.builtinTools.endConversationDescription',
      defaultMessage:
        'Close the conversation once the customer has confirmed their issue is resolved.',
    },
  },
  create_ticket: {
    label: { id: 'admin.automation.builtinTools.createTicket', defaultMessage: 'Create ticket' },
    description: {
      id: 'admin.automation.builtinTools.createTicketDescription',
      defaultMessage:
        'Open a support ticket to track work that needs a teammate beyond this conversation.',
    },
  },
  share_post: {
    label: {
      id: 'admin.automation.builtinTools.sharePost',
      defaultMessage: 'Share feedback post',
    },
    description: {
      id: 'admin.automation.builtinTools.sharePostDescription',
      defaultMessage:
        'Share an existing feedback post into the conversation as a live card the customer can open and vote on.',
    },
  },
  capture_feedback: {
    label: {
      id: 'admin.automation.builtinTools.captureFeedback',
      defaultMessage: 'Capture feedback',
    },
    description: {
      id: 'admin.automation.builtinTools.captureFeedbackDescription',
      defaultMessage:
        'Create a public feedback post from the conversation, attributed to the customer, for the team roadmap.',
    },
  },
}
