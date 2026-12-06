import {
  SETUP_WORDS,
  type ProviderSetup,
} from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const hubspotSetup: ProviderSetup = {
  title: {
    id: 'admin.integrationProviders.hubspot.setup.title',
    defaultMessage: 'Connect your HubSpot account',
  },
  description: {
    id: 'admin.integrationProviders.hubspot.setup.description',
    defaultMessage:
      'Connect HubSpot to enrich feedback with CRM context like company, deal value, and lifecycle stage.',
  },
  summary: {
    id: 'admin.integrationProviders.hubspot.setup.summary',
    defaultMessage: 'Enrich feedback with HubSpot contact data and deal value.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.hubspot.setup.step1',
      defaultMessage:
        'Connect your HubSpot account to authorize read-only access to contact and deal data.',
    },
    SETUP_WORDS.openContext,
    {
      id: 'admin.integrationProviders.hubspot.setup.step2',
      defaultMessage:
        'CRM context (company, deal value, lifecycle stage) appears alongside their feedback to help you prioritize by revenue impact.',
    },
  ],
}
