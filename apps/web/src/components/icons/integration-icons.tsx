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
export const GitHubIcon = integrationIcon('github')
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
