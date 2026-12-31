import {
  SETUP_WORDS,
  type ProviderSetup,
} from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const intercomSetup: ProviderSetup = {
  title: {
    id: 'admin.integrationProviders.intercom.setup.title',
    defaultMessage: 'Connect your Intercom account',
  },
  description: {
    id: 'admin.integrationProviders.intercom.setup.description',
    defaultMessage:
      'Connect Intercom to enrich feedback with customer context like company, plan, and tags.',
  },
  summary: {
    id: 'admin.integrationProviders.intercom.setup.summary',
    defaultMessage: 'Show Intercom contact details, such as plan and company, next to feedback.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.intercom.setup.step1',
      defaultMessage:
        'Connect your Intercom account to authorize read-only access to contact data.',
    },
    SETUP_WORDS.openContext,
    {
      id: 'admin.integrationProviders.intercom.setup.step2',
      defaultMessage:
        'Customer context (company, plan, tags) appears alongside their feedback to help you prioritize.',
    },
  ],
}
