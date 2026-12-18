import type { MessageDescriptor } from 'react-intl'

export const routingMessages = {
  received: { id: 'admin.automation.routing.received', defaultMessage: 'Received at' },
  manage: { id: 'admin.automation.routing.manage', defaultMessage: 'Manage email addresses' },
  choose: { id: 'admin.automation.routing.choose', defaultMessage: 'Choose an address' },
  template: { id: 'admin.automation.routing.template', defaultMessage: 'Route by inbound address' },
  benefit: {
    id: 'admin.automation.routing.benefit',
    defaultMessage: 'Send new email to the right team based on the address the customer wrote to.',
  },
  hint: {
    id: 'admin.automation.routing.hint',
    defaultMessage: 'The first matching address in To wins, then Cc.',
  },
  testTo: { id: 'admin.automation.routing.testTo', defaultMessage: 'To' },
  testCc: { id: 'admin.automation.routing.testCc', defaultMessage: 'Cc' },
  testAddress: {
    id: 'admin.automation.routing.testAddress',
    defaultMessage: 'Enter one or more addresses, separated by commas.',
  },
  unrecognized: {
    id: 'admin.automation.routing.unrecognized',
    defaultMessage: 'No matching address',
  },
  verify: {
    id: 'admin.automation.routing.verify',
    defaultMessage: 'Replies use {address} until this sender is verified.',
  },
  send: { id: 'admin.automation.routing.send', defaultMessage: 'Reply from {address}' },
  notSent: { id: 'admin.automation.routing.notSent', defaultMessage: 'No sender available' },
  noAddress: {
    id: 'admin.automation.routing.noAddress',
    defaultMessage: 'Connect a support address to use this rule.',
  },
  askAddress: {
    id: 'admin.automation.routing.askAddress',
    defaultMessage: 'Ask an admin to connect a support address.',
  },
  addressesError: {
    id: 'admin.automation.routing.addressesError',
    defaultMessage: 'Couldn’t load email addresses.',
  },
  removed: {
    id: 'admin.automation.routing.removed',
    defaultMessage: 'This address has been removed. Choose a connected address.',
  },
  duplicate: {
    id: 'admin.automation.routing.duplicate',
    defaultMessage: 'An earlier path already matches this address.',
  },
  testUnknown: {
    id: 'admin.automation.routing.testUnknown',
    defaultMessage: 'None of the addresses in To or Cc match this inbox.',
  },
  testForward: {
    id: 'admin.automation.routing.testForward',
    defaultMessage: 'Test if forwarded to {address}',
  },
  forwardPreview: {
    id: 'admin.automation.routing.forwardPreview',
    defaultMessage: 'Forwarding preview',
  },
  forwardedTo: {
    id: 'admin.automation.routing.forwardedTo',
    defaultMessage: 'If forwarded to {address}',
  },
  testPlatform: {
    id: 'admin.automation.routing.testPlatform',
    defaultMessage: 'Forwarding destination',
  },
  noReceipt: {
    id: 'admin.automation.routing.noReceipt',
    defaultMessage: 'Enter an email address in To or Cc.',
  },
  splitAddress: {
    id: 'admin.automation.routing.splitAddress',
    defaultMessage: 'Split by email address',
  },
} satisfies Record<string, MessageDescriptor>
