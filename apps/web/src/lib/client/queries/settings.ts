import { fetchPortalSummaryFn } from '@/lib/server/functions/portal-summary'
import { queryOptions } from '@tanstack/react-query'
import type { IdentityProviderId, UserId } from '@quackback/ids'
import {
  fetchBrandingConfig,
  fetchPortalConfig,
  fetchPortalPageConfigFn,
  fetchPublicPortalConfig,
  fetchPublicAuthConfig,
  fetchAuthConfigFn,
  fetchTeamMembersAndInvitations,
  fetchUserProfile,
  fetchCustomCssFn,
  fetchDeveloperConfig,
  fetchWidgetConfig,
  fetchWidgetSecret,
  fetchWorkflowAbandonedAutoCloseFn,
  fetchWorkflowCloseSpamFn,
  fetchConversationRoutingFn,
  fetchDefaultSlaPolicyFn,
  getSpamFilterConfigFn,
} from '@/lib/server/functions/settings'
import { getHelpCenterConfigFn } from '@/lib/server/functions/help-center-settings'
import {
  listTeamsAdminFn,
  listTeamMembersFn,
  listAssignableTeammatesFn,
} from '@/lib/server/functions/teams'
import {
  getProviderAccountCountFn,
  getVerifiedDomainsFn,
  listIdentityProvidersFn,
} from '@/lib/server/functions/sso'
import { listRolesFn } from '@/lib/server/functions/roles'
import { listExportRunsFn, listImportRunsFn } from '@/lib/server/functions/data-runs'
import {
  fetchSettingsLogoData,
  fetchSettingsHeaderLogoData,
} from '@/lib/server/functions/settings-utils'

const STALE_TIME_SHORT = 30 * 1000
const STALE_TIME_MEDIUM = 60 * 1000
const STALE_TIME_LONG = 5 * 60 * 1000

