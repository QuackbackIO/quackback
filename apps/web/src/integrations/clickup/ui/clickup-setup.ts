import {
  SETUP_WORDS,
  type ProviderSetup,
} from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const clickupSetup: ProviderSetup = {
  title: {
    id: 'admin.integrationProviders.clickup.setup.title',
    defaultMessage: 'Connect your ClickUp workspace',
  },
  description: {
    id: 'admin.integrationProviders.clickup.setup.description',
    defaultMessage:
      'Connect ClickUp to turn feedback into tasks and track progress directly from your workspace.',
  },
  summary: {
    id: 'admin.integrationProviders.clickup.setup.summary',
    defaultMessage: 'Turn feedback into ClickUp tasks and track progress.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.clickup.setup.step1',
      defaultMessage:
        'Click <b>Connect ClickUp</b> to authorize Quackback to create tasks in your ClickUp workspace.',
    },
    {
      id: 'admin.integrationProviders.clickup.setup.step2',
      defaultMessage: 'Select a space and list where new feedback tasks should be created.',
    },
    SETUP_WORDS.chooseTaskEvents,
  ],
}
