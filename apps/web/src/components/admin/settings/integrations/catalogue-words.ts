/**
 * The integration catalogue's own words in the teammate's language: the
 * category chips and the platform credential field names. The server's
 * catalogue keeps the English the API reports; a name with no words here
 * shows as the catalogue names it.
 */
import { defineMessages, type IntlShape, type MessageDescriptor } from 'react-intl'
import type { IntegrationCategory } from '@/lib/shared/integration-types'

const CATEGORY: Record<IntegrationCategory, MessageDescriptor> = defineMessages({
  notifications: {
    id: 'admin.integrationCatalog.category.notifications',
    defaultMessage: 'Notifications',
  },
  issue_tracking: {
    id: 'admin.integrationCatalog.category.issueTracking',
    defaultMessage: 'Issue tracking',
  },
  support_crm: {
    id: 'admin.integrationCatalog.category.supportCrm',
    defaultMessage: 'Support & CRM',
  },
  user_data: { id: 'admin.integrationCatalog.category.userData', defaultMessage: 'User data' },
  automation: { id: 'admin.integrationCatalog.category.automation', defaultMessage: 'Automation' },
})

/** Credential field names, by the English the catalogue gives them. */
const CREDENTIAL_FIELD: Record<string, MessageDescriptor> = defineMessages({
  'Client ID': { id: 'admin.integrationCatalog.credential.clientId', defaultMessage: 'Client ID' },
  'Client Secret': {
    id: 'admin.integrationCatalog.credential.clientSecret',
    defaultMessage: 'Client Secret',
  },
  'OAuth Client ID': {
    id: 'admin.integrationCatalog.credential.oauthClientId',
    defaultMessage: 'OAuth Client ID',
  },
  'OAuth Client Secret': {
    id: 'admin.integrationCatalog.credential.oauthClientSecret',
    defaultMessage: 'OAuth Client Secret',
  },
  'Signing Secret': {
    id: 'admin.integrationCatalog.credential.signingSecret',
    defaultMessage: 'Signing Secret',
  },
  Secret: { id: 'admin.integrationCatalog.credential.secret', defaultMessage: 'Secret' },
  'Bot Token': { id: 'admin.integrationCatalog.credential.botToken', defaultMessage: 'Bot Token' },
  'Application ID': {
    id: 'admin.integrationCatalog.credential.applicationId',
    defaultMessage: 'Application ID',
  },
  'API Key': { id: 'admin.integrationCatalog.credential.apiKey', defaultMessage: 'API Key' },
  'API Secret': {
    id: 'admin.integrationCatalog.credential.apiSecret',
    defaultMessage: 'API Secret',
  },
  'Consumer Key': {
    id: 'admin.integrationCatalog.credential.consumerKey',
    defaultMessage: 'Consumer Key',
  },
  'Consumer Secret': {
    id: 'admin.integrationCatalog.credential.consumerSecret',
    defaultMessage: 'Consumer Secret',
  },
  'GitLab instance URL': {
    id: 'admin.integrationCatalog.credential.gitlabInstanceUrl',
    defaultMessage: 'GitLab instance URL',
  },
  'Zendesk Subdomain': {
    id: 'admin.integrationCatalog.credential.zendeskSubdomain',
    defaultMessage: 'Zendesk Subdomain',
  },
})

/** Credential field help, by the English the catalogue gives it. */
const CREDENTIAL_HELP: Record<string, MessageDescriptor> = defineMessages({
  'Leave blank to use GitLab.com. For a self-hosted instance, enter the base URL (https://gitlab.example.com).':
    {
      id: 'admin.integrationCatalog.credentialHelp.gitlabInstanceUrl',
      defaultMessage:
        'Leave blank to use GitLab.com. For a self-hosted instance, enter the base URL (https://gitlab.example.com).',
    },
  'Create an OAuth application on your GitLab instance and register the redirect URI shown above.':
    {
      id: 'admin.integrationCatalog.credentialHelp.gitlabApplication',
      defaultMessage:
        'Create an OAuth application on your GitLab instance and register the redirect URI shown above.',
    },
  'Found under Basic Information > App Credentials': {
    id: 'admin.integrationCatalog.credentialHelp.slackAppCredentials',
    defaultMessage: 'Found under Basic Information > App Credentials',
  },
})

export function categoryWord(intl: IntlShape, category: IntegrationCategory): string {
  return intl.formatMessage(CATEGORY[category])
}

export function credentialFieldWord(intl: IntlShape, label: string): string {
  const message = CREDENTIAL_FIELD[label]
  return message ? intl.formatMessage(message) : label
}

/** A credential field's help, or the catalogue's own words when it has none here. */
export function credentialHelpWord(intl: IntlShape, help: string): string {
  const message = CREDENTIAL_HELP[help]
  return message ? intl.formatMessage(message) : help
}
