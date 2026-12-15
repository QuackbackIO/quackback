import type { ComponentType } from 'react'

interface IconProps {
  className?: string
}

// The directory shows all these icons together. Keep their paths in a single
// cacheable resource shared by the directory and the individual settings pages.
function integrationIcon(id: string) {
  return function IntegrationIcon({ className }: IconProps) {
    return (
      <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <use href={'/integration-icons.svg#' + id} />
      </svg>
    )
  }
}

export const AsanaIcon = integrationIcon('asana')
export const AzureDevOpsIcon = integrationIcon('azure_devops')
export const ClickUpIcon = integrationIcon('clickup')
export const DiscordIcon = integrationIcon('discord')
export const HubSpotIcon = integrationIcon('hubspot')
export const IntercomIcon = integrationIcon('intercom')
export const JiraIcon = integrationIcon('jira')
export const LinearIcon = integrationIcon('linear')
export const ShortcutIcon = integrationIcon('shortcut')
export const SlackIcon = integrationIcon('slack')
export const TeamsIcon = integrationIcon('teams')
export const ZapierIcon = integrationIcon('zapier')
export const ZendeskIcon = integrationIcon('zendesk')
export const NotionIcon = integrationIcon('notion')
export const TrelloIcon = integrationIcon('trello')
export const GitLabIcon = integrationIcon('gitlab')
export const StripeIcon = integrationIcon('stripe')
export const MondayIcon = integrationIcon('monday')
export const FreshdeskIcon = integrationIcon('freshdesk')
export const SalesforceIcon = integrationIcon('salesforce')
export const N8nIcon = integrationIcon('n8n')
export const MakeIcon = integrationIcon('make')
export const NtfyIcon = integrationIcon('ntfy')

// Channels uses this one mark on its own. Avoid fetching the full directory sprite there.
export function GitHubIcon({ className }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
    </svg>
  )
}

/** Lookup map: integration ID → icon component */
export const INTEGRATION_ICON_MAP: Record<string, ComponentType<IconProps>> = {
  asana: AsanaIcon,
  azure_devops: AzureDevOpsIcon,
  clickup: ClickUpIcon,
  discord: DiscordIcon,
  github: GitHubIcon,
  hubspot: HubSpotIcon,
  intercom: IntercomIcon,
  jira: JiraIcon,
  linear: LinearIcon,
  shortcut: ShortcutIcon,
  slack: SlackIcon,
  teams: TeamsIcon,
  zapier: ZapierIcon,
  zendesk: ZendeskIcon,
  notion: NotionIcon,
  trello: TrelloIcon,
  gitlab: GitLabIcon,
  stripe: StripeIcon,
  monday: MondayIcon,
  freshdesk: FreshdeskIcon,
  salesforce: SalesforceIcon,
  n8n: N8nIcon,
  make: MakeIcon,
  ntfy: NtfyIcon,
}
