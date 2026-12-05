import {
  SETUP_WORDS,
  type ProviderSetup,
} from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const linearSetup: ProviderSetup = {
  title: {
    id: 'admin.integrationProviders.linear.setup.title',
    defaultMessage: 'Connect your Linear workspace',
  },
  description: {
    id: 'admin.integrationProviders.linear.setup.description',
    defaultMessage:
      'Connect Linear to create issues from feedback and receive verified status updates on linked items.',
  },
  summary: {
    id: 'admin.integrationProviders.linear.setup.summary',
    defaultMessage: 'Create Linear issues from feedback and keep statuses in sync.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.linear.setup.step1',
      defaultMessage:
        'Click <b>Connect Linear</b> to authorize Quackback to create issues in your Linear workspace.',
    },
    {
      id: 'admin.integrationProviders.linear.setup.step2',
      defaultMessage: 'Select which team new feedback issues should be created in.',
    },
    SETUP_WORDS.chooseIssueEvents,
  ],
}
