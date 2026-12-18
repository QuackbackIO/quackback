import type { ProviderSetup } from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const teamsSetup: ProviderSetup = {
  title: {
    id: 'admin.integrationProviders.teams.setup.title',
    defaultMessage: 'Connect Microsoft Teams',
  },
  description: {
    id: 'admin.integrationProviders.teams.setup.description',
    defaultMessage:
      'Connect Microsoft Teams to receive notifications when users submit feedback, when statuses change, and when comments are added.',
  },
  summary: {
    id: 'admin.integrationProviders.teams.setup.summary',
    defaultMessage: 'Post adaptive cards to your Teams channels when events occur.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.teams.setup.step1',
      defaultMessage:
        'Register Quackback in your Azure AD workspace and add the Teams bot permissions.',
    },
    {
      id: 'admin.integrationProviders.teams.setup.step2',
      defaultMessage:
        'Click <b>Connect Teams</b> to authorize Quackback to post to your Teams channels.',
    },
    {
      id: 'admin.integrationProviders.teams.setup.step3',
      defaultMessage:
        'Select a team and channel for notifications, then choose which events trigger messages.',
    },
  ],
}
