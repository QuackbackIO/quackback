/**
 * The words for refusals the server explains by code.
 *
 * Only a teammate's page in a language other than English uses them:
 * `ErrorNoticeLanguage` loads this module on demand and hands the words to
 * `describeError`. Nothing every page loads imports it, so a portal or widget
 * visitor never downloads these admin sentences.
 */

/**
 * Refusals the server explains by code, worded in the page's language. The
 * English is the server's own sentence for that code, except for a code the
 * server sends with more than one sentence (a plan refusal), whose English is
 * one sentence that holds for all of them. A code not listed here
 * shows the server's sentence as written. A `{name}` in the words is filled
 * from the refusal's own values (a plan cap's size, see `withRefusalValues`); when the refusal does not
 * carry that value, the words are not used and the server's sentence shows.
 */
export const ERROR_CODE_MESSAGES = {
  NOTIFICATION_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.notificationNotFound',
    defaultMessage: 'Notification not found',
  },
  CLOUD_UNAVAILABLE: {
    id: 'admin.shell.errorNotice.code.cloudUnavailable',
    defaultMessage: 'Quackback Cloud is temporarily unavailable. Please try again.',
  },
  DOMAIN_NOT_PUBLIC: {
    id: 'admin.shell.errorNotice.code.domainNotPublic',
    defaultMessage: 'Must be a public FQDN (e.g. "acme.com")',
  },
  EMAIL_TAKEN: {
    id: 'admin.shell.errorNotice.code.emailTaken',
    defaultMessage: 'A user with this email already exists',
  },
  VIEW_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.viewNotFound',
    defaultMessage: 'View not found',
  },
  USER_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.userNotFound',
    defaultMessage: 'User not found',
  },
  INVALID_EMAIL: {
    id: 'admin.shell.errorNotice.code.invalidEmail',
    defaultMessage: 'Enter a valid email address',
  },
  CONVERSATION_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.conversationNotFound',
    defaultMessage: 'Conversation not found',
  },
  TICKET_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.ticketNotFound',
    defaultMessage: 'Ticket not found',
  },
  MESSAGE_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.messageNotFound',
    defaultMessage: 'Message not found',
  },
  // Sent for a policy gone from under the page and for a default that is not
  // a live policy; one sentence holds for both.
  SLA_POLICY_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.slaPolicyNotFound',
    defaultMessage: 'Choose a live SLA policy',
  },
  TICKET_TYPE_DEFAULT_CHANGED: {
    id: 'automation.agent.save.conflict',
    defaultMessage:
      'These settings changed in another session. Reload the latest settings to keep editing.',
  },
  TICKET_TYPE_CATEGORY_LOCKED: {
    id: 'admin.shell.errorNotice.code.ticketTypeCategoryLocked',
    defaultMessage:
      'Cannot change category: tickets use this type. Archive it and create a new type instead.',
  },
  // Sent for a ticket type's category default and for the feedback default
  // status; one sentence holds for both.
  CANNOT_UNSET_DEFAULT: {
    id: 'admin.shell.errorNotice.code.cannotUnsetDefault',
    defaultMessage: 'Cannot unset the default. Set another one as default instead.',
  },
  WORKFLOW_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.workflowNotFound',
    defaultMessage: 'This workflow doesn’t exist anymore.',
  },
  WORKFLOW_CLASS_MISMATCH: {
    id: 'admin.shell.errorNotice.code.workflowGroupChanged',
    defaultMessage: 'Refresh the list and reorder one group at a time.',
  },
  DUPLICATE_WORKFLOW: {
    id: 'admin.shell.errorNotice.code.duplicateWorkflow',
    defaultMessage: 'Include each workflow only once.',
  },
  WORKFLOW_CONVERSATION_REQUIRED: {
    id: 'admin.shell.errorNotice.code.workflowSubject',
    defaultMessage: 'Choose a workflow for conversations.',
  },
  WORKFLOW_OPTION_REQUIRED: {
    id: 'admin.shell.errorNotice.code.workflowOptionRequired',
    defaultMessage: 'Choose an option for {field} or use “is empty”.',
  },
  WORKFLOW_SETUP_REQUIRED: {
    id: 'admin.shell.errorNotice.code.workflowSetupRequired',
    defaultMessage: 'A step is missing a required selection.',
  },
  WORKFLOW_VERSION_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.workflowVersionNotFound',
    defaultMessage: 'Version not found',
  },
  REVISION_MISMATCH: {
    id: 'admin.shell.errorNotice.code.revisionMismatch',
    defaultMessage: 'This item has changed. Reload before editing.',
  },
  CLASS_RESTRICTED_NODE: {
    id: 'admin.shell.errorNotice.code.workflowClassRestricted',
    defaultMessage:
      'Only allowed in a customer-facing workflow. A background run parked here could never resume',
  },
  MACRO_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.macroNotFound',
    defaultMessage: 'Macro not found',
  },
  INVALID_ASSIGNEE: {
    id: 'admin.shell.errorNotice.code.invalidAssignee',
    defaultMessage: 'Choose an active teammate who can view assigned conversations or tickets',
  },
  INVALID_WATCHER: {
    id: 'admin.shell.errorNotice.code.invalidWatcher',
    defaultMessage: 'Choose an active teammate who can view this ticket.',
  },
  LINK_FAILED: {
    id: 'admin.shell.errorNotice.code.linkFailed',
    defaultMessage: 'Could not link the issue. Please try again.',
  },
  REPLY_ALL_ATTACHMENTS: {
    id: 'admin.shell.errorNotice.code.replyAllAttachments',
    defaultMessage: 'Reply all cannot include attachments',
  },
  TAG_NOT_ARCHIVED: {
    id: 'admin.shell.errorNotice.code.tagNotArchived',
    defaultMessage: 'Archive the tag before deleting it permanently',
  },
  SUPPORT_INBOX_NOT_ENABLED: {
    id: 'admin.shell.errorNotice.code.supportInboxNotEnabled',
    defaultMessage: 'Support inbox is not enabled',
  },
  POST_NOT_PENDING: {
    id: 'admin.shell.errorNotice.code.postNotPending',
    defaultMessage: 'Post is not awaiting review',
  },
  COMMENT_NOT_PENDING: {
    id: 'admin.shell.errorNotice.code.commentNotPending',
    defaultMessage: 'Comment is not awaiting review',
  },
  INVALID_MERGE: {
    id: 'admin.shell.errorNotice.code.invalidMerge',
    defaultMessage: 'A post cannot be merged into itself',
  },
  NOT_MERGED: {
    id: 'admin.shell.errorNotice.code.notMerged',
    defaultMessage: 'This post is not currently merged into another post',
  },
  INVALID_OWNER: {
    id: 'admin.shell.errorNotice.code.invalidOwner',
    defaultMessage: 'A post owner must be a teammate',
  },
  INVALID_ROADMAP_BUCKET: {
    id: 'admin.shell.errorNotice.code.invalidRoadmapBucket',
    defaultMessage: 'Invalid roadmap date bucket',
  },
  ALREADY_MERGED: {
    id: 'admin.shell.errorNotice.code.alreadyMerged',
    defaultMessage: 'This post is already merged into another post. Reload and try again.',
  },
  INVALID_MERGE_TARGET: {
    id: 'admin.shell.errorNotice.code.invalidMergeTarget',
    defaultMessage: 'These posts cannot be merged this way. Reload and try again.',
  },
  ARCHIVE_SELECTION_UNAVAILABLE: {
    id: 'admin.shell.errorNotice.code.archiveSelectionUnavailable',
    defaultMessage: 'An issue chosen for archiving is no longer linked. Reload and try again.',
  },
  INVALID_ROADMAP_FILTER: {
    id: 'admin.shell.errorNotice.code.invalidRoadmapFilter',
    defaultMessage: "The roadmap's filter is not valid",
  },
  NOT_DELETED: {
    id: 'admin.shell.errorNotice.code.notDeleted',
    defaultMessage: 'Comment is not deleted',
  },
  RESTORE_EXPIRED: {
    id: 'admin.shell.errorNotice.code.restoreExpired',
    defaultMessage: 'Posts can only be restored within 30 days of deletion',
  },
  STATUS_CHANGE_FORBIDDEN: {
    id: 'admin.shell.errorNotice.code.statusChangeForbidden',
    defaultMessage: "You do not have permission to change this post's status",
  },
  CANNOT_PIN: {
    id: 'admin.shell.errorNotice.code.cannotPin',
    defaultMessage: 'This comment cannot be pinned',
  },
  DUPLICATE_NAME: {
    id: 'admin.shell.errorNotice.code.duplicateName',
    defaultMessage: 'That name is already in use',
  },
  DUPLICATE_SLUG: {
    id: 'admin.shell.errorNotice.code.duplicateSlug',
    defaultMessage: 'That name or URL is already in use',
  },
  CONNECTOR_URL_INVALID: {
    id: 'admin.shell.errorNotice.code.connectorUrlInvalid',
    defaultMessage: 'Enter an HTTPS MCP server URL',
  },
  CONNECTOR_BEARER_REQUIRED: {
    id: 'admin.shell.errorNotice.code.connectorBearerRequired',
    defaultMessage: 'Enter a bearer token for this server.',
  },
  CONNECTOR_DUPLICATE_SLUG: {
    id: 'admin.shell.errorNotice.code.connectorDuplicateSlug',
    defaultMessage: 'Another connector already uses a similar name. Choose a distinct name.',
  },
  CONNECTOR_REGISTRATION_UNSUPPORTED: {
    id: 'admin.shell.errorNotice.code.connectorRegistrationUnsupported',
    defaultMessage:
      'This server does not let apps register automatically. If it offers an access token, connect with a bearer token instead.',
  },
  CONNECTOR_URL_REJECTED: {
    id: 'admin.shell.errorNotice.code.connectorUrlRejected',
    defaultMessage: 'That address cannot be reached from this workspace.',
  },
  CONNECTOR_URL_UNRESOLVED: {
    id: 'admin.shell.errorNotice.code.connectorUrlUnresolved',
    defaultMessage: 'The MCP server URL could not be resolved.',
  },
  CONNECTOR_DISCOVER_FAILED: {
    id: 'admin.shell.errorNotice.code.connectorDiscoverFailed',
    defaultMessage: 'Could not connect to that MCP server.',
  },
  SKILL_DUPLICATE_NAME: {
    id: 'admin.shell.errorNotice.code.skillDuplicateName',
    defaultMessage: 'Another skill already uses this name. Choose a distinct name.',
  },
  INVITE_NOT_PENDING: {
    id: 'admin.shell.errorNotice.code.inviteNotPending',
    defaultMessage: 'This invitation is no longer pending. Refresh and try again.',
  },
  INVITE_EXPIRED: {
    id: 'admin.shell.errorNotice.code.inviteExpired',
    defaultMessage: 'This invitation has expired.',
  },
  COMPANY_DOMAIN_EXISTS: {
    id: 'admin.shell.errorNotice.code.companyDomainExists',
    defaultMessage: 'A company with that domain already exists',
  },
  COMPANY_EXTERNAL_ID_EXISTS: {
    id: 'admin.shell.errorNotice.code.companyExternalIdExists',
    defaultMessage: 'That external ID is already in use',
  },
  CANNOT_BLOCK_TEAM: {
    id: 'admin.shell.errorNotice.code.cannotBlockTeam',
    defaultMessage: 'Team members cannot be blocked.',
  },
  CANNOT_BLOCK_SERVICE: {
    id: 'admin.shell.errorNotice.code.cannotBlockService',
    defaultMessage: 'Service principals cannot be blocked.',
  },
  EMAIL_IN_USE: {
    id: 'admin.shell.errorNotice.code.emailInUse',
    defaultMessage: 'Email already in use',
  },
  MANAGED_SETTING: {
    id: 'admin.shell.errorNotice.code.managedSetting',
    defaultMessage: 'This AI agent setting is managed by your deployment configuration.',
  },
  TIER_LIMIT_EXCEEDED: {
    id: 'admin.shell.errorNotice.code.tierLimitExceeded',
    defaultMessage: "Your plan doesn't allow this. Upgrade to continue.",
  },
  CUSTOM_ROLES_LOCKED: {
    id: 'admin.shell.errorNotice.code.customRolesLocked',
    defaultMessage: 'Custom roles are locked on your plan.',
  },
  INTEGRATIONS_PAUSED: {
    id: 'admin.shell.errorNotice.code.integrationsPaused',
    defaultMessage: "Integrations are paused on your plan, so you can't create issues right now.",
  },
  HC_LOCALE_LIMIT: {
    id: 'admin.shell.errorNotice.code.helpCenterLanguageLimit',
    defaultMessage: "You've reached your plan's language limit ({max}). Upgrade to add more.",
  },
  PORTAL_INVITE_LIMIT: {
    id: 'admin.shell.errorNotice.code.portalInviteLimit',
    defaultMessage: "Today's invitation limit is reached. Try again later.",
  },
  TEAM_INVITE_LIMIT: {
    id: 'admin.shell.errorNotice.code.portalInviteLimit',
    defaultMessage: "Today's invitation limit is reached. Try again later.",
  },
  WEBHOOK_CHANGED: {
    id: 'automation.agent.save.conflict',
    defaultMessage:
      'These settings changed in another session. Reload the latest settings to keep editing.',
  },
  WEBHOOK_LIMIT_REACHED: {
    id: 'admin.shell.errorNotice.code.webhookLimitReached',
    defaultMessage: 'Maximum of {max} webhooks allowed per workspace',
  },
  WEBHOOK_URL_NOT_ALLOWED: {
    id: 'admin.shell.errorNotice.code.webhookUrlNotAllowed',
    defaultMessage: 'Invalid webhook URL: must be HTTPS and cannot target private networks',
  },
  WEBHOOK_EVENT_NOT_ALLOWED: {
    id: 'admin.shell.errorNotice.code.webhookEventNotAllowed',
    defaultMessage: "Subscribing to {event} needs access you don't have",
  },
  WEBHOOK_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.webhookNotFound',
    defaultMessage: 'Webhook not found',
  },
  DUPLICATE_KEY: {
    id: 'admin.shell.errorNotice.code.duplicateKey',
    defaultMessage: 'An attribute with that key already exists',
  },
  ATTRIBUTE_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.attributeNotFound',
    defaultMessage: 'Attribute not found',
  },
  OPTIONS_CANNOT_BE_REMOVED: {
    id: 'admin.shell.errorNotice.code.optionsCannotBeRemoved',
    defaultMessage:
      'Saved options cannot be removed because conversations may use them: {names}. Rename them instead.',
  },
  TAG_IN_USE: {
    id: 'admin.shell.errorNotice.code.tagInUse',
    defaultMessage:
      'This tag is used by these automations: {names}. Update those automations first.',
  },
  SEGMENT_IN_USE: {
    id: 'admin.shell.errorNotice.code.segmentInUse',
    defaultMessage:
      'This segment controls access to these boards: {names}. Remove it from those boards first.',
  },
  TAG_NAME_TAKEN: {
    id: 'admin.shell.errorNotice.code.tagNameTaken',
    defaultMessage: 'A tag with that name already exists',
  },
  TAG_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.tagNotFound',
    defaultMessage: 'Tag not found',
  },
  AI_NOT_CONFIGURED: {
    id: 'admin.shell.errorNotice.code.aiNotConfigured',
    defaultMessage: 'AI is not configured',
  },
  AI_UNEXPECTED_RESPONSE: {
    id: 'admin.shell.errorNotice.code.aiUnexpectedResponse',
    defaultMessage: 'The model returned an unexpected response shape',
  },
  INTEGRATION_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.integrationNotFound',
    defaultMessage: 'Integration not found',
  },
  DESTINATION_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.destinationNotFound',
    defaultMessage: 'Repository not found',
  },
  GITHUB_USER_NOT_FOUND: {
    id: 'admin.shell.errorNotice.code.githubUserNotFound',
    defaultMessage: 'GitHub has no user @{login}',
  },
  INTEGRATION_NOT_ACTIVE: {
    id: 'admin.shell.errorNotice.code.integrationNotActive',
    defaultMessage: 'Integration must be active',
  },
  INTEGRATION_RECONNECTED: {
    id: 'admin.shell.errorNotice.code.integrationReconnected',
    defaultMessage:
      'The connection changed. Reload the page and check the settings before continuing.',
  },
  INTEGRATION_RECONNECT_REQUIRED: {
    id: 'admin.shell.errorNotice.code.integrationReconnectRequired',
    defaultMessage: 'Reconnect the integration and try again.',
  },
  INTEGRATION_UNAVAILABLE: {
    id: 'admin.shell.errorNotice.code.integrationUnavailable',
    defaultMessage: 'Connect the integration first',
  },
  TRELLO_WEBHOOK_UNREACHABLE: {
    id: 'admin.shell.errorNotice.code.trelloWebhookUnreachable',
    defaultMessage:
      "Trello could not reach this workspace's address. Check that it is public and served over HTTPS.",
  },
  INVALID_DESTINATION: {
    id: 'admin.shell.errorNotice.code.invalidDestination',
    defaultMessage: 'Choose a destination in the connected account',
  },
  SYNC_ALREADY_ENABLED: {
    id: 'admin.shell.errorNotice.code.syncAlreadyEnabled',
    defaultMessage: 'Status sync is already on.',
  },
  SYNC_USE_BOARD_RULES: {
    id: 'admin.shell.errorNotice.code.syncUseBoardRules',
    defaultMessage: 'Edit post status mappings in the board rules.',
  },
  SYNC_INVALID_MAPPING: {
    id: 'admin.shell.errorNotice.code.syncInvalidMapping',
    defaultMessage: 'Use active workspace statuses and valid external status names.',
  },
  STATUS_SYNC_WEBHOOK_EXISTS: {
    id: 'admin.shell.errorNotice.code.statusSyncWebhookExists',
    defaultMessage:
      'A status sync webhook already exists. Check it with the provider before trying again.',
  },
  CREDENTIAL_URL_NOT_PUBLIC: {
    id: 'admin.shell.errorNotice.code.credentialUrlNotPublic',
    defaultMessage: 'Enter a valid public URL.',
  },
  SLACK_RECONNECT_REQUIRED: {
    id: 'admin.shell.errorNotice.code.slackReconnectRequired',
    defaultMessage: 'Reconnect Slack before enabling the assistant.',
  },
  SLACK_ROUTING_NOT_REGISTERED: {
    id: 'admin.shell.errorNotice.code.slackRoutingNotRegistered',
    defaultMessage: 'Register Slack routing before enabling the assistant.',
  },
  CHANGELOG_NOTIFICATION_CHANGED: {
    id: 'admin.shell.errorNotice.code.changelogNotificationChanged',
    defaultMessage: 'Notification settings changed in another session. Review them before saving.',
  },
  ASSISTANT_CONFIG_REVISION_CONFLICT: {
    id: 'admin.shell.errorNotice.code.assistantConfigRevisionConflict',
    defaultMessage:
      'AI agent settings changed in another session. Reload the latest settings and try again.',
  },
  INTEGRATION_TARGET_REQUIRED: {
    id: 'admin.shell.errorNotice.code.integrationTargetRequired',
    defaultMessage: 'Choose a project or repository in the integration settings first.',
  },
  LINEAR_ADMIN_REQUIRED: {
    id: 'admin.shell.errorNotice.code.linearAdminRequired',
    defaultMessage:
      'The connected Linear account must have admin permissions to create webhooks. Please reconnect with a workspace admin account.',
  },
  INVALID_WEBHOOK_URL: {
    id: 'admin.shell.errorNotice.code.invalidWebhookUrl',
    defaultMessage: 'Webhook URL must be a {host} URL',
  },
  CONNECTION_TEST_FAILED: {
    id: 'admin.shell.errorNotice.code.connectionTestFailed',
    defaultMessage: 'The connection test failed (HTTP {status}). Check the details and try again.',
  },
  PROVIDER_REQUEST_FAILED: {
    id: 'admin.shell.errorNotice.code.providerRequestFailed',
    defaultMessage: 'The request to the provider failed (HTTP {status}). Try again.',
  },
  INVALID_API_TOKEN: {
    id: 'admin.shell.errorNotice.code.invalidApiToken',
    defaultMessage: 'Invalid API token. Please check your Shortcut API token and try again.',
  },
  INVALID_NTFY_URL: {
    id: 'admin.shell.errorNotice.code.invalidNtfyUrl',
    defaultMessage:
      'Enter a valid ntfy topic URL, e.g. https://ntfy.sh/my-topic (topics may only contain letters, numbers, - and _)',
  },
  INVALID_ORGANIZATION_URL: {
    id: 'admin.shell.errorNotice.code.invalidOrganizationUrl',
    defaultMessage:
      'Invalid Azure DevOps URL. Use https://dev.azure.com/your-organization or https://your-organization.visualstudio.com',
  },
  INTEGRATION_NOT_CONNECTED: {
    id: 'admin.shell.errorNotice.code.integrationNotConnected',
    defaultMessage: 'This integration is not connected',
  },
  PLATFORM_CREDENTIALS_NOT_CONFIGURED: {
    id: 'admin.shell.errorNotice.code.platformCredentialsNotConfigured',
    defaultMessage:
      'Platform credentials are not configured. Configure them in integration settings first.',
  },
  DISCORD_CHANNEL_NO_ACCESS: {
    id: 'admin.shell.errorNotice.code.discordChannelNoAccess',
    defaultMessage: 'Give the bot access to this channel in Discord, then try again.',
  },
  GITHUB_INBOX_UNAVAILABLE: {
    id: 'admin.shell.errorNotice.code.githubInboxUnavailable',
    defaultMessage: 'Connect or resume GitHub before turning on the inbox channel.',
  },
  ORG_MISMATCH: {
    id: 'admin.shell.errorNotice.code.orgMismatch',
    defaultMessage: 'Work item must belong to the connected organization ({organization})',
  },
  SITE_MISMATCH: {
    id: 'admin.shell.errorNotice.code.siteMismatch',
    defaultMessage: 'Issue must belong to the connected Jira site ({host})',
  },
  REPO_MISMATCH: {
    id: 'admin.shell.errorNotice.code.repoMismatch',
    defaultMessage: 'Issue must belong to the connected repository ({repository})',
  },
  SYNC_REQUEST_FAILED: {
    id: 'admin.shell.errorNotice.code.syncRequestFailed',
    defaultMessage: 'Could not complete this sync request. Refresh and try again.',
  },
  SYNC_ITEM_UNAVAILABLE: {
    id: 'admin.shell.errorNotice.code.syncItemUnavailable',
    defaultMessage: 'Sync item unavailable',
  },
  SYNC_NOT_PERMITTED: {
    id: 'admin.shell.errorNotice.code.syncNotPermitted',
    defaultMessage: 'Not permitted',
  },
  SYNC_ACTION_UNAVAILABLE: {
    id: 'admin.shell.errorNotice.code.syncActionUnavailable',
    defaultMessage: 'This action is no longer available',
  },
  SYNC_CONNECTION_UNAVAILABLE: {
    id: 'admin.shell.errorNotice.code.syncConnectionUnavailable',
    defaultMessage:
      'The original connection is unavailable. Review the remote item directly; this request cannot run on a replacement connection.',
  },
  SYNC_REMOTE_UNCONFIRMED: {
    id: 'admin.shell.errorNotice.code.syncRemoteUnconfirmed',
    defaultMessage: 'Inspect and confirm the remote item first',
  },
  SYNC_INVALID_REQUEST: {
    id: 'admin.shell.errorNotice.code.syncInvalidRequest',
    defaultMessage: 'Invalid recovery request',
  },
  SYNC_CHANGED: {
    id: 'admin.shell.errorNotice.code.syncChanged',
    defaultMessage: 'This sync changed. Refresh and try again.',
  },
  SYNC_ORIGINAL_DATA_UNAVAILABLE: {
    id: 'admin.shell.errorNotice.code.syncOriginalDataUnavailable',
    defaultMessage: 'The original data is no longer available',
  },
  SYNC_REMOTE_CHECK_UNAVAILABLE: {
    id: 'admin.shell.errorNotice.code.syncRemoteCheckUnavailable',
    defaultMessage: 'Remote verification is unavailable for this connection',
  },
  SYNC_CONNECTION_CHANGED: {
    id: 'admin.shell.errorNotice.code.syncConnectionChanged',
    defaultMessage: 'The connection changed. This sync cannot use the new connection.',
  },
  SYNC_DESTINATION_CHANGED: {
    id: 'admin.shell.errorNotice.code.syncDestinationChanged',
    defaultMessage: 'The destination changed. This sync cannot use the new destination.',
  },
  SYNC_REMOTE_CHECK_FAILED: {
    id: 'admin.shell.errorNotice.code.syncRemoteCheckFailed',
    defaultMessage:
      'Could not verify that item in the original destination. Check its reference and connection.',
  },
} as const

/** The refusal values a code's words may name; each is kept as `{name}` until filled. */
export const ERROR_CODE_VALUE_NAMES = [
  'max',
  'event',
  'names',
  'status',
  'host',
  'organization',
  'repository',
  'field',
  'login',
] as const

export type ErrorCode = keyof typeof ERROR_CODE_MESSAGES

/**
 * True for a refusal the server explains by a code listed in
 * ERROR_CODE_MESSAGES: its sentence is written for the person who acted.
 */
export function hasWordedCode(error: unknown): boolean {
  if (error === null || typeof error !== 'object' || !('code' in error)) return false
  return typeof error.code === 'string' && Object.hasOwn(ERROR_CODE_MESSAGES, error.code)
}
