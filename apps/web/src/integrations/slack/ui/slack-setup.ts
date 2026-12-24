import {
  SETUP_WORDS,
  type ProviderSetup,
} from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const slackSetup: ProviderSetup = {
  title: {
    id: 'admin.integrationProviders.slack.setup.title',
    defaultMessage: 'Connect your Slack workspace',
  },
  description: {
    id: 'admin.integrationProviders.slack.setup.description',
    defaultMessage: 'Post notifications to the Slack channel you choose.',
  },
  summary: {
    id: 'admin.integrationProviders.slack.setup.summary',
    defaultMessage: 'Send feedback from Slack and get notified about changes.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.slack.setup.step1',
      defaultMessage: 'Authorize Quackback to post messages to your Slack workspace.',
    },
    {
      id: 'admin.integrationProviders.slack.setup.step2',
      defaultMessage:
        'Select which channel notifications should be posted to. The bot must be added to private channels before they appear in the list.',
    },
    SETUP_WORDS.chooseNotificationEvents,
  ],
}
