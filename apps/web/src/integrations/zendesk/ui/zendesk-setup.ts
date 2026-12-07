import {
  SETUP_WORDS,
  type ProviderSetup,
} from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const zendeskSetup: ProviderSetup = {
  title: {
    id: 'admin.integrationProviders.zendesk.setup.title',
    defaultMessage: 'Connect your Zendesk account',
  },
  description: {
    id: 'admin.integrationProviders.zendesk.setup.description',
    defaultMessage:
      'Connect Zendesk to enrich feedback with support context like organization, role, and tags.',
  },
  summary: {
    id: 'admin.integrationProviders.zendesk.setup.summary',
    defaultMessage: 'Link Zendesk tickets to feedback posts and surface customer context.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.zendesk.setup.step1',
      defaultMessage: 'Connect your Zendesk account to authorize read-only access to user data.',
    },
    SETUP_WORDS.openContext,
    {
      id: 'admin.integrationProviders.zendesk.setup.step2',
      defaultMessage:
        'Support context (organization, role, tags) appears alongside their feedback.',
    },
  ],
}
