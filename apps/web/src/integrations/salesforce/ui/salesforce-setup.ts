import {
  SETUP_WORDS,
  type ProviderSetup,
} from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const salesforceSetup: ProviderSetup = {
  title: {
    id: 'admin.integrationProviders.salesforce.setup.title',
    defaultMessage: 'Connect Salesforce',
  },
  description: {
    id: 'admin.integrationProviders.salesforce.setup.description',
    defaultMessage: 'Connect Salesforce to see customer and account details alongside feedback.',
  },
  summary: {
    id: 'admin.integrationProviders.salesforce.setup.summary',
    defaultMessage: 'See customer and account details from Salesforce.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.salesforce.setup.step1',
      defaultMessage:
        'Configure your Salesforce <b>Connected App credentials</b> in the platform settings.',
    },
    {
      id: 'admin.integrationProviders.salesforce.setup.step2',
      defaultMessage:
        'Click <b>Connect Salesforce</b> to authorize Quackback with your Salesforce org.',
    },
    SETUP_WORDS.lookupByEmail,
  ],
}
