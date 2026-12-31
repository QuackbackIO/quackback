import type { MessageArea } from '@/lib/shared/i18n'

/**
 * Per area: the modules that may use its strings and, for an area its route
 * loaders read, the modules that may import those (null for an area that loads
 * its own strings, or the private portal's gate, which loads the whole catalog).
 */
export const AREAS: Record<MessageArea, { users: RegExp; importers: RegExp | null }> = {
  notificationPreferences: {
    users: /^components\/settings\/notification-matrix-(form\.tsx|admin-labels\.ts)$/,
    importers:
      /^(routes\/(_portal\/settings\.preferences|admin\/settings\.notifications)\.tsx|components\/settings\/notification-matrix-form\.tsx)$/,
  },
  personalApiKeys: {
    users: /^components\/settings\/api-keys\//,
    importers: /^(components\/settings\/api-keys\/|routes\/_portal\/settings\.api-keys\.tsx$)/,
  },
  settings: {
    users:
      /^(components\/settings\/(email-field|language-select|password-form|profile-form|settings-nav|two-factor-section)\.tsx|routes\/_portal\/settings\.[a-z-]+\.tsx)$/,
    importers: /^(components\/settings\/|routes\/_portal\/settings(\.[a-z-]+)?\.tsx$)/,
  },
  helpCenter: {
    users: /^(components\/help-center\/|routes\/_portal\/hc\/)/,
    importers: /^(components\/help-center\/|routes\/_portal\/hc(\.tsx$|\/))/,
  },
  twoFactor: {
    users: /^components\/auth\/two-factor-(challenge-step|enroll-steps)\.tsx$/,
    importers: null,
  },
  notificationText: {
    users: /^lib\/shared\/notifications\/(notification|monitor-alert)-text\.ts$/,
    importers: null,
  },
  accessGate: {
    users: /^components\/portal\/portal-access-gate\.tsx$/,
    importers: null,
  },
  errorPage: {
    users:
      /^components\/shared\/(error-page\.tsx|seat-paused-page\.tsx|plan-refusal-(copy\.ts|page\.tsx))$/,
    importers: null,
  },
  deviceSignIn: {
    // The CLI connection dialog borrows the device text inside an AreaMessages
    // boundary. Its importer must mount that boundary to use these strings.
    users:
      /^(components\/device\/device-approval\.tsx|routes\/device\.tsx|components\/settings\/api-keys\/create-personal-key-dialog\.tsx)$/,
    importers: /^routes\/device\.tsx$/,
  },
  ratingPage: {
    users: /^components\/csat\/csat-rating-page\.tsx$/,
    importers: /^routes\/csat\.tsx$/,
  },
  languageSettings: {
    users: /^components\/admin\/settings\/language\//,
    importers:
      /^(components\/admin\/settings\/(language\/|help-center\/homepage-card\.tsx$|messenger-channel-page\.tsx$)|routes\/admin\/settings\.(languages|help-center|channels_\.messenger)\.tsx$)/,
  },
  // The admin areas: each is seeded by the loaders of its routes (see
  // `seedAdminAreas`), so its strings may be used by the area's own modules
  // and reached only through those routes.
  adminInbox: {
    users:
      /^(components\/admin\/(inbox|conversation)\/|components\/conversation\/|lib\/client\/hooks\/use-inbox-translation\.ts$|routes\/admin\/inbox\.tsx$)/,
    importers:
      /^(components\/admin\/(inbox|conversation)\/|components\/conversation\/|lib\/client\/hooks\/use-inbox-translation\.ts$|routes\/admin\/inbox\.tsx$)/,
  },
  adminProduct: {
    users:
      /^(components\/admin\/(feedback|changelog|analytics|roadmap)\/|components\/admin\/(roadmap-[a-z-]+\.tsx|use-roadmap-selection\.ts|held-status-toast\.tsx|use-held-notice-add-comment\.ts)$|routes\/admin\/(feedback|roadmap|changelog|analytics)(\.[a-z]+)?\.tsx$)/,
    importers:
      /^(components\/admin\/(feedback|changelog|analytics|roadmap)\/|components\/admin\/(roadmap-[a-z-]+\.tsx|use-roadmap-selection\.ts|held-status-toast\.tsx|use-held-notice-add-comment\.ts)$|routes\/admin\/(feedback|roadmap|changelog|analytics)(\.[a-z]+)?\.tsx$)/,
  },
  adminPeople: {
    users: /^(components\/admin\/(users|segments)\/|routes\/admin\/users\.tsx$)/,
    importers: /^(components\/admin\/(users|segments)\/|routes\/admin\/users\.tsx$)/,
  },
  adminStatusLinks: {
    users:
      /^(components\/admin\/inbox\/status-incident-link\.tsx|components\/admin\/status\/incidents\/[a-z-]+\.tsx?)$/,
    importers:
      /^(components\/admin\/(inbox|conversation|status)\/|components\/conversation\/|routes\/admin\/(inbox|status)[.a-zA-Z$_-]*\.tsx$)/,
  },
  adminHelpCenter: {
    users:
      /^(components\/admin\/(help-center|status)\/|routes\/admin\/(help-center|status)[.a-zA-Z$_-]*\.tsx$)/,
    importers:
      /^(components\/admin\/(help-center|status)\/|routes\/admin\/(help-center|status)[.a-zA-Z$_-]*\.tsx$)/,
  },
  adminWorkflowBuilder: {
    users:
      /^(components\/admin\/automation\/workflow-builder\/|routes\/admin\/settings_\.workflows\.\$workflowId\.tsx$)/,
    importers:
      /^(components\/admin\/automation\/workflow-builder\/|routes\/admin\/settings_\.workflows\.\$workflowId\.tsx$)/,
  },
  adminAutomation: {
    users:
      /^(components\/admin\/automation\/|routes\/admin\/settings_?\.(ai|workflows)[.a-zA-Z_$]*\.tsx$)/,
    importers:
      /^(components\/admin\/automation\/|routes\/admin\/settings_?\.(ai|workflows)[.a-zA-Z_$]*\.tsx$)/,
  },
  // The plan limits strip and its sidebar line, which the admin layout seeds
  // with plan billing on.
  adminPlanLimits: {
    users: /^components\/admin\/plan-limits\/plan-limits-words\.ts$/,
    importers:
      /^(components\/admin\/plan-limits\/|components\/admin\/admin-sidebar\.tsx$|routes\/admin\.tsx$)/,
  },
  // The team dialogs the People page opens too (Add people, Change role) and
  // the preset role names they and the SSO role rules share.
  adminTeamDialogs: {
    users:
      /^components\/admin\/settings\/(team\/(add-people(-dialog)?|add-refusal-words|change-role-dialog|role-select)\.tsx?|security\/identity-providers\/role-outcome\.ts)$/,
    importers:
      /^(components\/admin\/settings\/(team|teams|security)\/|components\/admin\/users\/|routes\/admin\/(users|settings\.(members|security)[.a-zA-Z_$]*)\.tsx$)/,
  },
  // The Test sign-in result, on the Access & Security pages only.
  adminSsoTest: {
    users:
      /^components\/admin\/settings\/security\/sso\/(sso-test-words\.ts|use-sso-test-sign-in\.tsx)$/,
    importers:
      /^(components\/admin\/settings\/security\/|routes\/admin\/settings\.security[.a-zA-Z_$]*\.tsx$)/,
  },
  adminWorkspaceSettings: {
    users:
      /^(components\/admin\/settings\/(billing|security|team|teams|auth-shared|portal-auth|email)\/|components\/admin\/settings\/(workspace-[a-z-]+|logo-uploader|portal-privacy-dialog)\.tsx$|components\/admin\/settings\/product-words\.ts$|lib\/client\/permission-labels\.ts$|routes\/admin\/settings\.(general|members|billing|security|domains|labs|email)[.a-zA-Z_$]*\.tsx$)/,
    importers:
      /^(components\/admin\/settings\/(billing|security|team|teams|auth-shared|portal-auth|email)\/|components\/admin\/settings\/(workspace-[a-z-]+|logo-uploader|portal-privacy-dialog)\.tsx$|components\/admin\/settings\/product-words\.ts$|lib\/client\/permission-labels\.ts$|routes\/admin\/settings\.(general|members|billing|security|domains|labs|email)[.a-zA-Z_$]*\.tsx$)/,
  },
  adminDomainSettings: {
    users:
      /^(components\/shared\/dns-record-table\.tsx|components\/admin\/channels\/[a-z-]+\.tsx?|components\/admin\/settings\/(domain-words\.ts|(domain-view|domains-cards|domains-overview|section-domain[a-z-]*|add-custom-domain-dialog|add-domain-dialog|verified-domain-picker)\.tsx))$/,
    importers:
      /^(components\/shared\/dns-record-table\.tsx|components\/admin\/channels\/|components\/admin\/settings\/(security\/|help-center\/|status\/status-general-card\.tsx|domain-words\.ts$|(domain-view|domains-cards|domains-overview|section-domain[a-z-]*|add-custom-domain-dialog|add-domain-dialog|verified-domain-picker|portal-custom-domains-tab|channels-hub-page|email-channel-page|workspace-email-page|email\/sender-tab)\.tsx$)|routes\/admin\/settings_?\.(domains|security|portal|status|help-center|channels|email)[.a-zA-Z_$-]*\.tsx$)/,
  },
  // The New board dialog: the boards list, and Home's and the Launch plan's
  // board task, which load it with their own strings.
  adminCreateBoard: {
    users: /^components\/admin\/settings\/boards\/create-board-dialog\.tsx$/,
    importers:
      /^(components\/admin\/settings\/boards\/|components\/onboarding\/|routes\/admin\/(index|getting-started|settings\.boards[.a-zA-Z_$]*)\.tsx$)/,
  },
  // The widget settings and its install page.
  adminWidgetSettings: {
    users: /^(components\/admin\/settings\/widget\/|routes\/admin\/settings\.widget[.a-z]*\.tsx$)/,
    importers:
      /^(components\/admin\/settings\/widget\/|routes\/admin\/settings\.widget[.a-z]*\.tsx$)/,
  },
  // Settings > Portal and its Customise editor.
  adminPortalSettings: {
    users:
      /^(components\/admin\/settings\/(portal-customise|branding)\/|components\/admin\/settings\/portal-custom-domains-tab\.tsx$|routes\/admin\/settings_?\.portal[.a-z]*\.tsx$)/,
    importers:
      /^(components\/admin\/settings\/(portal-customise|branding)\/|components\/admin\/settings\/portal-custom-domains-tab\.tsx$|routes\/admin\/settings_?\.portal[.a-z]*\.tsx$)/,
  },
  // The support channel pages.
  adminChannelPages: {
    users:
      /^(components\/admin\/settings\/(channels-hub-page|email-channel-page|github-channel-page|messenger-channel-page|trusted-senders-card)\.tsx|routes\/admin\/settings\.channels[a-z_.]*\.tsx)$/,
    importers:
      /^(components\/admin\/settings\/(channels-hub-page|email-channel-page|github-channel-page|messenger-channel-page|trusted-senders-card)\.tsx|routes\/admin\/settings\.channels[a-z_.]*\.tsx)$/,
  },
  // Settings > Changelog.
  adminChangelogSettings: {
    users: /^(components\/admin\/settings\/changelog\/|routes\/admin\/settings\.changelog\.tsx$)/,
    importers:
      /^(components\/admin\/settings\/changelog\/|routes\/admin\/settings\.changelog\.tsx$)/,
  },
  // Settings > Office hours and SLA.
  adminSupportHours: {
    users:
      /^(components\/admin\/settings\/(office-hours|sla)\/|components\/admin\/settings\/sla-rules-popover\.tsx$|routes\/admin\/settings\.(office-hours|sla)\.tsx$)/,
    importers:
      /^(components\/admin\/settings\/(office-hours|sla)\/|components\/admin\/settings\/sla-rules-popover\.tsx$|routes\/admin\/settings\.(office-hours|sla)\.tsx$)/,
  },
  // Settings > Macros (the manager and its editor live beside the inbox's
  // conversation components).
  adminMacroSettings: {
    users:
      /^(components\/admin\/conversation\/(macros-manager|macro-editor-dialog|macro-action-row|macro-words)\.tsx?$|components\/admin\/settings\/macros-settings-body\.tsx$|routes\/admin\/settings\.macros\.tsx$)/,
    importers:
      /^(components\/admin\/conversation\/(macros-manager|macro-editor-dialog|macro-action-row|macro-words)\.tsx?$|components\/admin\/settings\/macros-settings-body\.tsx$|routes\/admin\/settings\.macros\.tsx$)/,
  },
  // Settings > Moderation.
  adminModerationSettings: {
    users:
      /^(components\/admin\/settings\/moderation-settings-page\.tsx$|routes\/admin\/settings\.moderation\.tsx$)/,
    importers:
      /^(components\/admin\/settings\/moderation-settings-page\.tsx$|routes\/admin\/settings\.moderation\.tsx$)/,
  },
  // Settings > Status.
  adminStatusSettings: {
    users: /^(components\/admin\/settings\/status\/|routes\/admin\/settings\.status\.tsx$)/,
    importers: /^(components\/admin\/settings\/status\/|routes\/admin\/settings\.status\.tsx$)/,
  },
  // Settings > Ticket statuses and Ticket types.
  adminTicketSettings: {
    users:
      /^(components\/admin\/settings\/tickets\/|routes\/admin\/settings\.ticket-(statuses|types)\.tsx$)/,
    importers:
      /^(components\/admin\/settings\/tickets\/|routes\/admin\/settings\.ticket-(statuses|types)\.tsx$)/,
  },
  adminChannelSettings: {
    users:
      /^(components\/admin\/settings\/(boards|branding|help-center|portal-customise|statuses|tags|widget)\/|components\/admin\/settings\/[a-z-]*(channel|portal)[a-z-]*\.tsx$|routes\/admin\/settings_?\.(portal|widget|boards|help-center|channels|statuses|tags)[.a-zA-Z_$-]*\.tsx$)/,
    importers:
      /^(components\/admin\/settings\/(boards|branding|help-center|portal-customise|statuses|tags|widget)\/|components\/admin\/settings\/[a-z-]*(channel|portal)[a-z-]*\.tsx$|routes\/admin\/settings_?\.(portal|widget|boards|help-center|channels|statuses|tags)[.a-zA-Z_$-]*\.tsx$)/,
  },
  // The Developers page: API keys, webhooks and the MCP server.
  adminDeveloperSettings: {
    users:
      /^(components\/admin\/settings\/(api-keys|webhooks|mcp)\/|routes\/admin\/settings\.developers[a-z._-]*\.tsx$)/,
    importers:
      /^(components\/admin\/settings\/(api-keys|webhooks|mcp)\/|routes\/admin\/settings\.developers[a-z._-]*\.tsx$)/,
  },
  // Data > Imports & exports.
  adminImportSettings: {
    users: /^(components\/admin\/settings\/imports\/|routes\/admin\/settings\.imports\.tsx$)/,
    importers: /^(components\/admin\/settings\/imports\/|routes\/admin\/settings\.imports\.tsx$)/,
  },
  // User, company and conversation attributes and the conversation tags.
  adminDataFieldSettings: {
    users:
      /^(components\/admin\/settings\/(conversation-data|user-attributes|company-attributes)\/|components\/admin\/settings\/(scalar-)?attribute-list\.tsx$|routes\/admin\/settings\.(conversation-data|people|companies)\.tsx$)/,
    importers:
      /^(components\/admin\/settings\/(conversation-data|user-attributes|company-attributes)\/|components\/admin\/settings\/(scalar-)?attribute-list\.tsx$|routes\/admin\/settings\.(conversation-data|people|companies)\.tsx$)/,
  },
  // The dialog that archives a field, on the data field and ticket type pages.
  adminFieldArchive: {
    users: /^components\/admin\/settings\/fields\/archive-field-dialog\.tsx$/,
    importers: null,
  },
  // The connect and disconnect buttons: the integrations pages and the
  // GitHub channel page.
  adminIntegrationConnect: {
    users:
      /^components\/admin\/settings\/integrations\/((oauth|webhook)-connection-actions\.tsx|disconnect-words\.ts)$/,
    importers:
      /^(components\/admin\/settings\/integrations\/|integrations\/[a-z0-9_-]+\/ui\/|components\/admin\/settings\/github-channel-page\.tsx$|routes\/admin\/settings(\.integrations\.index|\/integrations\/\$type|\.channels_\.github)\.tsx$)/,
  },
  adminIntegrationSettings: {
    users:
      /^(components\/admin\/settings\/integrations\/|routes\/admin\/settings(\.integrations\.index|\/integrations\/\$type)\.tsx$)/,
    // The providers' settings panels (integrations/<provider>/ui) render inside the
    // integrations pages.
    importers:
      /^(components\/admin\/settings\/integrations\/|integrations\/[a-z0-9_-]+\/ui\/|routes\/admin\/settings(\.integrations\.index|\/integrations\/\$type)\.tsx$)/,
  },
  adminIntegrationCatalog: {
    users:
      /^(integrations\/|components\/admin\/settings\/integrations\/(catalogue-words\.ts|directory-entries\.ts|integration-list\.tsx)$|routes\/admin\/settings(\.integrations\.index|\/integrations\/\$type)\.tsx$)/,
    importers:
      /^(integrations\/|components\/admin\/settings\/integrations\/|routes\/admin\/settings(\.integrations\.index|\/integrations\/\$type)\.tsx$)/,
  },
  // A provider's own page: the words live beside each provider's panel, with
  // the shared ones in provider-words and provider-setup.
  adminIntegrationProviders: {
    users:
      /^(integrations\/[a-z0-9_-]+\/ui\/|components\/admin\/settings\/integrations\/provider-(words\.ts|setup\.tsx)$)/,
    importers:
      /^(components\/admin\/settings\/integrations\/|integrations\/[a-z0-9_-]+\/ui\/|routes\/admin\/settings\/integrations\/\$type\.tsx$)/,
  },
  statusPage: {
    users:
      /^(components\/portal\/status\/|routes\/_portal\/status\.(index|confirm|\$incidentId)\.tsx$)/,
    importers:
      /^(components\/portal\/status\/|routes\/_portal\/status\.(index|confirm|\$incidentId)\.tsx$)/,
  },
}
