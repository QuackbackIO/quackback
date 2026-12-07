import type { ProviderSetup } from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const notionSetup: ProviderSetup = {
  title: {
    id: 'admin.integrationProviders.notion.setup.title',
    defaultMessage: 'Connect your Notion workspace',
  },
  description: {
    id: 'admin.integrationProviders.notion.setup.description',
    defaultMessage:
      'Connect Notion to automatically create database items when users submit feedback. Link feedback to your product roadmap in Notion.',
  },
  summary: {
    id: 'admin.integrationProviders.notion.setup.summary',
    defaultMessage: 'Create database items in Notion from feedback.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.notion.setup.step1',
      defaultMessage:
        'Click <b>Connect Notion</b> to authorize Quackback with your Notion workspace.',
    },
    {
      id: 'admin.integrationProviders.notion.setup.step2',
      defaultMessage:
        'Select which database new feedback items should be created in. The database must have a Title property.',
    },
    {
      id: 'admin.integrationProviders.notion.setup.step3',
      defaultMessage:
        'Choose which events trigger new database items. You can change this at any time.',
    },
  ],
}
