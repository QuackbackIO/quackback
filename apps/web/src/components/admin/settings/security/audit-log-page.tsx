/**
 * Admin audit-log feed. Renders a paginated table of recent security-
 * sensitive actions with filters (event type, outcome, time range)
 * and a CSV export of the currently-filtered window.
 */
import { useMemo, useState } from 'react'
import { useSuspenseQuery } from '@tanstack/react-query'
import { ASSISTANT_CONFIG_EVENT_LABELS } from '@/lib/shared/assistant/config-audit-events'
import {
  FormattedMessage,
  defineMessage,
  defineMessages,
  useIntl,
  type IntlShape,
  type MessageDescriptor,
} from 'react-intl'
import { useDebouncedValue } from '@/lib/client/hooks/use-debounced-value'
import { ArrowDownTrayIcon } from '@heroicons/react/24/solid'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { adminQueries } from '@/lib/client/queries/admin'
import type { AuditEventRow } from '@/lib/server/functions/audit-log'
import type { AuditEventType } from '@/lib/server/audit/log'
import type { AuditChannel } from '@/lib/shared/audit-attribution'
import { displayAssistantName } from '@/lib/shared/assistant/config'

/**
 * Event-type catalog for the filter dropdown. Mirrors the
 * AuditEventType union, sourced from the server to keep the two in
 * lockstep would be neat, but a curated short list is friendlier for
 * the dropdown.
 *
 * Shape: `{ label, value, group?, excludeByDefault? }`. Items without a
 * `group` appear at the top (ungrouped). `excludeByDefault` marks high-
 * volume events that should not be shown on initial load; honored by any
 * future multi-select variant of this filter.
 */
interface FilterEventOption {
  label: MessageDescriptor
  value: string
  group?: EventGroup
  excludeByDefault?: boolean
}

type EventGroup = keyof typeof EVENT_GROUPS

const EVENT_GROUPS = defineMessages({
  portal: { id: 'admin.settings.workspace.auditLogPage.group.portal', defaultMessage: 'Portal' },
  labs: { id: 'admin.settings.workspace.auditLogPage.group.labs', defaultMessage: 'Labs' },
  apiAndMcp: {
    id: 'admin.settings.workspace.auditLogPage.group.apiAndMcp',
    defaultMessage: 'API and MCP',
  },
  settings: {
    id: 'admin.settings.workspace.auditLogPage.group.settings',
    defaultMessage: 'Settings',
  },
  widgetActivity: {
    id: 'admin.settings.workspace.auditLogPage.group.widgetActivity',
    defaultMessage: 'Widget activity',
  },
  aiConfig: {
    id: 'admin.settings.workspace.auditLogPage.group.aiConfig',
    defaultMessage: 'AI config',
  },
  integrations: {
    id: 'admin.settings.workspace.auditLogPage.group.integrations',
    defaultMessage: 'Integrations and webhooks',
  },
  credentials: {
    id: 'admin.settings.workspace.auditLogPage.group.credentials',
    defaultMessage: 'API keys and credentials',
  },
  emailAndDomains: {
    id: 'admin.settings.workspace.auditLogPage.group.emailAndDomains',
    defaultMessage: 'Email and domains',
  },
})

const WIDGET_ACTIVITY_GROUP: EventGroup = 'widgetActivity'

/** The AI config events in the teammate's language; a new event without words fails to compile. */
const ASSISTANT_EVENT_WORDS: Record<keyof typeof ASSISTANT_CONFIG_EVENT_LABELS, MessageDescriptor> =
  {
    'assistant.guidance.created': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantGuidanceCreated',
      defaultMessage: 'Guidance added',
    },
    'assistant.guidance.updated': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantGuidanceUpdated',
      defaultMessage: 'Guidance updated',
    },
    'assistant.guidance.reordered': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantGuidanceReordered',
      defaultMessage: 'Guidance reordered',
    },
    'assistant.guidance.deleted': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantGuidanceDeleted',
      defaultMessage: 'Guidance deleted',
    },
    'assistant.custom_action.created': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantCustomActionCreated',
      defaultMessage: 'Custom action added (legacy)',
    },
    'assistant.custom_action.updated': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantCustomActionUpdated',
      defaultMessage: 'Custom action updated (legacy)',
    },
    'assistant.custom_action.deleted': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantCustomActionDeleted',
      defaultMessage: 'Custom action deleted (legacy)',
    },
    'assistant.connector.created': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantConnectorCreated',
      defaultMessage: 'Connector added',
    },
    'assistant.connector.updated': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantConnectorUpdated',
      defaultMessage: 'Connector updated',
    },
    'assistant.connector.deleted': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantConnectorDeleted',
      defaultMessage: 'Connector removed',
    },
    'assistant.connector.refreshed': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantConnectorRefreshed',
      defaultMessage: 'Connector tools refreshed',
    },
    'assistant.skill.created': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantSkillCreated',
      defaultMessage: 'Skill added',
    },
    'assistant.skill.updated': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantSkillUpdated',
      defaultMessage: 'Skill updated',
    },
    'assistant.skill.deleted': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantSkillDeleted',
      defaultMessage: 'Skill deleted',
    },
    'assistant.tool_controls.changed': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantToolControlsChanged',
      defaultMessage: 'Action settings changed',
    },
    'assistant.surfaces.changed': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantSurfacesChanged',
      defaultMessage: 'Channel guidance changed',
    },
    'assistant.basics.changed': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantBasicsChanged',
      defaultMessage: 'Response style changed',
    },
    'assistant.identity.changed': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantIdentityChanged',
      defaultMessage: 'Identity changed',
    },
    'assistant.voice.changed': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantVoiceChanged',
      defaultMessage: 'Response style changed',
    },
    'assistant.instructions.changed': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantInstructionsChanged',
      defaultMessage: 'Writing guidelines changed',
    },
    'assistant.knowledge.changed': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantKnowledgeChanged',
      defaultMessage: 'Knowledge sources changed',
    },
    'assistant.capabilities.changed': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantCapabilitiesChanged',
      defaultMessage: 'Copilot capabilities changed',
    },
    'assistant.tools.changed': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantToolsChanged',
      defaultMessage: 'Tool permissions changed',
    },
    'assistant.channels.changed': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantChannelsChanged',
      defaultMessage: 'Channel guidance changed',
    },
    'assistant.deployment.changed': {
      id: 'admin.settings.workspace.auditLogPage.event.assistantDeploymentChanged',
      defaultMessage: 'Automatic replies changed',
    },
  }

