/**
 * Integration settings registry (IF WO-6). ONE entry per provider drives the
 * single dynamic `$type` settings route, replacing 25 near-identical route
 * files. Each entry supplies only what varies per provider: catalog metadata,
 * brand icon, connect/disconnect actions, the not-connected setup copy, and
 * (when connected) a capability configuration panel. Everything
 * shared (the header, platform-credentials dialog, health panel, and setup
 * card chrome) lives in the route itself.
 *
 * Config panels and connection actions are `React.lazy` so opening one
 * provider's settings page never pulls the other 24 providers' panels into the
 * bundle. (Per-provider colocation of these entries into `<provider>/` happens
 * in WO-11.)
 */
import { lazy, type ComponentType, type ReactNode } from 'react'
import type { ProviderSetup } from './provider-setup'
import { CustomerContextConfig } from './shared/customer-context-config'
import type { IntegrationCatalogEntry } from '@/lib/shared/integration-types'
import type { NotificationChannel } from '@/components/admin/settings/integrations/shared/notification-channel-router'
import type { IntegrationHealth } from './integration-health-panel'
import { getIntegrationIcon } from './integration-ui'

// Catalogs (metadata: name/description/iconBg/docsUrl/platformCredentialFields/settingsPath).
import * as catalogs from '@/lib/shared/integration-catalog'
import { asanaSetup } from '@/integrations/asana/ui/asana-setup'
import { azureDevopsSetup } from '@/integrations/azure-devops/ui/azure-devops-setup'
import { clickupSetup } from '@/integrations/clickup/ui/clickup-setup'
import { discordSetup } from '@/integrations/discord/ui/discord-setup'
import { freshdeskSetup } from '@/integrations/freshdesk/ui/freshdesk-setup'
import { githubSetup } from '@/integrations/github/ui/github-setup'
import { gitlabSetup } from '@/integrations/gitlab/ui/gitlab-setup'
import { hubspotSetup } from '@/integrations/hubspot/ui/hubspot-setup'
import { intercomSetup } from '@/integrations/intercom/ui/intercom-setup'
import { jiraSetup } from '@/integrations/jira/ui/jira-setup'
import { linearSetup } from '@/integrations/linear/ui/linear-setup'
import { makeSetup } from '@/integrations/make/ui/make-setup'
import { mondaySetup } from '@/integrations/monday/ui/monday-setup'
import { n8nSetup } from '@/integrations/n8n/ui/n8n-setup'
import { notionSetup } from '@/integrations/notion/ui/notion-setup'
import { ntfySetup } from '@/integrations/ntfy/ui/ntfy-setup'
import { salesforceSetup } from '@/integrations/salesforce/ui/salesforce-setup'
import { segmentSetup } from '@/integrations/segment/ui/segment-setup'
import { shortcutSetup } from '@/integrations/shortcut/ui/shortcut-setup'
import { slackSetup } from '@/integrations/slack/ui/slack-setup'
import { stripeSetup } from '@/integrations/stripe/ui/stripe-setup'
import { teamsSetup } from '@/integrations/teams/ui/teams-setup'
import { trelloSetup } from '@/integrations/trello/ui/trello-setup'
import { zapierSetup } from '@/integrations/zapier/ui/zapier-setup'
import { zendeskSetup } from '@/integrations/zendesk/ui/zendesk-setup'

/** The `integration` object returned by `fetchIntegrationByType`. */
export interface IntegrationSettingsData {
  id: string
  status: 'active' | 'paused' | 'pending' | 'disconnected' | null
  workspaceName?: string | null
  config: Record<string, string | number | boolean | null>
  eventMappings: { id: string; eventType: string; enabled: boolean }[]
  notificationChannels?: NotificationChannel[]
  health?: IntegrationHealth
}

/** Uniform call shape for every `<Provider>ConnectionActions` component. */
export type ConnectionActionsComponent = ComponentType<{
  integrationId?: string
  isConnected: boolean
}>

export interface IntegrationSettingsEntry {
  /** Registry/type id (underscore form, e.g. `azure_devops`). */
  type: string
  /** Catalog metadata. */
  catalog: IntegrationCatalogEntry
  /** Brand icon. */
  Icon: ComponentType<{ className?: string }>
  /** Connect / disconnect (or webhook / key) actions. */
  ConnectionActions: ConnectionActionsComponent
  /** The not-connected copy: the setup card and the line under the title. */
  setup: ProviderSetup
  /** Connected-state capability configuration. */
  renderConfig?: (ctx: { integration: IntegrationSettingsData; isConnected: boolean }) => ReactNode
  /** Override the "Connected to X" workspace label (e.g. azure_devops → organizationName). */
  getWorkspaceName?: (integration: IntegrationSettingsData) => string | null | undefined
  /**
   * The connect step needs typed input (a URL, key or token), so it renders in
   * the setup card rather than as a single header button.
   */
  connectForm?: boolean
}

