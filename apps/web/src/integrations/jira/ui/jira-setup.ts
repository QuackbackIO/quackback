import {
  SETUP_WORDS,
  type ProviderSetup,
} from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const jiraSetup: ProviderSetup = {
  title: {
    id: 'admin.integrationProviders.jira.setup.title',
    defaultMessage: 'Connect your Jira instance',
  },
  description: {
    id: 'admin.integrationProviders.jira.setup.description',
    defaultMessage:
      'Connect Jira to create issues from feedback and receive verified status updates on linked items.',
  },
  summary: {
    id: 'admin.integrationProviders.jira.setup.summary',
    defaultMessage: 'Create Jira issues from feedback posts.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.jira.setup.step1',
      defaultMessage:
        'Click <b>Connect Jira</b> to authorize Quackback to create issues in your Jira instance.',
    },
    {
      id: 'admin.integrationProviders.jira.setup.step2',
      defaultMessage: 'Select which project and issue type to use for new feedback issues.',
    },
    SETUP_WORDS.chooseIssueEvents,
  ],
}
