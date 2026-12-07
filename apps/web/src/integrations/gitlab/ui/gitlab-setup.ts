import type { ProviderSetup } from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const gitlabSetup: ProviderSetup = {
  title: { id: 'admin.integrationProviders.gitlab.setup.title', defaultMessage: 'Connect GitLab' },
  description: {
    id: 'admin.integrationProviders.gitlab.setup.description',
    defaultMessage:
      'Connect GitLab.com or a self-hosted GitLab instance to create issues from feedback and receive verified status updates on linked items.',
  },
  summary: {
    id: 'admin.integrationProviders.gitlab.setup.summary',
    defaultMessage:
      'Create issues in GitLab (GitLab.com or self-hosted) from feedback and update statuses when issues are closed or reopened.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.gitlab.setup.step1',
      defaultMessage:
        'Configure your GitLab <b>Application ID and Secret</b>. For a self-hosted instance, also set the <b>GitLab instance URL</b>. Register the redirect URI shown in the credentials form on your GitLab OAuth application.',
    },
    {
      id: 'admin.integrationProviders.gitlab.setup.step2',
      defaultMessage:
        'Click <b>Connect GitLab</b> to authorize Quackback with your GitLab account. You will be sent to GitLab.com or your instance, depending on the URL you configured.',
    },
    {
      id: 'admin.integrationProviders.gitlab.setup.step3',
      defaultMessage:
        'Select a project to create issues in, then choose which events should trigger new issues.',
    },
  ],
}
