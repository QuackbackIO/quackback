import type { ProviderSetup } from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const shortcutSetup: ProviderSetup = {
  title: {
    id: 'admin.integrationProviders.shortcut.setup.title',
    defaultMessage: 'Connect your Shortcut workspace',
  },
  description: {
    id: 'admin.integrationProviders.shortcut.setup.description',
    defaultMessage:
      'Connect Shortcut to create stories from feedback and receive verified status updates on linked items.',
  },
  summary: {
    id: 'admin.integrationProviders.shortcut.setup.summary',
    defaultMessage: 'Create Shortcut stories from feedback and update statuses when stories move.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.shortcut.setup.step1',
      defaultMessage:
        'Generate an API token from your Shortcut account settings and paste it below.',
    },
    {
      id: 'admin.integrationProviders.shortcut.setup.step2',
      defaultMessage: 'Select which project new feedback stories should be created in.',
    },
    {
      id: 'admin.integrationProviders.shortcut.setup.step3',
      defaultMessage:
        'Choose which events trigger story creation. You can change these settings at any time.',
    },
  ],
}
