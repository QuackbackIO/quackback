import type { ProviderSetup } from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const makeSetup: ProviderSetup = {
  title: { id: 'admin.integrationProviders.make.setup.title', defaultMessage: 'Connect Make' },
  description: {
    id: 'admin.integrationProviders.make.setup.description',
    defaultMessage:
      'Connect Make (formerly Integromat) to trigger automation scenarios when users submit feedback, when statuses change, and when comments are added.',
  },
  summary: {
    id: 'admin.integrationProviders.make.setup.summary',
    defaultMessage: 'Connect Quackback to Make (formerly Integromat) automation scenarios.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.make.setup.step1',
      defaultMessage:
        'Create a new scenario in Make and add a <b>Webhooks</b> module as the trigger.',
    },
    {
      id: 'admin.integrationProviders.make.setup.step2',
      defaultMessage:
        'Copy the webhook URL and paste it below, then click <b>Save</b>. Quackback will send a test payload.',
    },
    {
      id: 'admin.integrationProviders.make.setup.step3',
      defaultMessage:
        'Choose which events should trigger your scenario, then continue building in Make.',
    },
  ],
}