/**
 * Changes to webhooks, integrations, credentials, API keys, email sending and
 * domains. Keyed by the event type, so a new event in one of these families
 * without a group and words fails to compile.
 */
type AdminChangeEvent = Extract<
  AuditEventType,
  | `webhook.${string}`
  | `integration.${string}`
  | `platform_credentials.${string}`
  | `auth_provider.${string}`
  | `api_key.${string}`
  | `email.sending_${string}`
  | `email.sender.${string}`
  | `email.inbound_${string}`
  | `domain.${string}`
  | `section_domain.${string}`
>

const ADMIN_CHANGE_EVENTS: Record<
  AdminChangeEvent,
  { group: EventGroup; label: MessageDescriptor }
> = {
  'webhook.created': {
    group: 'integrations',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.webhookCreated',
      defaultMessage: 'Webhook added',
    },
  },
  'webhook.updated': {
    group: 'integrations',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.webhookUpdated',
      defaultMessage: 'Webhook updated',
    },
  },
  'webhook.deleted': {
    group: 'integrations',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.webhookDeleted',
      defaultMessage: 'Webhook deleted',
    },
  },
  'webhook.secret_rotated': {
    group: 'integrations',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.webhookSecretRotated',
      defaultMessage: 'Webhook secret rotated',
    },
  },
  'integration.connected': {
    group: 'integrations',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.integrationConnected',
      defaultMessage: 'Integration connected',
    },
  },
  'integration.updated': {
    group: 'integrations',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.integrationUpdated',
      defaultMessage: 'Integration updated',
    },
  },
  'integration.disconnected': {
    group: 'integrations',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.integrationDisconnected',
      defaultMessage: 'Integration disconnected',
    },
  },
  'integration.channel.added': {
    group: 'integrations',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.integrationChannelAdded',
      defaultMessage: 'Notification channel added',
    },
  },
  'integration.channel.updated': {
    group: 'integrations',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.integrationChannelUpdated',
      defaultMessage: 'Notification channel updated',
    },
  },
  'integration.channel.removed': {
    group: 'integrations',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.integrationChannelRemoved',
      defaultMessage: 'Notification channel removed',
    },
  },
  'integration.destination.added': {
    group: 'integrations',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.integrationDestinationAdded',
      defaultMessage: 'Repository added',
    },
  },
  'integration.destination.removed': {
    group: 'integrations',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.integrationDestinationRemoved',
      defaultMessage: 'Repository removed',
    },
  },
  'integration.user_mapping.added': {
    group: 'integrations',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.integrationUserMappingAdded',
      defaultMessage: 'Account matched',
    },
  },
  'integration.user_mapping.removed': {
    group: 'integrations',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.integrationUserMappingRemoved',
      defaultMessage: 'Account match removed',
    },
  },
  'platform_credentials.saved': {
    group: 'credentials',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.platformCredentialsSaved',
      defaultMessage: 'Integration credentials saved',
    },
  },
  'platform_credentials.deleted': {
    group: 'credentials',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.platformCredentialsDeleted',
      defaultMessage: 'Integration credentials deleted',
    },
  },
  'auth_provider.credentials.saved': {
    group: 'credentials',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.authProviderCredentialsSaved',
      defaultMessage: 'Sign-in provider credentials saved',
    },
  },
  'auth_provider.credentials.deleted': {
    group: 'credentials',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.authProviderCredentialsDeleted',
      defaultMessage: 'Sign-in provider credentials deleted',
    },
  },
  'api_key.created': {
    group: 'credentials',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.apiKeyCreated',
      defaultMessage: 'API key created',
    },
  },
  'api_key.updated': {
    group: 'credentials',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.apiKeyUpdated',
      defaultMessage: 'API key renamed',
    },
  },
  'api_key.rotated': {
    group: 'credentials',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.apiKeyRotated',
      defaultMessage: 'API key rotated',
    },
  },
  'api_key.revoked': {
    group: 'credentials',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.apiKeyRevoked',
      defaultMessage: 'API key revoked',
    },
  },
  'api_key.role_changed': {
    group: 'credentials',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.apiKeyRoleChanged',
      defaultMessage: 'API key role changed',
    },
  },
  'api_key.personal_policy.changed': {
    group: 'credentials',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.apiKeyPersonalPolicyChanged',
      defaultMessage: 'Personal API key policy changed',
    },
  },
  'email.sending_address.added': {
    group: 'emailAndDomains',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.emailSendingAddressAdded',
      defaultMessage: 'Sending address added',
    },
  },
  'email.sending_address.renamed': {
    group: 'emailAndDomains',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.emailSendingAddressRenamed',
      defaultMessage: 'Sending address renamed',
    },
  },
  'email.sending_address.removed': {
    group: 'emailAndDomains',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.emailSendingAddressRemoved',
      defaultMessage: 'Sending address removed',
    },
  },
  'email.sending_domain.check_restarted': {
    group: 'emailAndDomains',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.emailSendingDomainCheckRestarted',
      defaultMessage: 'Sending domain checks restarted',
    },
  },
  'email.sending_domain.removed': {
    group: 'emailAndDomains',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.emailSendingDomainRemoved',
      defaultMessage: 'Sending domain removed',
    },
  },
  'email.sender.changed': {
    group: 'emailAndDomains',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.emailSenderChanged',
      defaultMessage: 'Email sender changed',
    },
  },
  'email.inbound_forwarding.set': {
    group: 'emailAndDomains',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.emailInboundForwardingSet',
      defaultMessage: 'Email forwarding set',
    },
  },
  'email.inbound_forwarding.cleared': {
    group: 'emailAndDomains',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.emailInboundForwardingCleared',
      defaultMessage: 'Email forwarding cleared',
    },
  },
  'email.inbound_trust.changed': {
    group: 'emailAndDomains',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.emailInboundTrustChanged',
      defaultMessage: 'Inbound email trust changed',
    },
  },
  'domain.added': {
    group: 'emailAndDomains',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.domainAdded',
      defaultMessage: 'Domain added',
    },
  },
  'domain.verified': {
    group: 'emailAndDomains',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.domainVerified',
      defaultMessage: 'Domain verified',
    },
  },
  'domain.removed': {
    group: 'emailAndDomains',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.domainRemoved',
      defaultMessage: 'Domain removed',
    },
  },
  'section_domain.changed': {
    group: 'emailAndDomains',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.sectionDomainChanged',
      defaultMessage: 'Section web address changed',
    },
  },
  'section_domain.verified': {
    group: 'emailAndDomains',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.sectionDomainVerified',
      defaultMessage: 'Section web address verified',
    },
  },
}

