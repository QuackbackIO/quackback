import { INLINE_LINK } from '@/components/admin/settings/inline-link'
import { NewTabHint } from '@/components/ui/button'
import type { ProviderSetup } from '@/components/admin/settings/integrations/provider-setup'

/** The not-connected copy of the provider's settings page. */
export const azureDevopsSetup: ProviderSetup = {
  title: {
    id: 'admin.integrationProviders.azureDevOps.setup.title',
    defaultMessage: 'Connect Azure DevOps',
  },
  description: {
    id: 'admin.integrationProviders.azureDevOps.setup.description',
    defaultMessage:
      "Connect Azure DevOps to automatically create work items from feedback posts, keeping your team's workflow in sync.",
  },
  summary: {
    id: 'admin.integrationProviders.azureDevOps.setup.summary',
    defaultMessage: 'Create and link Azure DevOps work items from feedback posts.',
  },
  steps: [
    {
      id: 'admin.integrationProviders.azureDevOps.setup.step1',
      defaultMessage:
        'Create a <link>Personal access token</link> in Azure DevOps with <b>Work Items (Read & Write)</b> scope.',
    },
    {
      id: 'admin.integrationProviders.azureDevOps.setup.step2',
      defaultMessage:
        'Enter your organization URL and PAT below, then click <b>Connect</b>. Quackback will verify access to your organization.',
    },
    {
      id: 'admin.integrationProviders.azureDevOps.setup.step3',
      defaultMessage:
        'Select which project and work item type to use, then enable the events that should trigger work item creation.',
    },
  ],
  values: {
    link: (chunks) => (
      <a
        href="https://learn.microsoft.com/en-us/azure/devops/organizations/accounts/use-personal-access-tokens-to-authenticate"
        target="_blank"
        rel="noopener noreferrer"
        className={INLINE_LINK}
      >
        {chunks}
        <NewTabHint />
      </a>
    ),
  },
}
