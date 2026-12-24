/**
 * What disconnecting a provider stops, in the teammate's language: the
 * confirmation every provider's disconnect button asks. The provider's name
 * is a value, never a translated word.
 */
import type { IntlShape, MessageDescriptor } from 'react-intl'

const STOPS = {
  taskSyncing: {
    id: 'admin.settings.integrations.oauthConnectionActions.stops.taskSyncing',
    defaultMessage:
      'This will remove the {name} integration and stop all task syncing. You can reconnect at any time.',
  },
  issueSyncing: {
    id: 'admin.settings.integrations.oauthConnectionActions.stops.issueSyncing',
    defaultMessage:
      'This will remove the {name} integration and stop all issue syncing. You can reconnect at any time.',
  },
  storySyncing: {
    id: 'admin.settings.integrations.oauthConnectionActions.stops.storySyncing',
    defaultMessage:
      'This will remove the {name} integration and stop all story syncing. You can reconnect at any time.',
  },
  notifications: {
    id: 'admin.settings.integrations.oauthConnectionActions.stops.notifications',
    defaultMessage:
      'This will remove the {name} integration and stop all notifications. You can reconnect at any time.',
  },
  pushNotifications: {
    id: 'admin.settings.integrations.oauthConnectionActions.stops.pushNotifications',
    defaultMessage:
      'This will remove the {name} integration and stop all push notifications. You can reconnect at any time.',
  },
  webhookNotifications: {
    id: 'admin.settings.integrations.oauthConnectionActions.stops.webhookNotifications',
    defaultMessage:
      'This will remove the {name} integration and stop all webhook notifications. You can reconnect at any time.',
  },
  synchronization: {
    id: 'admin.settings.integrations.oauthConnectionActions.stops.synchronization',
    defaultMessage:
      'This will remove the {name} integration and stop all synchronization. You can reconnect at any time.',
  },
  ticketSynchronization: {
    id: 'admin.settings.integrations.oauthConnectionActions.stops.ticketSynchronization',
    defaultMessage:
      'This will remove the {name} integration and stop all ticket synchronization. You can reconnect at any time.',
  },
  crmData: {
    id: 'admin.settings.integrations.oauthConnectionActions.stops.crmData',
    defaultMessage:
      'This will remove the {name} integration and stop syncing CRM data. You can reconnect at any time.',
  },
  crmEnrichment: {
    id: 'admin.settings.integrations.oauthConnectionActions.stops.crmEnrichment',
    defaultMessage:
      'This will remove the {name} integration and stop all CRM data enrichment. You can reconnect at any time.',
  },
  customerData: {
    id: 'admin.settings.integrations.oauthConnectionActions.stops.customerData',
    defaultMessage:
      'This will remove the {name} integration and stop syncing customer data. You can reconnect at any time.',
  },
  supportData: {
    id: 'admin.settings.integrations.oauthConnectionActions.stops.supportData',
    defaultMessage:
      'This will remove the {name} integration and stop syncing support data. You can reconnect at any time.',
  },
  customerLookups: {
    id: 'admin.settings.integrations.oauthConnectionActions.stops.customerLookups',
    defaultMessage:
      'This will remove the {name} integration and stop customer lookups. You can reconnect at any time.',
  },
  databaseItems: {
    id: 'admin.settings.integrations.oauthConnectionActions.stops.databaseItems',
    defaultMessage:
      'This will remove the {name} integration and stop creating database items. You can reconnect at any time.',
  },
  cards: {
    id: 'admin.settings.integrations.oauthConnectionActions.stops.cards',
    defaultMessage:
      'This will remove the {name} integration and stop creating cards for new feedback. You can reconnect at any time.',
  },
  workItems: {
    id: 'admin.settings.integrations.oauthConnectionActions.stops.workItems',
    defaultMessage:
      'This will remove the {name} integration and stop creating work items from feedback. You can reconnect at any time.',
  },
} satisfies Record<string, MessageDescriptor>

export type DisconnectStops = keyof typeof STOPS

/** The disconnect confirmation for a provider, naming what it stops. */
export function disconnectDescription(
  intl: IntlShape,
  stops: DisconnectStops,
  name: string
): string {
  return intl.formatMessage(STOPS[stops], { name })
}
