import {
  SETUP_WORDS,
  type ProviderSetup,
} from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const githubSetup: ProviderSetup = {
  title: {
    id: 'admin.integrationProviders.github.setup.title',
    defaultMessage: 'Connect your GitHub account',
  },
  description: {
    id: 'admin.integrationProviders.github.setup.description',
    defaultMessage:
      'Connect GitHub to automatically create issues from user feedback and sync statuses when issues are closed or reopened.',
  },
  summary: {
    id: 'admin.integrationProviders.github.setup.summary',
    defaultMessage: 'Create GitHub issues from feedback and sync status updates.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.github.setup.step1',
      defaultMessage:
        'Click <b>Connect GitHub</b> to authorize Quackback to create issues in your GitHub repositories.',
    },
    {
      id: 'admin.integrationProviders.github.setup.step2',
      defaultMessage: 'Select which repository new feedback issues should be created in.',
    },
    SETUP_WORDS.chooseIssueEvents,
  ],
}