const FILTER_EVENT_TYPES: FilterEventOption[] = [
  {
    label: { id: 'admin.settings.workspace.auditLogPage.event.all', defaultMessage: 'All events' },
    value: 'all',
  },
  {
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.ssoEnforcementDomainEnabled',
      defaultMessage: 'SSO enforcement enabled (domain)',
    },
    value: 'sso.enforcement.domain.enabled',
  },
  {
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.ssoEnforcementDomainDisabled',
      defaultMessage: 'SSO enforcement disabled (domain)',
    },
    value: 'sso.enforcement.domain.disabled',
  },
  {
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.ssoConfigChanged',
      defaultMessage: 'SSO config changed',
    },
    value: 'sso.config.changed',
  },
  {
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.authPasswordEnabled',
      defaultMessage: 'Password sign-in enabled',
    },
    value: 'auth.password.enabled',
  },
  {
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.authPasswordDisabled',
      defaultMessage: 'Password sign-in disabled',
    },
    value: 'auth.password.disabled',
  },
  {
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.authMagicLinkEnabled',
      defaultMessage: 'Email sign-in enabled',
    },
    value: 'auth.magic_link.enabled',
  },
  {
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.authMagicLinkDisabled',
      defaultMessage: 'Email sign-in disabled',
    },
    value: 'auth.magic_link.disabled',
  },
  {
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.twoFactorResetByAdmin',
      defaultMessage: 'Two-factor reset by admin',
    },
    value: 'two_factor.reset_by_admin',
  },
  {
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.restoreSideEffectsSettled',
      defaultMessage: 'Restore: external side effects settled',
    },
    value: 'restore.side_effects_settled',
  },
  {
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.emailSwitchChanged',
      defaultMessage: 'Email turned on or off',
    },
    value: 'email.switch.changed',
  },
  {
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.emailFooterChanged',
      defaultMessage: 'Email footer changed',
    },
    value: 'email.footer.changed',
  },
  {
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.statusSubscriberConfirmed',
      defaultMessage: 'Status subscriber confirmed by email',
    },
    value: 'status.subscriber.confirmed',
  },
  {
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.statusSubscriberRemoved',
      defaultMessage: 'Status subscriber removed',
    },
    value: 'status.subscriber.removed',
  },
  {
    group: 'portal',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.portalAllowedDomainsChanged',
      defaultMessage: 'Allowed domains changed',
    },
    value: 'portal.allowed_domains.changed',
  },
  {
    group: 'portal',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.portalAllowedSegmentsChanged',
      defaultMessage: 'Allowed segments changed',
    },
    value: 'portal.allowed_segments.changed',
  },
  {
    group: 'portal',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.segmentCreated',
      defaultMessage: 'Segment created',
    },
    value: 'segment.created',
  },
  {
    group: 'portal',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.segmentUpdated',
      defaultMessage: 'Segment updated',
    },
    value: 'segment.updated',
  },
  {
    group: 'portal',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.segmentDeleted',
      defaultMessage: 'Segment deleted',
    },
    value: 'segment.deleted',
  },
  {
    group: 'portal',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.portalAccessDenied',
      defaultMessage: 'Access denied',
    },
    value: 'portal.access.denied',
  },
  {
    group: 'portal',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.portalInviteAccepted',
      defaultMessage: 'Invite accepted',
    },
    value: 'portal.invite.accepted',
  },
  {
    group: 'portal',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.portalInviteExpired',
      defaultMessage: 'Invite expired',
    },
    value: 'portal.invite.expired',
  },
  {
    group: 'portal',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.portalInviteHeld',
      defaultMessage: 'Invite held',
    },
    value: 'portal.invite.held',
  },
  {
    group: 'portal',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.portalInviteLinkMinted',
      defaultMessage: 'Invite link minted',
    },
    value: 'portal.invite.link_minted',
  },
  {
    group: 'portal',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.portalInviteResent',
      defaultMessage: 'Invite resent',
    },
    value: 'portal.invite.resent',
  },
  {
    group: 'portal',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.portalInviteRevoked',
      defaultMessage: 'Invite revoked',
    },
    value: 'portal.invite.revoked',
  },
  {
    group: 'portal',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.portalInviteSent',
      defaultMessage: 'Invite sent',
    },
    value: 'portal.invite.sent',
  },
  {
    group: 'portal',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.authSigninFailed',
      defaultMessage: 'Sign-in failed',
    },
    value: 'auth.signin.failed',
  },
  {
    group: 'portal',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.portalCustomisePublished',
      defaultMessage: 'Customisation published',
    },
    value: 'portal.customise.published',
  },
  {
    group: 'portal',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.portalVisibilityChanged',
      defaultMessage: 'Visibility changed',
    },
    value: 'portal.visibility.changed',
  },
  {
    group: 'labs',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.labsExperimentChanged',
      defaultMessage: 'Experiment changed',
    },
    value: 'labs.experiment.changed',
  },
  {
    group: 'apiAndMcp',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.apiWrite',
      defaultMessage: 'API write',
    },
    value: 'api.write',
  },
  {
    group: 'apiAndMcp',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.apiImport',
      defaultMessage: 'API import',
    },
    value: 'api.import',
  },
  {
    group: 'apiAndMcp',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.mcpToolCall',
      defaultMessage: 'MCP tool call',
    },
    value: 'mcp.tool_call',
  },
  {
    group: 'settings',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.settingsApplied',
      defaultMessage: 'Settings applied',
    },
    value: 'settings.applied',
  },
  {
    group: 'settings',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.settingsUndone',
      defaultMessage: 'Settings undone',
    },
    value: 'settings.undone',
  },
  {
    group: 'portal',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.portalWidgetSigninChanged',
      defaultMessage: 'Widget sign-in changed',
    },
    value: 'portal.widget_signin.changed',
  },
  {
    group: 'widgetActivity',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.portalWidgetHandshakeConsumed',
      defaultMessage: 'Handshake consumed',
    },
    value: 'portal.widget_handshake.consumed',
    excludeByDefault: true,
  },
  {
    group: 'widgetActivity',
    label: {
      id: 'admin.settings.workspace.auditLogPage.event.portalWidgetHandshakeInvalid',
      defaultMessage: 'Handshake invalid',
    },
    value: 'portal.widget_handshake.invalid',
  },
  // AI config changelog events. The assistant admin page reads the same set
  // from the shared label map so the two can never list a different set.
  ...(
    Object.keys(ASSISTANT_CONFIG_EVENT_LABELS) as (keyof typeof ASSISTANT_CONFIG_EVENT_LABELS)[]
  ).map((value) => ({ group: 'aiConfig' as const, label: ASSISTANT_EVENT_WORDS[value], value })),
  ...(Object.keys(ADMIN_CHANGE_EVENTS) as AdminChangeEvent[]).map((value) => ({
    ...ADMIN_CHANGE_EVENTS[value],
    value,
  })),
]

