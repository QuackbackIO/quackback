import {
  SETUP_WORDS,
  type ProviderSetup,
} from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const discordSetup: ProviderSetup = {
  title: {
    id: 'admin.integrationProviders.discord.setup.title',
    defaultMessage: 'Connect your Discord server',
  },
  description: {
    id: 'admin.integrationProviders.discord.setup.description',
    defaultMessage:
      'Connect Discord to receive notifications when users submit feedback, when statuses change, and when comments are added.',
  },
  summary: {
    id: 'admin.integrationProviders.discord.setup.summary',
    defaultMessage: 'Send notifications to your Discord server channels.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.discord.setup.step1',
      defaultMessage:
        'Click <b>Connect Discord</b> to add the Quackback bot to your Discord server.',
    },
    {
      id: 'admin.integrationProviders.discord.setup.step2',
      defaultMessage:
        'Select which text channel notifications should be posted to. The bot needs access to the channel.',
    },
    SETUP_WORDS.chooseNotificationEvents,
  ],
}
