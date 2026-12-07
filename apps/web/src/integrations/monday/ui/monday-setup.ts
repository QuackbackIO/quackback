import type { ProviderSetup } from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const mondaySetup: ProviderSetup = {
  title: {
    id: 'admin.integrationProviders.monday.setup.title',
    defaultMessage: 'Connect Monday.com',
  },
  description: {
    id: 'admin.integrationProviders.monday.setup.description',
    defaultMessage: 'Connect Monday.com to create items from feedback in your selected board.',
  },
  summary: {
    id: 'admin.integrationProviders.monday.setup.summary',
    defaultMessage: 'Create items in Monday.com from feedback.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.monday.setup.step1',
      defaultMessage:
        'Configure your Monday.com <b>OAuth credentials</b> in the platform settings.',
    },
    {
      id: 'admin.integrationProviders.monday.setup.step2',
      defaultMessage:
        'Click <b>Connect Monday.com</b> to authorize Quackback with your Monday.com workspace.',
    },
    {
      id: 'admin.integrationProviders.monday.setup.step3',
      defaultMessage:
        'Select a board to create items in, then choose which events should trigger new items.',
    },
  ],
}
