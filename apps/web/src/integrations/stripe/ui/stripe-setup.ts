import type { ProviderSetup } from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const stripeSetup: ProviderSetup = {
  title: { id: 'admin.integrationProviders.stripe.setup.title', defaultMessage: 'Connect Stripe' },
  description: {
    id: 'admin.integrationProviders.stripe.setup.description',
    defaultMessage: 'Connect Stripe to find customers by email and open their billing profile.',
  },
  summary: {
    id: 'admin.integrationProviders.stripe.setup.summary',
    defaultMessage: 'Find customers by email and open their billing profile.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.stripe.setup.step1',
      defaultMessage:
        'Create a <b>restricted API key</b> in your Stripe dashboard with read access to Customers.',
    },
    {
      id: 'admin.integrationProviders.stripe.setup.step2',
      defaultMessage:
        'Paste the API key below and click <b>Save</b>. Quackback will verify the connection.',
    },
    {
      id: 'admin.integrationProviders.stripe.setup.step3',
      defaultMessage:
        'Customer data will be automatically looked up by email when new feedback is submitted.',
    },
  ],
}