/** Segment has no icon registered in `INTEGRATION_UI` (it isn't a tracker or a
 * feedback source badge) - its route renders an inline "S" glyph instead of a
 * brand icon component. We keep that glyph here as a component so it fits the
 * `Icon: ComponentType<{ className?: string }>` shape the rest of the registry
 * expects. */
function SegmentIcon({ className }: { className?: string }) {
  return (
    <span className={className} aria-hidden="true">
      S
    </span>
  )
}

// React.lazy remembers a rejected import. Keep its handles for one page mount,
// above both Suspense boundaries. A route reset can then retry each download
// once, even when the connection actions load inside a suspended config panel.
export function createIntegrationSettings(): Record<string, IntegrationSettingsEntry> {
  // ── lazy per-provider components ────────────────────────────────────────────
  // Config panels (connected state). Prop shapes differ per provider, so each is
  // wired through its entry's renderConfig; the route wraps them in one Suspense.

  const AsanaConfig = lazy(() =>
    import('@/integrations/asana/ui/asana-config').then((m) => ({ default: m.AsanaConfig }))
  )
  const AzureDevOpsConfig = lazy(() =>
    import('@/integrations/azure-devops/ui/azure-devops-config').then((m) => ({
      default: m.AzureDevOpsConfig,
    }))
  )
  const ClickUpConfig = lazy(() =>
    import('@/integrations/clickup/ui/clickup-config').then((m) => ({ default: m.ClickUpConfig }))
  )
  const DiscordConfig = lazy(() =>
    import('@/integrations/discord/ui/discord-config').then((m) => ({ default: m.DiscordConfig }))
  )
  const GitHubConfig = lazy(() =>
    import('@/integrations/github/ui/github-config').then((m) => ({ default: m.GitHubConfig }))
  )
  const GitLabConfig = lazy(() =>
    import('@/integrations/gitlab/ui/gitlab-config').then((m) => ({ default: m.GitLabConfig }))
  )
  const JiraConfig = lazy(() =>
    import('@/integrations/jira/ui/jira-config').then((m) => ({ default: m.JiraConfig }))
  )
  const LinearConfig = lazy(() =>
    import('@/integrations/linear/ui/linear-config').then((m) => ({ default: m.LinearConfig }))
  )
  const MakeConfig = lazy(() =>
    import('@/integrations/make/ui/make-config').then((m) => ({ default: m.MakeConfig }))
  )
  const MondayConfig = lazy(() =>
    import('@/integrations/monday/ui/monday-config').then((m) => ({ default: m.MondayConfig }))
  )
  const N8nConfig = lazy(() =>
    import('@/integrations/n8n/ui/n8n-config').then((m) => ({ default: m.N8nConfig }))
  )
  const NotionConfig = lazy(() =>
    import('@/integrations/notion/ui/notion-config').then((m) => ({ default: m.NotionConfig }))
  )
  const NtfyConfig = lazy(() =>
    import('@/integrations/ntfy/ui/ntfy-config').then((m) => ({ default: m.NtfyConfig }))
  )
  const ShortcutConfig = lazy(() =>
    import('@/integrations/shortcut/ui/shortcut-config').then((m) => ({
      default: m.ShortcutConfig,
    }))
  )
  const SlackConfig = lazy(() =>
    import('@/integrations/slack/ui/slack-config').then((m) => ({ default: m.SlackConfig }))
  )
  const TeamsConfig = lazy(() =>
    import('@/integrations/teams/ui/teams-config').then((m) => ({ default: m.TeamsConfig }))
  )
  const TrelloConfig = lazy(() =>
    import('@/integrations/trello/ui/trello-config').then((m) => ({ default: m.TrelloConfig }))
  )
  const ZapierConfig = lazy(() =>
    import('@/integrations/zapier/ui/zapier-config').then((m) => ({ default: m.ZapierConfig }))
  )

  // Connection-actions (uniform {integrationId?, isConnected} shape).
  const AsanaConnectionActions = lazy(() =>
    import('@/integrations/asana/ui/asana-connection-actions').then((m) => ({
      default: m.AsanaConnectionActions,
    }))
  )
  const AzureDevOpsConnectionActions = lazy(() =>
    import('@/integrations/azure-devops/ui/azure-devops-connection-actions').then((m) => ({
      default: m.AzureDevOpsConnectionActions,
    }))
  )
  const ClickUpConnectionActions = lazy(() =>
    import('@/integrations/clickup/ui/clickup-connection-actions').then((m) => ({
      default: m.ClickUpConnectionActions,
    }))
  )
  const DiscordConnectionActions = lazy(() =>
    import('@/integrations/discord/ui/discord-connection-actions').then((m) => ({
      default: m.DiscordConnectionActions,
    }))
  )
  const FreshdeskConnectionActions = lazy(() =>
    import('@/integrations/freshdesk/ui/freshdesk-connection-actions').then((m) => ({
      default: m.FreshdeskConnectionActions,
    }))
  )
  const GitHubConnectionActions = lazy(() =>
    import('@/integrations/github/ui/github-connection-actions').then((m) => ({
      default: m.GitHubConnectionActions,
    }))
  )
  const GitLabConnectionActions = lazy(() =>
    import('@/integrations/gitlab/ui/gitlab-connection-actions').then((m) => ({
      default: m.GitLabConnectionActions,
    }))
  )
  const HubSpotConnectionActions = lazy(() =>
    import('@/integrations/hubspot/ui/hubspot-connection-actions').then((m) => ({
      default: m.HubSpotConnectionActions,
    }))
  )
  const IntercomConnectionActions = lazy(() =>
    import('@/integrations/intercom/ui/intercom-connection-actions').then((m) => ({
      default: m.IntercomConnectionActions,
    }))
  )
  const JiraConnectionActions = lazy(() =>
    import('@/integrations/jira/ui/jira-connection-actions').then((m) => ({
      default: m.JiraConnectionActions,
    }))
  )
  const LinearConnectionActions = lazy(() =>
    import('@/integrations/linear/ui/linear-connection-actions').then((m) => ({
      default: m.LinearConnectionActions,
    }))
  )
  const MakeConnectionActions = lazy(() =>
    import('@/integrations/make/ui/make-connection-actions').then((m) => ({
      default: m.MakeConnectionActions,
    }))
  )
  const MondayConnectionActions = lazy(() =>
    import('@/integrations/monday/ui/monday-connection-actions').then((m) => ({
      default: m.MondayConnectionActions,
    }))
  )
  const N8nConnectionActions = lazy(() =>
    import('@/integrations/n8n/ui/n8n-connection-actions').then((m) => ({
      default: m.N8nConnectionActions,
    }))
  )
  const NotionConnectionActions = lazy(() =>
    import('@/integrations/notion/ui/notion-connection-actions').then((m) => ({
      default: m.NotionConnectionActions,
    }))
  )
  const NtfyConnectionActions = lazy(() =>
    import('@/integrations/ntfy/ui/ntfy-connection-actions').then((m) => ({
      default: m.NtfyConnectionActions,
    }))
  )
  const SalesforceConnectionActions = lazy(() =>
    import('@/integrations/salesforce/ui/salesforce-connection-actions').then((m) => ({
      default: m.SalesforceConnectionActions,
    }))
  )
  const SegmentConnectionActions = lazy(() =>
    import('@/integrations/segment/ui/segment-connection-actions').then((m) => ({
      default: m.SegmentConnectionActions,
    }))
  )
  const ShortcutConnectionActions = lazy(() =>
    import('@/integrations/shortcut/ui/shortcut-connection-actions').then((m) => ({
      default: m.ShortcutConnectionActions,
    }))
  )
  const SlackConnectionActions = lazy(() =>
    import('@/integrations/slack/ui/slack-connection-actions').then((m) => ({
      default: m.SlackConnectionActions,
    }))
  )
  const StripeConnectionActions = lazy(() =>
    import('@/integrations/stripe/ui/stripe-connection-actions').then((m) => ({
      default: m.StripeConnectionActions,
    }))
  )
  const TeamsConnectionActions = lazy(() =>
    import('@/integrations/teams/ui/teams-connection-actions').then((m) => ({
      default: m.TeamsConnectionActions,
    }))
  )
  const TrelloConnectionActions = lazy(() =>
    import('@/integrations/trello/ui/trello-connection-actions').then((m) => ({
      default: m.TrelloConnectionActions,
    }))
  )
  const ZapierConnectionActions = lazy(() =>
    import('@/integrations/zapier/ui/zapier-connection-actions').then((m) => ({
      default: m.ZapierConnectionActions,
    }))
  )
  const ZendeskConnectionActions = lazy(() =>
    import('@/integrations/zendesk/ui/zendesk-connection-actions').then((m) => ({
      default: m.ZendeskConnectionActions,
    }))
  )

  return {
    asana: {
      type: 'asana',
      catalog: catalogs.asanaCatalog,
      Icon: getIntegrationIcon('asana')!,
      ConnectionActions: AsanaConnectionActions,
      setup: asanaSetup,
      renderConfig: ({ integration, isConnected }) => (
        <AsanaConfig
          integrationId={integration.id}
          initialConfig={integration.config}
          initialEventMappings={integration.eventMappings}
          enabled={isConnected}
        />
      ),
    },

    azure_devops: {
      type: 'azure_devops',
      connectForm: true,
      catalog: catalogs.azureDevOpsCatalog,
      Icon: getIntegrationIcon('azure_devops')!,
      ConnectionActions: AzureDevOpsConnectionActions,
      setup: azureDevopsSetup,
      renderConfig: ({ integration, isConnected }) => (
        <AzureDevOpsConfig
          integrationId={integration.id}
          initialConfig={integration.config}
          initialEventMappings={integration.eventMappings}
          enabled={isConnected}
        />
      ),
      getWorkspaceName: (integration) =>
        (integration.config.organizationName as string | undefined) ?? undefined,
    },

    clickup: {
      type: 'clickup',
      catalog: catalogs.clickupCatalog,
      Icon: getIntegrationIcon('clickup')!,
      ConnectionActions: ClickUpConnectionActions,
      setup: clickupSetup,
      renderConfig: ({ integration, isConnected }) => (
        <ClickUpConfig
          integrationId={integration.id}
          initialConfig={integration.config}
          initialEventMappings={integration.eventMappings}
          enabled={isConnected}
        />
      ),
    },

    discord: {
      type: 'discord',
      catalog: catalogs.discordCatalog,
      Icon: getIntegrationIcon('discord')!,
      ConnectionActions: DiscordConnectionActions,
      setup: discordSetup,
      renderConfig: ({ integration, isConnected }) => (
        <DiscordConfig
          integrationId={integration.id}
          initialConfig={integration.config}
          initialEventMappings={integration.eventMappings}
          notificationChannels={integration.notificationChannels}
          enabled={isConnected}
        />
      ),
    },

    freshdesk: {
      type: 'freshdesk',
      connectForm: true,
      catalog: catalogs.freshdeskCatalog,
      Icon: getIntegrationIcon('freshdesk')!,
      ConnectionActions: FreshdeskConnectionActions,
      setup: freshdeskSetup,
      renderConfig: ({ integration, isConnected }) => (
        <CustomerContextConfig
          provider="freshdesk"
          settings={integration.config.fieldSync}
          integrationId={integration.id}
          enabled={isConnected}
        />
      ),
    },

    github: {
      type: 'github',
      catalog: catalogs.githubCatalog,
      Icon: getIntegrationIcon('github')!,
      ConnectionActions: GitHubConnectionActions,
      setup: githubSetup,
      renderConfig: ({ integration, isConnected }) => (
        <GitHubConfig
          integrationId={integration.id}
          initialConfig={integration.config}
          initialEventMappings={integration.eventMappings}
          enabled={isConnected}
        />
      ),
    },

    gitlab: {
      type: 'gitlab',
      catalog: catalogs.gitlabCatalog,
      Icon: getIntegrationIcon('gitlab')!,
      ConnectionActions: GitLabConnectionActions,
      setup: gitlabSetup,
      renderConfig: ({ integration, isConnected }) => (
        <GitLabConfig
          integrationId={integration.id}
          initialConfig={(integration.config ?? {}) as { channelId?: string }}
          initialEventMappings={integration.eventMappings}
          enabled={isConnected}
        />
      ),
    },

    hubspot: {
      type: 'hubspot',
      catalog: catalogs.hubspotCatalog,
      Icon: getIntegrationIcon('hubspot')!,
      ConnectionActions: HubSpotConnectionActions,
      setup: hubspotSetup,
      renderConfig: ({ integration, isConnected }) => (
        <CustomerContextConfig
          provider="hubspot"
          settings={integration.config.fieldSync}
          integrationId={integration.id}
          enabled={isConnected}
        />
      ),
    },

    intercom: {
      type: 'intercom',
      catalog: catalogs.intercomCatalog,
      Icon: getIntegrationIcon('intercom')!,
      ConnectionActions: IntercomConnectionActions,
      setup: intercomSetup,
      renderConfig: ({ integration, isConnected }) => (
        <CustomerContextConfig
          provider="intercom"
          settings={integration.config.fieldSync}
          integrationId={integration.id}
          enabled={isConnected}
        />
      ),
    },

    jira: {
      type: 'jira',
      catalog: catalogs.jiraCatalog,
      Icon: getIntegrationIcon('jira')!,
      ConnectionActions: JiraConnectionActions,
      setup: jiraSetup,
      renderConfig: ({ integration, isConnected }) => (
        <JiraConfig
          integrationId={integration.id}
          initialConfig={integration.config}
          initialEventMappings={integration.eventMappings}
          enabled={isConnected}
        />
      ),
    },

    linear: {
      type: 'linear',
      catalog: catalogs.linearCatalog,
      Icon: getIntegrationIcon('linear')!,
      ConnectionActions: LinearConnectionActions,
      setup: linearSetup,
      renderConfig: ({ integration, isConnected }) => (
        <LinearConfig
          integrationId={integration.id}
          initialConfig={integration.config}
          initialEventMappings={integration.eventMappings}
          enabled={isConnected}
        />
      ),
    },

    make: {
      type: 'make',
      connectForm: true,
      catalog: catalogs.makeCatalog,
      Icon: getIntegrationIcon('make')!,
      ConnectionActions: MakeConnectionActions,
      setup: makeSetup,
      renderConfig: ({ integration, isConnected }) => (
        <MakeConfig
          integrationId={integration.id}
          initialEventMappings={integration.eventMappings}
          enabled={isConnected}
        />
      ),
    },

    monday: {
      type: 'monday',
      catalog: catalogs.mondayCatalog,
      Icon: getIntegrationIcon('monday')!,
      ConnectionActions: MondayConnectionActions,
      setup: mondaySetup,
      renderConfig: ({ integration, isConnected }) => (
        <MondayConfig
          integrationId={integration.id}
          initialConfig={(integration.config ?? {}) as { boardId?: string }}
          initialEventMappings={integration.eventMappings}
          enabled={isConnected}
        />
      ),
    },

    n8n: {
      type: 'n8n',
      connectForm: true,
      catalog: catalogs.n8nCatalog,
      Icon: getIntegrationIcon('n8n')!,
      ConnectionActions: N8nConnectionActions,
      setup: n8nSetup,
      renderConfig: ({ integration, isConnected }) => (
        <N8nConfig
          integrationId={integration.id}
          initialEventMappings={integration.eventMappings}
          enabled={isConnected}
        />
      ),
    },

    notion: {
      type: 'notion',
      catalog: catalogs.notionCatalog,
      Icon: getIntegrationIcon('notion')!,
      ConnectionActions: NotionConnectionActions,
      setup: notionSetup,
      renderConfig: ({ integration, isConnected }) => (
        <NotionConfig
          integrationId={integration.id}
          initialConfig={integration.config}
          initialEventMappings={integration.eventMappings}
          enabled={isConnected}
        />
      ),
    },

    ntfy: {
      type: 'ntfy',
      connectForm: true,
      catalog: catalogs.ntfyCatalog,
      Icon: getIntegrationIcon('ntfy')!,
      ConnectionActions: NtfyConnectionActions,
      setup: ntfySetup,
      renderConfig: ({ integration, isConnected }) => (
        <NtfyConfig
          integrationId={integration.id}
          initialEventMappings={integration.eventMappings}
          enabled={isConnected}
        />
      ),
    },

    salesforce: {
      type: 'salesforce',
      catalog: catalogs.salesforceCatalog,
      Icon: getIntegrationIcon('salesforce')!,
      ConnectionActions: SalesforceConnectionActions,
      setup: salesforceSetup,
      renderConfig: ({ integration, isConnected }) => (
        <CustomerContextConfig
          provider="salesforce"
          settings={integration.config.fieldSync}
          integrationId={integration.id}
          enabled={isConnected}
        />
      ),
    },

    // NOTE: segment's route diverges from the standard shape in three ways,
    // preserved here: (1) no `getIntegrationIcon` entry exists for segment (it's
    // neither a tracker nor a feedback-source badge in integration-ui.tsx), so
    // its route renders an inline "S" glyph rather than a brand icon - wrapped
    // in `SegmentIcon` above to fit the `Icon` contract; (2) it has no config
    // panel and no `PlatformCredentialsDialog`/credentials button at all, just
    // connect/disconnect actions; (3) "connected" for segment covers both
    // `active` and `paused` status (same as the header's own isConnected/isPaused
    // union elsewhere, so no divergence in the shared route's rendering).
    segment: {
      type: 'segment',
      connectForm: true,
      catalog: catalogs.segmentCatalog,
      Icon: SegmentIcon,
      ConnectionActions: SegmentConnectionActions,
      setup: segmentSetup,
    },

    shortcut: {
      type: 'shortcut',
      connectForm: true,
      catalog: catalogs.shortcutCatalog,
      Icon: getIntegrationIcon('shortcut')!,
      ConnectionActions: ShortcutConnectionActions,
      setup: shortcutSetup,
      renderConfig: ({ integration, isConnected }) => (
        <ShortcutConfig
          integrationId={integration.id}
          initialConfig={integration.config}
          initialEventMappings={integration.eventMappings}
          enabled={isConnected}
        />
      ),
    },

    slack: {
      type: 'slack',
      catalog: catalogs.slackCatalog,
      Icon: getIntegrationIcon('slack')!,
      ConnectionActions: SlackConnectionActions,
      setup: slackSetup,
      renderConfig: ({ integration, isConnected }) => (
        <SlackConfig
          integrationId={integration.id}
          initialConfig={integration.config}
          initialEventMappings={integration.eventMappings}
          notificationChannels={integration.notificationChannels}
          enabled={isConnected}
        />
      ),
    },

    stripe: {
      type: 'stripe',
      connectForm: true,
      catalog: catalogs.stripeCatalog,
      Icon: getIntegrationIcon('stripe')!,
      ConnectionActions: StripeConnectionActions,
      setup: stripeSetup,
      renderConfig: ({ integration, isConnected }) => (
        <CustomerContextConfig
          provider="stripe"
          settings={integration.config.fieldSync}
          integrationId={integration.id}
          enabled={isConnected}
        />
      ),
    },

    teams: {
      type: 'teams',
      catalog: catalogs.teamsCatalog,
      Icon: getIntegrationIcon('teams')!,
      ConnectionActions: TeamsConnectionActions,
      setup: teamsSetup,
      renderConfig: ({ integration, isConnected }) => (
        <TeamsConfig
          integrationId={integration.id}
          initialConfig={integration.config}
          initialEventMappings={integration.eventMappings}
          enabled={isConnected}
        />
      ),
    },

    trello: {
      type: 'trello',
      catalog: catalogs.trelloCatalog,
      Icon: getIntegrationIcon('trello')!,
      ConnectionActions: TrelloConnectionActions,
      setup: trelloSetup,
      renderConfig: ({ integration, isConnected }) => (
        <TrelloConfig
          integrationId={integration.id}
          initialConfig={integration.config}
          initialEventMappings={integration.eventMappings}
          enabled={isConnected}
        />
      ),
    },

    zapier: {
      type: 'zapier',
      connectForm: true,
      catalog: catalogs.zapierCatalog,
      Icon: getIntegrationIcon('zapier')!,
      ConnectionActions: ZapierConnectionActions,
      setup: zapierSetup,
      renderConfig: ({ integration, isConnected }) => (
        <ZapierConfig
          integrationId={integration.id}
          initialEventMappings={integration.eventMappings}
          enabled={isConnected}
        />
      ),
    },

    zendesk: {
      type: 'zendesk',
      connectForm: true,
      catalog: catalogs.zendeskCatalog,
      Icon: getIntegrationIcon('zendesk')!,
      ConnectionActions: ZendeskConnectionActions,
      setup: zendeskSetup,
      renderConfig: ({ integration, isConnected }) => (
        <CustomerContextConfig
          provider="zendesk"
          settings={integration.config.fieldSync}
          integrationId={integration.id}
          enabled={isConnected}
        />
      ),
    },
  }
}

/** Shared metadata for lookups that do not mount the settings page. */
export const INTEGRATION_SETTINGS = createIntegrationSettings()

/** Look up a provider's settings entry by type (underscore form). */
export function getIntegrationSettingsEntry(type: string): IntegrationSettingsEntry | undefined {
  return INTEGRATION_SETTINGS[type]
}
