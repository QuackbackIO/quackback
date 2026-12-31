import {
  SETUP_WORDS,
  type ProviderSetup,
} from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const freshdeskSetup: ProviderSetup = {
  title: {
    id: 'admin.integrationProviders.freshdesk.setup.title',
    defaultMessage: 'Connect Freshdesk',
  },
  description: {
    id: 'admin.integrationProviders.freshdesk.setup.description',
    defaultMessage:
      'Connect Freshdesk to see contact details and open the customer’s Freshdesk profile.',
  },
  summary: {
    id: 'admin.integrationProviders.freshdesk.setup.summary',
    defaultMessage: 'Look up customer contact details and Freshdesk profiles.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.freshdesk.setup.step1',
      defaultMessage: 'Find your <b>API key</b> in your Freshdesk profile settings.',
    },
    {
      id: 'admin.integrationProviders.freshdesk.setup.step2',
      defaultMessage:
        'Enter your Freshdesk subdomain and API key below, then click <b>Save</b>. Quackback will verify the connection.',
    },
    SETUP_WORDS.lookupByEmail,
  ],
}
