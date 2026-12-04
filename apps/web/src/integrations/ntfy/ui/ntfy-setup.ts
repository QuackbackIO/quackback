import type { ProviderSetup } from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const ntfySetup: ProviderSetup = {
  title: { id: 'admin.integrationProviders.ntfy.setup.title', defaultMessage: 'Connect ntfy' },
  description: {
    id: 'admin.integrationProviders.ntfy.setup.description',
    defaultMessage:
      'Connect ntfy to receive instant push notifications when users submit feedback, statuses change, and comments are added.',
  },
  summary: {
    id: 'admin.integrationProviders.ntfy.setup.summary',
    defaultMessage:
      'Send push notifications to ntfy.sh or your self-hosted ntfy server when feedback events occur.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.ntfy.setup.step1',
      defaultMessage:
        'Create a topic on <b>ntfy.sh</b> or your self-hosted ntfy server. Copy the full topic URL (e.g. <code>https://ntfy.sh/my-alerts</code>).',
    },
    {
      id: 'admin.integrationProviders.ntfy.setup.step2',
      defaultMessage:
        'Paste the topic URL below. If your topic is protected, add an access token too. Click <b>Save</b>. Quackback will send a test notification to verify the channel.',
    },
    {
      id: 'admin.integrationProviders.ntfy.setup.step3',
      defaultMessage:
        'Choose which events should trigger notifications, then install the ntfy app on your devices and subscribe to your topic.',
    },
  ],
}
