import type { MessageDescriptor } from 'react-intl'

export const routingMessages = {
  eAdd: { id: 'admin.settings.domains.inbound.eAdd', defaultMessage: 'Add address' },
  eForward: { id: 'admin.settings.domains.inbound.eForward', defaultMessage: 'Forward mail to' },
  eCopy: {
    id: 'admin.settings.domains.inbound.eCopy',
    defaultMessage: 'Copy forwarding destination',
  },
  eCopied: {
    id: 'admin.settings.domains.inbound.eCopied',
    defaultMessage: 'Forwarding destination copied',
  },
  eErrorCopy: {
    id: 'admin.settings.domains.inbound.eErrorCopy',
    defaultMessage: 'Couldn’t copy. Select the address and copy it manually.',
  },
  eLabel: { id: 'admin.settings.domains.inbound.eLabel', defaultMessage: 'Forwarding addresses' },
  eConnect: {
    id: 'admin.settings.domains.inbound.eConnect',
    defaultMessage: 'Forward email from your support addresses to this inbox.',
  },
  eSaved: { id: 'admin.settings.domains.inbound.eSaved', defaultMessage: 'Address saved' },
  eConfigure: {
    id: 'admin.settings.domains.inbound.eConfigure',
    defaultMessage: 'Add your support address, then set up forwarding with your email provider.',
  },
  eConnected: {
    id: 'admin.settings.domains.inbound.eConnected',
    defaultMessage: 'Forward mail to {address} to start receiving it here.',
  },
  eValid: {
    id: 'admin.settings.domains.inbound.eValid',
    defaultMessage: 'Enter a valid email address.',
  },
  ePlatform: {
    id: 'admin.settings.domains.inbound.ePlatform',
    defaultMessage:
      'Enter your support address here. The forwarding destination is already connected.',
  },
  eDuplicate: {
    id: 'admin.settings.domains.inbound.eDuplicate',
    defaultMessage: 'This address is already connected.',
  },
  eManage: {
    id: 'admin.settings.domains.inbound.eManage',
    defaultMessage: 'Actions for {address}',
  },
  eRemove: { id: 'admin.settings.domains.inbound.eRemove', defaultMessage: 'Remove {address}?' },
  eRemoved: { id: 'admin.settings.domains.inbound.eRemoved', defaultMessage: 'Address removed' },
  eRemoveHint: {
    id: 'admin.settings.domains.inbound.eRemoveHint',
    defaultMessage:
      'Stop forwarding at your email provider too. Existing conversations stay in the inbox.',
  },
  eRule: { id: 'admin.settings.domains.inbound.eRule', defaultMessage: 'Used in {workflow}' },
  eLinkedHint: {
    id: 'admin.settings.domains.inbound.eLinkedHint',
    defaultMessage: 'Update the linked rules or mail may go to a different team.',
  },
  eInbox: {
    id: 'admin.settings.domains.inbound.eInbox',
    defaultMessage: 'When possible, support replies come from the address the customer wrote to.',
  },
  eDefaultFrom: {
    id: 'admin.settings.domains.inbound.eDefaultFrom',
    defaultMessage: 'Replies from {address}',
  },
  eFail: {
    id: 'admin.settings.domains.inbound.eFail',
    defaultMessage: 'Couldn’t load forwarding addresses.',
  },
  eDraft: { id: 'admin.settings.domains.inbound.eDraft', defaultMessage: 'Draft' },
  eLive: { id: 'admin.settings.domains.inbound.eLive', defaultMessage: 'Live' },
  ePaused: { id: 'admin.settings.domains.inbound.ePaused', defaultMessage: 'Paused' },
  eRowFallback: {
    id: 'admin.settings.domains.inbound.eRowFallback',
    defaultMessage: 'Replies use {address} until this sender is verified.',
  },
  eDefaultInbox: {
    id: 'admin.settings.domains.inbound.eDefaultInbox',
    defaultMessage:
      'The workspace default is {address}. Support can reply from the address the customer wrote to.',
  },
} satisfies Record<string, MessageDescriptor>