export const settingsQueries = {
  /**
   * The key of the Emails tab's switch list (Settings > Email). The query
   * itself lives in email-switches.ts, off the entry bundle; the key lives here
   * so a module page's own email switch (moderation decisions, changelog,
   * status, automatic reply), which writes the same setting, can invalidate it
   * without adding a chunk to that page.
   */
  emailSwitchesKey: ['settings', 'email-switches'] as const,

  branding: () =>
    queryOptions({
      queryKey: ['settings', 'branding'],
      queryFn: fetchBrandingConfig,
      staleTime: STALE_TIME_LONG,
    }),

  /**
   * Settings > Portal's summary rows, built on the server. Under branding's
   * key, so a refreshed theme refreshes it; every publish also drops it.
   */
  portalSummary: (gatedTypes: readonly string[]) =>
    queryOptions({
      queryKey: ['settings', 'branding', 'summary', [...gatedTypes].sort()],
      queryFn: () => fetchPortalSummaryFn({ data: { gatedTypes: [...gatedTypes].sort() } }),
      staleTime: STALE_TIME_SHORT,
    }),

  customCss: () =>
    queryOptions({
      queryKey: ['settings', 'customCss'],
      queryFn: fetchCustomCssFn,
      staleTime: STALE_TIME_LONG,
    }),

  teams: () =>
    queryOptions({
      queryKey: ['settings', 'teams'],
      queryFn: listTeamsAdminFn,
      staleTime: STALE_TIME_SHORT,
    }),

  assignableTeammates: () =>
    queryOptions({
      queryKey: ['settings', 'teams', 'assignable'],
      queryFn: listAssignableTeammatesFn,
      staleTime: STALE_TIME_MEDIUM,
    }),

  teamMembers: (teamId: string) =>
    queryOptions({
      queryKey: ['settings', 'teams', teamId, 'members'],
      queryFn: () => listTeamMembersFn({ data: { teamId } }),
      staleTime: STALE_TIME_SHORT,
    }),

  logo: () =>
    queryOptions({
      queryKey: ['settings', 'logo'],
      queryFn: fetchSettingsLogoData,
      staleTime: STALE_TIME_LONG,
    }),

  headerLogo: () =>
    queryOptions({
      queryKey: ['settings', 'headerLogo'],
      queryFn: fetchSettingsHeaderLogoData,
      staleTime: STALE_TIME_LONG,
    }),

  portalConfig: () =>
    queryOptions({
      queryKey: ['settings', 'portalConfig'],
      queryFn: fetchPortalConfig,
      staleTime: STALE_TIME_LONG,
    }),

  /**
   * The parts of the portal config Moderation and the Portal's Design tab
   * show, readable with their own permissions. Under portalConfig's key, so
   * every refresh of the portal config refreshes it too.
   */
  portalPageConfig: () =>
    queryOptions({
      queryKey: ['settings', 'portalConfig', 'page'],
      queryFn: fetchPortalPageConfigFn,
      staleTime: STALE_TIME_LONG,
    }),

  publicPortalConfig: () =>
    queryOptions({
      queryKey: ['settings', 'publicPortalConfig'],
      queryFn: fetchPublicPortalConfig,
      staleTime: STALE_TIME_LONG,
    }),

  publicAuthConfig: () =>
    queryOptions({
      queryKey: ['settings', 'publicAuthConfig'],
      queryFn: fetchPublicAuthConfig,
      staleTime: STALE_TIME_LONG,
    }),

  authConfig: () =>
    queryOptions({
      queryKey: ['settings', 'authConfig'],
      queryFn: fetchAuthConfigFn,
      staleTime: STALE_TIME_LONG,
    }),

  verifiedDomains: () =>
    queryOptions({
      queryKey: ['settings', 'verifiedDomains'],
      queryFn: () => getVerifiedDomainsFn(),
      staleTime: STALE_TIME_MEDIUM,
    }),

  identityProviders: () =>
    queryOptions({
      queryKey: ['settings', 'identityProviders'],
      queryFn: () => listIdentityProvidersFn(),
      staleTime: STALE_TIME_MEDIUM,
    }),

  /** Identities linked to one provider — read by its Remove control, which
   *  states what a removal would orphan before offering it. */
  providerAccountCount: (id: IdentityProviderId) =>
    queryOptions({
      queryKey: ['settings', 'identityProviders', id, 'accountCount'],
      queryFn: () => getProviderAccountCountFn({ data: { id } }),
      staleTime: STALE_TIME_MEDIUM,
    }),

  developerConfig: () =>
    queryOptions({
      queryKey: ['settings', 'developerConfig'],
      queryFn: fetchDeveloperConfig,
      staleTime: STALE_TIME_LONG,
    }),

  teamMembersAndInvitations: () =>
    queryOptions({
      queryKey: ['settings', 'team'],
      queryFn: fetchTeamMembersAndInvitations,
      staleTime: STALE_TIME_SHORT,
    }),

  roles: () =>
    queryOptions({
      queryKey: ['settings', 'roles'],
      queryFn: () => listRolesFn(),
      staleTime: STALE_TIME_SHORT,
    }),

  userProfile: (userId: UserId) =>
    queryOptions({
      queryKey: ['settings', 'userProfile', userId],
      queryFn: () => fetchUserProfile({ data: userId }),
      staleTime: STALE_TIME_MEDIUM,
    }),

  widgetConfig: () =>
    queryOptions({
      queryKey: ['settings', 'widgetConfig'],
      queryFn: fetchWidgetConfig,
      staleTime: STALE_TIME_LONG,
    }),

  widgetSecret: () =>
    queryOptions({
      queryKey: ['settings', 'widgetSecret'],
      queryFn: fetchWidgetSecret,
      staleTime: STALE_TIME_LONG,
    }),

  helpCenterConfig: () =>
    queryOptions({
      queryKey: ['settings', 'helpCenterConfig'],
      queryFn: () => getHelpCenterConfigFn({ data: {} }),
      staleTime: STALE_TIME_LONG,
    }),

  workflowAbandonedAutoClose: () =>
    queryOptions({
      queryKey: ['settings', 'workflowAbandonedAutoClose'],
      queryFn: fetchWorkflowAbandonedAutoCloseFn,
      staleTime: STALE_TIME_MEDIUM,
    }),

  workflowCloseSpam: () =>
    queryOptions({
      queryKey: ['settings', 'workflowCloseSpam'],
      queryFn: fetchWorkflowCloseSpamFn,
      staleTime: STALE_TIME_MEDIUM,
    }),

  /** The auto-assign switch on the Workflows page (routing.manage). */
  conversationRouting: () =>
    queryOptions({
      queryKey: ['settings', 'conversationRouting'],
      queryFn: () => fetchConversationRoutingFn(),
      staleTime: STALE_TIME_MEDIUM,
    }),

  defaultSlaPolicy: () =>
    queryOptions({
      queryKey: ['settings', 'defaultSlaPolicy'],
      queryFn: fetchDefaultSlaPolicyFn,
      staleTime: STALE_TIME_MEDIUM,
    }),

  spamFilterConfig: () =>
    queryOptions({
      queryKey: ['settings', 'spamFilterConfig'],
      queryFn: getSpamFilterConfigFn,
      staleTime: STALE_TIME_MEDIUM,
    }),

  /** Workspace export history, shared by the export action and the history list. */
  exportRuns: () =>
    queryOptions({
      queryKey: ['export-runs'],
      queryFn: () => listExportRunsFn(),
      staleTime: STALE_TIME_SHORT,
    }),

  importRuns: () =>
    queryOptions({
      queryKey: ['import-runs'],
      queryFn: () => listImportRunsFn(),
      staleTime: STALE_TIME_SHORT,
    }),
}