const TIME_RANGES = [
  {
    label: { id: 'admin.settings.workspace.auditLogPage.last7Days', defaultMessage: 'Last 7 days' },
    value: '7d',
  },
  {
    label: {
      id: 'admin.settings.workspace.auditLogPage.last30Days',
      defaultMessage: 'Last 30 days',
    },
    value: '30d',
  },
  {
    label: {
      id: 'admin.settings.workspace.auditLogPage.last90Days',
      defaultMessage: 'Last 90 days',
    },
    value: '90d',
  },
  {
    label: { id: 'admin.settings.workspace.auditLogPage.allTime', defaultMessage: 'All time' },
    value: 'all',
  },
] as const

type TimeRange = (typeof TIME_RANGES)[number]['value']

/**
 * Convert the time-range pick to a stable ISO timestamp. Stable in
 * two senses: (1) rounded to the start of the current minute so two
 * calls within 60s produce the same string, which keeps the loader
 * prefetch and the component's mount call landing on the same React
 * Query cache entry; (2) idempotent for repeated calls with the same
 * range in the same minute.
 */
export function rangeToFromIso(range: TimeRange): string | undefined {
  if (range === 'all') return undefined
  const days = range === '7d' ? 7 : range === '30d' ? 30 : 90
  // Floor to the minute so SSR + hydrate land on the same query key.
  const minuteMs = 60 * 1000
  const now = Math.floor(Date.now() / minuteMs) * minuteMs
  return new Date(now - days * 24 * 60 * 60 * 1000).toISOString()
}

// A stamp reads "May 13" and "12:48 AM", with the year in its title.
// audit-log retention caps at 365 days by default so every row is within the
// current year.
const STAMP_DATE: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }
const STAMP_TIME: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }
const STAMP_FULL: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
}

/**
 * Two-line timestamp: "May 13" above "12:48 AM", in the viewer's zone once
 * hydrated. Keeps the When column narrow without forcing the date string to
 * wrap mid-word when the table is squeezed by long target IDs.
 */
function StackedTimestamp({ iso }: { iso: string }) {
  const format = useLocalDateFormatter()
  return (
    <div className="flex flex-col leading-tight" title={format(iso, STAMP_FULL)}>
      <span>{format(iso, STAMP_DATE)}</span>
      <span className="text-xs">{format(iso, STAMP_TIME)}</span>
    </div>
  )
}

/** One-line timestamp for the stacked mobile rows: "May 13 12:48 AM". */
function InlineTimestamp({ iso }: { iso: string }) {
  const format = useLocalDateFormatter()
  return (
    <span title={format(iso, STAMP_FULL)}>
      {format(iso, STAMP_DATE)} {format(iso, STAMP_TIME)}
    </span>
  )
}

