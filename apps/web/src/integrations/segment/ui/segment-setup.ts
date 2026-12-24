import type { ProviderSetup } from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const segmentSetup: ProviderSetup = {
  title: {
    id: 'admin.integrationProviders.segment.setup.title',
    defaultMessage: 'Connect Segment',
  },
  description: {
    id: 'admin.integrationProviders.segment.setup.description',
    defaultMessage:
      'Verify signed identify events and optionally publish segment membership changes.',
  },
  summary: {
    id: 'admin.integrationProviders.segment.setup.summary',
    defaultMessage:
      'Sync user attributes from Segment into Quackback and push segment membership back.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.segment.setup.step1',
      defaultMessage: 'Copy the signing secret from your Segment source or destination.',
    },
    {
      id: 'admin.integrationProviders.segment.setup.step2',
      defaultMessage: 'Send identify events to <code>/api/integrations/segment/identify</code>.',
    },
    {
      id: 'admin.integrationProviders.segment.setup.step3',
      defaultMessage: 'Reconnect here whenever you rotate either secret.',
    },
  ],
}
