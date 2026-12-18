import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/server'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { EMAIL_SENDER_HREF, buildAskDestinations } from '@/lib/shared/ask-destinations'
import { DOMAINS_PAGE_PERMISSIONS } from '@/lib/shared/domains-permissions'
import { CUSTOM_DOMAINS_HREF } from '@/lib/shared/portal-settings-tabs'
import {
  EMAIL_PAGE_PERMISSIONS,
  EMAIL_SENDING_PERMISSION,
} from '@/lib/shared/email-sending-permissions'
import { getFeatureFlags } from '@/lib/server/domains/settings/settings.service'
import { getCloudConfig } from '@/lib/server/domains/settings/cloud/cloud.service'
import { resolveMcpActor } from '../resolve-actor'
import type { McpAuthContext, McpScope } from '../types'
import {
  registerTool,
  requireScope,
  errorResult,
  compactJsonResult,
  heldPermissions,
  READ_ONLY,
} from './helpers'

/**
 * A page the tool links to and the permission its route opens to: one
 * permission, or any one of several for a page that opens to holders of any.
 */
type NavigationEntry = { href: string; scope: McpScope } & (
  { permission: PermissionKey } | { anyOf: readonly [PermissionKey, ...PermissionKey[]] }
)

/**
 * The permission to ask of this caller: the entry's own, or the first of its
 * `anyOf` they hold (the first listed when they hold none, so the refusal names
 * one).
 */
export function navigationPermission(
  entry: NavigationEntry,
  held: ReadonlySet<PermissionKey> | undefined
): PermissionKey {
  if ('permission' in entry) return entry.permission
  return entry.anyOf.find((p) => held?.has(p)) ?? entry.anyOf[0]
}

export const WORKSPACE_NAVIGATION = {
  general: {
    href: '/admin/settings/general',
    permission: PERMISSIONS.SETTINGS_MANAGE,
    scope: 'read:settings',
  },
  portal: {
    href: '/admin/settings/portal',
    permission: PERMISSIONS.SETTINGS_BRANDING,
    scope: 'read:settings',
  },
  billing: {
    href: '/admin/settings/billing',
    permission: PERMISSIONS.BILLING_MANAGE,
    scope: 'read:settings',
  },
  authentication: {
    href: '/admin/settings/security/authentication',
    permission: PERMISSIONS.AUTH_MANAGE,
    scope: 'read:settings',
  },
  domains: {
    href: '/admin/settings/domains',
    anyOf: DOMAINS_PAGE_PERMISSIONS,
    scope: 'read:settings',
  },
  custom_domains: {
    href: CUSTOM_DOMAINS_HREF,
    permission: PERMISSIONS.SETTINGS_CUSTOM_DOMAIN,
    scope: 'read:settings',
  },
  // Which emails the workspace sends, each with its switch.
  emails: {
    href: '/admin/settings/email',
    anyOf: EMAIL_PAGE_PERMISSIONS,
    scope: 'read:settings',
  },
  // The addresses email comes from (the Sender tab).
  email: {
    href: EMAIL_SENDER_HREF,
    permission: EMAIL_SENDING_PERMISSION,
    scope: 'read:settings',
  },
  members: {
    href: '/admin/settings/members',
    permission: PERMISSIONS.MEMBER_MANAGE,
    scope: 'read:settings',
  },
  api_keys: {
    href: '/admin/settings/developers',
    permission: PERMISSIONS.API_KEY_MANAGE,
    scope: 'read:settings',
  },
  integrations: {
    href: '/admin/settings/integrations',
    permission: PERMISSIONS.INTEGRATION_MANAGE,
    scope: 'read:settings',
  },
  install_messenger: {
    href: '/admin/settings/widget/install',
    permission: PERMISSIONS.SETTINGS_MANAGE,
    scope: 'read:settings',
  },
  boards: {
    href: '/admin/settings/boards',
    permission: PERMISSIONS.BOARD_MANAGE,
    scope: 'read:feedback',
  },
  feedback: {
    href: '/admin/feedback',
    permission: PERMISSIONS.POST_VIEW_PRIVATE,
    scope: 'read:feedback',
  },
  conversations: {
    href: '/admin/inbox',
    permission: PERMISSIONS.CONVERSATION_VIEW,
    scope: 'read:chat',
  },
  articles: {
    href: '/admin/help-center',
    permission: PERMISSIONS.HELP_CENTER_MANAGE,
    scope: 'read:article',
  },
  changelog: {
    href: '/admin/changelog',
    permission: PERMISSIONS.CHANGELOG_MANAGE,
    scope: 'read:feedback',
  },
  status: {
    href: '/admin/status',
    permission: PERMISSIONS.STATUS_PAGE_MANAGE,
    scope: 'read:settings',
  },
} as const satisfies Record<string, NavigationEntry>

export type WorkspaceNavigationDestination = keyof typeof WORKSPACE_NAVIGATION
export const WORKSPACE_NAVIGATION_DESTINATIONS = Object.keys(WORKSPACE_NAVIGATION) as [
  WorkspaceNavigationDestination,
  ...WorkspaceNavigationDestination[],
]

export const workspaceNavigationInputSchema = z
  .object({
    destination: z
      .enum(WORKSPACE_NAVIGATION_DESTINATIONS)
      .describe('The existing workspace page to open.'),
  })
  .strict()

export function registerNavigationTools(server: McpServer, auth: McpAuthContext) {
  registerTool<{ destination: WorkspaceNavigationDestination }>(server, auth, {
    name: 'navigate_workspace',
    title: 'Get workspace link',
    permissions: ({ destination }, toolAuth) => [
      navigationPermission(WORKSPACE_NAVIGATION[destination], heldPermissions(toolAuth)),
    ],
    description: `Return an allowed workspace deep link without changing anything. Use this for operator-managed workspace names, billing or plans, authentication or SSO, verified domains, custom domains, members or roles, API keys, integration OAuth, installing a site snippet, creating a board, the portal's look (logo, colours, font and header, edited in Portal > Customise), and every delete request. These areas cannot be changed from chat. Never invent a URL. A delete request opens its product page for a person to review.
Examples:
{"destination":"members"}
{"destination":"install_messenger"}
{"destination":"authentication"}`,
    schema: workspaceNavigationInputSchema.shape,
    annotations: READ_ONLY,
    teamOnly: true,
    handler: async ({ destination }) => {
      const entry = WORKSPACE_NAVIGATION[destination]
      const scopeDenied = requireScope(auth, entry.scope)
      if (scopeDenied) return scopeDenied
      const actor = await resolveMcpActor(auth, entry.scope)
      const permission = navigationPermission(entry, actor.permissions)
      if (!actor.permissions?.has(permission)) {
        return errorResult(
          new Error(
            `Ask a workspace owner or an admin with ${permission} permission to open this page.`
          )
        )
      }
      const [featureFlags, commercial] = await Promise.all([getFeatureFlags(), getCloudConfig()])
      const page = buildAskDestinations({
        permissions: actor.permissions,
        featureFlags,
        // Asked by path, the page is always there to open.
        launchPlan: true,
        billingEnabled:
          commercial.enabled && (commercial.canUpgrade || commercial.canManageBilling),
      }).find((item) => item.href === entry.href)
      if (!page) return errorResult(new Error('This page is unavailable for this workspace.'))
      return compactJsonResult({
        navigation: { href: page.href, label: page.defaultMessage, messageId: page.messageId },
        reason: 'continue_in_settings',
      })
    },
  })
}
