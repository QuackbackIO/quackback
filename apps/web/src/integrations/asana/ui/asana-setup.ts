import {
  SETUP_WORDS,
  type ProviderSetup,
} from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const asanaSetup: ProviderSetup = {
  title: {
    id: 'admin.integrationProviders.asana.setup.title',
    defaultMessage: 'Connect your Asana workspace',
  },
  description: {
    id: 'admin.integrationProviders.asana.setup.description',
    defaultMessage:
      'Connect Asana to create tasks from feedback and review incoming status changes.',
  },
  summary: {
    id: 'admin.integrationProviders.asana.setup.summary',
    defaultMessage: 'Create Asana tasks from feedback and review status changes.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.asana.setup.step1',
      defaultMessage:
        'Click <b>Connect Asana</b> to authorize Quackback to create tasks in your Asana workspace.',
    },
    {
      id: 'admin.integrationProviders.asana.setup.step2',
      defaultMessage: 'Select which project new feedback tasks should be created in.',
    },
    SETUP_WORDS.chooseTaskEvents,
  ],
}
