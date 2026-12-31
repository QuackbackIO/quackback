import type { ProviderSetup } from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const trelloSetup: ProviderSetup = {
  title: {
    id: 'admin.integrationProviders.trello.setup.title',
    defaultMessage: 'Connect your Trello workspace',
  },
  description: {
    id: 'admin.integrationProviders.trello.setup.description',
    defaultMessage:
      'Connect Trello to create cards from feedback and receive verified status updates on linked items.',
  },
  summary: {
    id: 'admin.integrationProviders.trello.setup.summary',
    defaultMessage: 'Create cards in Trello from feedback and update statuses when cards move.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.trello.setup.step1',
      defaultMessage:
        'Create a Trello Power-Up in your workspace (optional, only needed for custom branding).',
    },
    {
      id: 'admin.integrationProviders.trello.setup.step2',
      defaultMessage:
        'Click <b>Connect Trello</b> to authorize Quackback to access your Trello workspace.',
    },
    {
      id: 'admin.integrationProviders.trello.setup.step3',
      defaultMessage: 'Select which board and list new feedback cards should be created in.',
    },
    {
      id: 'admin.integrationProviders.trello.setup.step4',
      defaultMessage:
        'Choose which events trigger card creation. You can enable or disable individual event types at any time.',
    },
  ],
}
