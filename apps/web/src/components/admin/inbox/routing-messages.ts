import type { MessageDescriptor } from 'react-intl'

export const routingMessages = {
  iReceived: { id: 'admin.inbox.inbound.iReceived', defaultMessage: 'Received at' },
  iReplyFrom: { id: 'admin.inbox.inbound.iReplyFrom', defaultMessage: 'From' },
  iUnavailable: { id: 'admin.inbox.inbound.iUnavailable', defaultMessage: 'Sender unavailable' },
  iClearTeam: { id: 'admin.inbox.ticketControls.clearTeam', defaultMessage: 'Clear team' },
  iFailedTeam: {
    id: 'admin.inbox.inbound.iFailedTeam',
    defaultMessage: 'Couldn’t change the team.',
  },
} satisfies Record<string, MessageDescriptor>
