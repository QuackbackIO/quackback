import type { ProviderSetup } from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const zapierSetup: ProviderSetup = {
  title: { id: 'admin.integrationProviders.zapier.setup.title', defaultMessage: 'Connect Zapier' },
  description: {
    id: 'admin.integrationProviders.zapier.setup.description',
    defaultMessage:
      'Connect Zapier to trigger automated workflows when users submit feedback, when statuses change, and when comments are added.',
  },
  summary: {
    id: 'admin.integrationProviders.zapier.setup.summary',
    defaultMessage: 'Connect Quackback to 6,000+ apps with Zapier automations.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.zapier.setup.step1',
      defaultMessage:
        'Create a new Zap in Zapier and add a <b>Webhooks by Zapier</b> trigger with <b>Catch Hook</b>.',
    },
    {
      id: 'admin.integrationProviders.zapier.setup.step2',
      defaultMessage:
        'Copy the webhook URL from Zapier and paste it below, then click <b>Save</b>. Quackback will send a test payload.',
    },
    {
      id: 'admin.integrationProviders.zapier.setup.step3',
      defaultMessage:
        'Choose which events should trigger your Zap, then continue building your workflow in Zapier.',
    },
  ],
}