/**
 * Render the audit-log query result as CSV.
 *
 * Exported for testability, the CSV is the operator's primary
 * offline-forensics tool, so the column set is worth pinning with
 * unit tests rather than only exercising via the click path.
 */
export function rowsToCsv(rows: AuditEventRow[]): string {
  const headers = [
    'occurred_at',
    'event_type',
    'outcome',
    'actor_email',
    'actor_role',
    'actor_type',
    'auth_method',
    'actor_ip',
    'target_type',
    'target_id',
    'request_id',
    'metadata',
    'channel',
    'credential_kind',
    'credential_id',
    'client_name',
    'on_behalf_of_principal_id',
    'on_behalf_of',
  ]
  const escape = (v: unknown): string => {
    if (v === null || v === undefined) return ''
    let s = typeof v === 'string' ? v : JSON.stringify(v)
    // A spreadsheet runs a cell that starts like a formula. Several columns
    // carry text the actor chose (client names, emails), so a leading quote
    // keeps every such cell text.
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const lines = [
    headers.join(','),
    ...rows.map((r) =>
      [
        r.occurredAt,
        r.eventType,
        r.eventOutcome,
        r.actorEmail,
        r.actorRole,
        r.actorType,
        r.authMethod,
        r.actorIp,
        r.targetType,
        r.targetId,
        r.requestId,
        r.metadata,
        r.channel,
        r.credentialKind,
        r.credentialId,
        viaClientName(r),
        r.onBehalfOfPrincipalId,
        r.onBehalfOfName,
      ]
        .map(escape)
        .join(',')
    ),
  ]
  return lines.join('\n')
}

const VIA_CHANNEL: Partial<Record<AuditChannel, MessageDescriptor>> = defineMessages({
  api: { id: 'admin.auditLog.via.api', defaultMessage: 'via API' },
  mcp: { id: 'admin.auditLog.via.mcp', defaultMessage: 'via MCP' },
  assistant: { id: 'admin.auditLog.via.assistant', defaultMessage: 'via assistant' },
  workflow: { id: 'admin.auditLog.via.workflow', defaultMessage: 'via workflow' },
  system: { id: 'admin.auditLog.via.system', defaultMessage: 'via system' },
})

const VIA_ON_BEHALF_OF = defineMessage<{ name: string }>({
  id: 'admin.auditLog.via.onBehalfOf',
  defaultMessage: 'for {name}',
})

/**
 * The client name a row shows. An assistant row stored under the former default
 * name reads as the product name.
 */
function viaClientName(row: { channel: AuditChannel | null; clientName: string | null }) {
  if (row.channel !== 'assistant' || !row.clientName) return row.clientName
  return displayAssistantName(row.clientName)
}

/**
 * How a change that did not come from someone using the app arrived, and for
 * whom: "via MCP · Claude Desktop for James Morton". Null for a change made in
 * the app, and for a row with no attribution, so the normal row stays quiet.
 */
export function attributionLine(
  row: { channel: AuditChannel | null; clientName: string | null; onBehalfOfName: string | null },
  intl: Pick<IntlShape, 'formatMessage'>
): string | null {
  // `ui` has no line, and neither does a channel this build does not know.
  const channel = row.channel ? VIA_CHANNEL[row.channel] : undefined
  if (!channel) return null
  const via = [intl.formatMessage(channel), viaClientName(row)].filter(Boolean).join(' · ')
  if (!row.onBehalfOfName) return via
  return `${via} ${intl.formatMessage(VIA_ON_BEHALF_OF, { name: row.onBehalfOfName })}`
}

/**
 * The via line with the credential id after it, for the tooltip: a client
 * names itself, so two with look-alike names are told apart by their ids.
 */
export function attributionTooltip(
  row: {
    channel: AuditChannel | null
    clientName: string | null
    onBehalfOfName: string | null
    credentialId: string | null
  },
  intl: Pick<IntlShape, 'formatMessage'>
): string | null {
  const line = attributionLine(row, intl)
  if (!line) return null
  return row.credentialId ? `${line} (${row.credentialId})` : line
}

function ViaLine({ row }: { row: AuditEventRow }) {
  const intl = useIntl()
  const line = attributionLine(row, intl)
  if (!line) return null
  return (
    <span
      className="truncate text-xs text-muted-foreground"
      title={attributionTooltip(row, intl) ?? undefined}
    >
      {line}
    </span>
  )
}

/** What an event acted on, worded; a type not listed here shows as its code. */
const TARGET_TYPE_WORDS: Partial<Record<string, MessageDescriptor>> = defineMessages({
  user: {
    id: 'admin.settings.workspace.auditLogPage.targetType.user',
    defaultMessage: 'User',
  },
  company: {
    id: 'admin.settings.workspace.auditLogPage.targetType.company',
    defaultMessage: 'Company',
  },
  team: {
    id: 'admin.settings.workspace.auditLogPage.targetType.team',
    defaultMessage: 'Team',
  },
  ticket: {
    id: 'admin.settings.workspace.auditLogPage.targetType.ticket',
    defaultMessage: 'Ticket',
  },
  conversation: {
    id: 'admin.settings.workspace.auditLogPage.targetType.conversation',
    defaultMessage: 'Conversation',
  },
  webhook: {
    id: 'admin.settings.workspace.auditLogPage.targetType.webhook',
    defaultMessage: 'Webhook',
  },
  tag: {
    id: 'admin.settings.workspace.auditLogPage.targetType.tag',
    defaultMessage: 'Tag',
  },
  changelog: {
    id: 'admin.settings.workspace.auditLogPage.targetType.changelog',
    defaultMessage: 'Changelog',
  },
  principal: {
    id: 'admin.settings.workspace.auditLogPage.targetType.principal',
    defaultMessage: 'Person',
  },
  post: {
    id: 'admin.settings.workspace.auditLogPage.targetType.post',
    defaultMessage: 'Post',
  },
  comment: {
    id: 'admin.settings.workspace.auditLogPage.targetType.comment',
    defaultMessage: 'Comment',
  },
  article: {
    id: 'admin.settings.workspace.auditLogPage.targetType.article',
    defaultMessage: 'Article',
  },
  category: {
    id: 'admin.settings.workspace.auditLogPage.targetType.category',
    defaultMessage: 'Category',
  },
  board: {
    id: 'admin.settings.workspace.auditLogPage.targetType.board',
    defaultMessage: 'Board',
  },
  settings: {
    id: 'admin.settings.workspace.auditLogPage.targetType.settings',
    defaultMessage: 'Settings',
  },
  invitation: {
    id: 'admin.settings.workspace.auditLogPage.targetType.invitation',
    defaultMessage: 'Invitation',
  },
  role: {
    id: 'admin.settings.workspace.auditLogPage.targetType.role',
    defaultMessage: 'Role',
  },
  segment: {
    id: 'admin.settings.workspace.auditLogPage.targetType.segment',
    defaultMessage: 'Segment',
  },
  skill: {
    id: 'admin.settings.workspace.auditLogPage.targetType.skill',
    defaultMessage: 'Skill',
  },
  connector: {
    id: 'admin.settings.workspace.auditLogPage.targetType.connector',
    defaultMessage: 'Connector',
  },
  workspace: {
    id: 'admin.settings.workspace.auditLogPage.targetType.workspace',
    defaultMessage: 'Workspace',
  },
  identity_provider: {
    id: 'admin.settings.workspace.auditLogPage.targetType.identityProvider',
    defaultMessage: 'Identity provider',
  },
  sso_verified_domain: {
    id: 'admin.settings.workspace.auditLogPage.targetType.ssoVerifiedDomain',
    defaultMessage: 'Verified domain',
  },
  oauth_client: {
    id: 'admin.settings.workspace.auditLogPage.targetType.oauthClient',
    defaultMessage: 'OAuth app',
  },
  integration: {
    id: 'admin.settings.workspace.auditLogPage.targetType.integration',
    defaultMessage: 'Integration',
  },
  integration_credentials: {
    id: 'admin.settings.workspace.auditLogPage.targetType.integrationCredentials',
    defaultMessage: 'Integration credentials',
  },
  auth_provider: {
    id: 'admin.settings.workspace.auditLogPage.targetType.authProvider',
    defaultMessage: 'Sign-in provider',
  },
  api_key: {
    id: 'admin.settings.workspace.auditLogPage.targetType.apiKey',
    defaultMessage: 'API key',
  },
  channel_account: {
    id: 'admin.settings.workspace.auditLogPage.targetType.channelAccount',
    defaultMessage: 'Email address',
  },
  sending_domain: {
    id: 'admin.settings.workspace.auditLogPage.targetType.sendingDomain',
    defaultMessage: 'Sending domain',
  },
  domain: {
    id: 'admin.settings.workspace.auditLogPage.targetType.domain',
    defaultMessage: 'Domain',
  },
  section_domain: {
    id: 'admin.settings.workspace.auditLogPage.targetType.sectionDomain',
    defaultMessage: 'Section web address',
  },
})

/** Who acted when no email names them. */
const ACTOR_TYPE_WORDS: Partial<Record<string, MessageDescriptor>> = defineMessages({
  user: {
    id: 'admin.settings.workspace.auditLogPage.actorType.user',
    defaultMessage: '(user)',
  },
  service: {
    id: 'admin.settings.workspace.auditLogPage.actorType.service',
    defaultMessage: '(service)',
  },
  system: {
    id: 'admin.settings.workspace.auditLogPage.actorType.system',
    defaultMessage: '(system)',
  },
})

/**
 * The actor's role under their name: the role they held by name (an assigned
 * or custom role, or a workspace key's role) when the row recorded one, else
 * the tier older rows carry.
 */
export function actorRoleLabel(
  row: Pick<AuditEventRow, 'actorRole' | 'actorRoleName'>,
  intl: Pick<IntlShape, 'formatMessage'>
): string | null {
  if (row.actorRoleName) return row.actorRoleName
  if (!row.actorRole) return null
  return intl.formatMessage(
    {
      id: 'admin.settings.workspace.auditLogPage.actorRole',
      defaultMessage:
        '{role, select, admin {Admin} member {Member} user {Portal user} other {{raw}}}',
    },
    {
      role: row.actorRole,
      raw: row.actorRole.charAt(0).toUpperCase() + row.actorRole.slice(1),
    }
  )
}

function ActorCell({ row }: { row: AuditEventRow }) {
  const intl = useIntl()
  // Anonymous + service principals don't have an email, fall back to
  // actorType so the row is never blank. This is the in-table
  // surface for the 0070_audit_log_observability migration's
  // actorType + authMethod columns; request_id stays in the CSV.
  const actorWords = row.actorType ? ACTOR_TYPE_WORDS[row.actorType] : undefined
  const primary =
    row.actorEmail ??
    (actorWords ? intl.formatMessage(actorWords) : row.actorType ? `(${row.actorType})` : null)
  if (!primary)
    return (
      <span className="text-muted-foreground">
        <FormattedMessage id="admin.settings.workspace.auditLogPage.none" defaultMessage="None" />
      </span>
    )
  const role = actorRoleLabel(row, intl)
  return (
    <div className="flex flex-col">
      <span className="truncate">{primary}</span>
      {role || row.authMethod ? (
        <span className="text-xs text-muted-foreground">
          {/* A custom role's name is the workspace's own text, in any script. */}
          {role ? <span dir="auto">{role}</span> : null}
          {role && row.authMethod ? ' · ' : null}
          {row.authMethod}
        </span>
      ) : null}
      <ViaLine row={row} />
    </div>
  )
}

/**
 * Target cell: the type sits on the top line as a label and the ID
 * goes on a second line in monospace, truncated with a tooltip for
 * the full value. Stacking is what stops the long
 * `domain_01krf77nfbf23v3dmx5ztdjkzr` string from blowing out the
 * row width.
 */
function TargetCell({ row }: { row: AuditEventRow }) {
  const intl = useIntl()
  if (!row.targetType)
    return (
      <span className="text-muted-foreground">
        <FormattedMessage id="admin.settings.workspace.auditLogPage.none2" defaultMessage="None" />
      </span>
    )
  return (
    <div className="flex flex-col">
      <span className="text-xs uppercase tracking-wide text-muted-foreground">
        {TARGET_TYPE_WORDS[row.targetType]
          ? intl.formatMessage(TARGET_TYPE_WORDS[row.targetType]!)
          : row.targetType}
      </span>
      {row.targetId ? (
        <span className="truncate font-mono text-[11px]" title={row.targetId}>
          {row.targetId}
        </span>
      ) : null}
    </div>
  )
}

/** How an event ended, worded; an outcome not listed here shows as its code. */
const OUTCOME_WORDS: Partial<Record<string, MessageDescriptor>> = defineMessages({
  success: {
    id: 'admin.settings.workspace.auditLogPage.outcome.success',
    defaultMessage: 'success',
  },
  failure: {
    id: 'admin.settings.workspace.auditLogPage.outcome.failure',
    defaultMessage: 'failure',
  },
})

function OutcomeBadge({ outcome }: { outcome: AuditEventRow['eventOutcome'] }) {
  const intl = useIntl()
  const words = outcome ? OUTCOME_WORDS[outcome] : undefined
  return (
    <Badge variant={outcome === 'success' ? 'secondary' : 'destructive'} className="text-xs">
      {words ? intl.formatMessage(words) : outcome}
    </Badge>
  )
}

function downloadCsv(rows: AuditEventRow[]): void {
  const csv = rowsToCsv(rows)
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `audit-log-${new Date().toISOString().slice(0, 10)}.csv`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

export function AuditLogPage() {
  const intl = useIntl()
  const [eventType, setEventType] = useState<string>('all')
  const [timeRange, setTimeRange] = useState<TimeRange>('30d')
  const [actorEmailInput, setActorEmailInput] = useState<string>('')

  // Debounce so each keystroke doesn't fire a fresh server-fn request.
  // 300ms feels instant without spamming.
  const debouncedActorEmail = useDebouncedValue(actorEmailInput, 300)

  // High-volume events are hidden from the "All events" view by default.
  // admins who want to see them pick the specific event type from the
  // dropdown. No separate toggle: the dropdown selection already says
  // exactly what the admin wants to see.
  const defaultExcludedEventTypes = useMemo(
    () => FILTER_EVENT_TYPES.filter((o) => o.excludeByDefault).map((o) => o.value),
    []
  )

  const excludeEventTypes = useMemo(
    () => (eventType === 'all' ? defaultExcludedEventTypes : []),
    [eventType, defaultExcludedEventTypes]
  )

  const filters = useMemo(
    () => ({
      eventType: eventType === 'all' ? undefined : eventType,
      actorEmail: debouncedActorEmail.trim() || undefined,
      from: rangeToFromIso(timeRange),
      limit: 200,
      excludeEventTypes: excludeEventTypes.length > 0 ? excludeEventTypes : undefined,
    }),
    [eventType, timeRange, debouncedActorEmail, excludeEventTypes]
  )

  const { data } = useSuspenseQuery(adminQueries.auditEvents(filters))
  const rows = data.events

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select value={eventType} onValueChange={setEventType}>
            <SelectTrigger size="sm" className="w-full sm:w-64">
              <SelectValue
                placeholder={intl.formatMessage({
                  id: 'admin.settings.workspace.auditLogPage.eventType',
                  defaultMessage: 'Event type',
                })}
              />
            </SelectTrigger>
            <SelectContent>
              {/* Ungrouped items first */}
              {FILTER_EVENT_TYPES.filter((o) => !o.group).map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {intl.formatMessage(opt.label)}
                </SelectItem>
              ))}
              {/* Grouped items */}
              {Array.from(
                new Set(FILTER_EVENT_TYPES.filter((o) => !!o.group).map((o) => o.group!))
              ).map((group) => (
                <SelectGroup key={group}>
                  <SelectLabel className="text-muted-foreground px-2 py-1">
                    {intl.formatMessage(EVENT_GROUPS[group])}
                  </SelectLabel>
                  {group === WIDGET_ACTIVITY_GROUP && (
                    <p className="px-2 pb-1 text-xs text-muted-foreground leading-snug">
                      <FormattedMessage
                        id="admin.settings.workspace.auditLogPage.highVolumeOnActive"
                        defaultMessage="High-volume on active workspaces. Pick a specific event to view it."
                      />
                    </p>
                  )}
                  {FILTER_EVENT_TYPES.filter((o) => o.group === group).map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {intl.formatMessage(opt.label)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
          <Select value={timeRange} onValueChange={(v) => setTimeRange(v as TimeRange)}>
            <SelectTrigger size="sm" className="w-full sm:w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TIME_RANGES.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {intl.formatMessage(opt.label)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            type="search"
            placeholder={intl.formatMessage({
              id: 'admin.settings.workspace.auditLogPage.filterByActorEmail',
              defaultMessage: 'Filter by actor email',
            })}
            value={actorEmailInput}
            onChange={(e) => setActorEmailInput(e.target.value)}
            className="h-9 w-full sm:w-56 text-xs"
            aria-label={intl.formatMessage({
              id: 'admin.settings.workspace.auditLogPage.filterAuditEventsBy',
              defaultMessage: 'Filter audit events by actor email',
            })}
          />
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => downloadCsv(rows)}
          disabled={rows.length === 0}
          className="h-9"
        >
          <ArrowDownTrayIcon className="size-3.5" />
          <FormattedMessage
            id="admin.settings.workspace.auditLogPage.exportCsv"
            defaultMessage="Export CSV"
          />
        </Button>
      </div>

      {/* md+: horizontal-scrolling fixed-width table. `overflow-x-auto`
       *  lets the table scroll rather than wrapping cells into
       *  single-word columns. `table-fixed` + explicit widths give the
       *  browser stable layout targets. */}
      <div className="hidden md:block overflow-x-auto rounded-md border">
        <Table className="table-fixed text-xs">
          <TableHeader>
            <TableRow>
              <TableHead className="w-[7rem]">
                <FormattedMessage
                  id="admin.settings.workspace.auditLogPage.when"
                  defaultMessage="When"
                />
              </TableHead>
              <TableHead className="w-[18rem]">
                <FormattedMessage
                  id="admin.settings.workspace.auditLogPage.event"
                  defaultMessage="Event"
                />
              </TableHead>
              <TableHead className="w-[16rem]">
                <FormattedMessage
                  id="admin.settings.workspace.auditLogPage.actor"
                  defaultMessage="Actor"
                />
              </TableHead>
              <TableHead className="w-[18rem]">
                <FormattedMessage
                  id="admin.settings.workspace.auditLogPage.target"
                  defaultMessage="Target"
                />
              </TableHead>
              <TableHead className="w-[5rem]">
                <FormattedMessage
                  id="admin.settings.workspace.auditLogPage.outcome"
                  defaultMessage="Outcome"
                />
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                  <FormattedMessage
                    id="admin.settings.workspace.auditLogPage.noAuditEventsMatch"
                    defaultMessage="No audit events match these filters yet."
                  />
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row) => {
                return (
                  <TableRow key={row.id}>
                    <TableCell className="whitespace-nowrap text-muted-foreground">
                      <StackedTimestamp iso={row.occurredAt} />
                    </TableCell>
                    <TableCell className="truncate font-mono" title={row.eventType}>
                      {row.eventType}
                    </TableCell>
                    <TableCell className="truncate">
                      <ActorCell row={row} />
                    </TableCell>
                    <TableCell>
                      <TargetCell row={row} />
                    </TableCell>
                    <TableCell>
                      <OutcomeBadge outcome={row.eventOutcome} />
                    </TableCell>
                  </TableRow>
                )
              })
            )}
          </TableBody>
        </Table>
      </div>

      {/* below md: stacked event cards */}
      <div className="md:hidden rounded-md border divide-y divide-border">
        {rows.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            <FormattedMessage
              id="admin.settings.workspace.auditLogPage.noAuditEventsMatch2"
              defaultMessage="No audit events match these filters yet."
            />
          </p>
        ) : (
          rows.map((row) => {
            return (
              <div key={row.id} className="p-3 space-y-2">
                {/* Primary: event type + outcome */}
                <div className="flex items-start justify-between gap-2">
                  <span
                    className="font-mono text-xs truncate text-foreground"
                    title={row.eventType}
                  >
                    {row.eventType}
                  </span>
                  <OutcomeBadge outcome={row.eventOutcome} />
                </div>
                {/* Secondary fields */}
                <div className="space-y-1 text-xs text-muted-foreground">
                  <div className="flex gap-2">
                    <span className="w-12 shrink-0 font-medium text-foreground/60">
                      <FormattedMessage
                        id="admin.settings.workspace.auditLogPage.when2"
                        defaultMessage="When"
                      />
                    </span>
                    <InlineTimestamp iso={row.occurredAt} />
                  </div>
                  {row.actorEmail || attributionLine(row, intl) ? (
                    <div className="flex gap-2">
                      <span className="w-12 shrink-0 font-medium text-foreground/60">
                        <FormattedMessage
                          id="admin.settings.workspace.auditLogPage.actor2"
                          defaultMessage="Actor"
                        />
                      </span>
                      <div className="flex min-w-0 flex-col">
                        <span className="truncate">
                          {row.actorEmail ?? (row.actorType ? `(${row.actorType})` : null)}
                        </span>
                        <ViaLine row={row} />
                      </div>
                    </div>
                  ) : null}
                  {row.targetType && (
                    <div className="flex gap-2">
                      <span className="w-12 shrink-0 font-medium text-foreground/60">
                        <FormattedMessage
                          id="admin.settings.workspace.auditLogPage.target2"
                          defaultMessage="Target"
                        />
                      </span>
                      <div className="min-w-0">
                        <span className="uppercase tracking-wide text-xs">{row.targetType}</span>
                        {row.targetId && (
                          <p className="font-mono text-[11px] truncate" title={row.targetId}>
                            {row.targetId}
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )
          })
        )}
      </div>

      {data.hasMore ? (
        <p className="text-xs text-muted-foreground">
          <FormattedMessage
            id="admin.settings.workspace.auditLogPage.showingRecent"
            defaultMessage={
              'Showing the most recent {count} events. Narrow the filters to see older entries.'
            }
            values={{ count: rows.length }}
          />
        </p>
      ) : null}
    </div>
  )
}
