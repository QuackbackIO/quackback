import type { ProviderSetup } from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const n8nSetup: ProviderSetup = {
  title: { id: 'admin.integrationProviders.n8n.setup.title', defaultMessage: 'Connect n8n' },
  description: {
    id: 'admin.integrationProviders.n8n.setup.description',
    defaultMessage:
      'Connect n8n to trigger automated workflows when users submit feedback, when statuses change, and when comments are added.',
  },
  summary: {
    id: 'admin.integrationProviders.n8n.setup.summary',
    defaultMessage: 'Connect Quackback to your self-hosted n8n automation workflows.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.n8n.setup.step1',
      defaultMessage: 'Create a new workflow in n8n and add a <b>Webhook</b> trigger node.',
    },
    {
      id: 'admin.integrationProviders.n8n.setup.step2',
      defaultMessage:
        'Copy the production webhook URL and paste it below, then click <b>Save</b>. Quackback will send a test payload.',
    },
    {
      id: 'admin.integrationProviders.n8n.setup.step3',
      defaultMessage:
        'Choose which events should trigger your workflow, then continue building in n8n.',
    },
  ],
}
