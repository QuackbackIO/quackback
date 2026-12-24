/**
 * What the integrations pages show as written in every language: provider
 * names (product names) and the provider's own words a step points at (its
 * screens, fields and modules, which the teammate finds in the provider's
 * own interface under those names).
 */

/** Provider names, case and spelling as each provider writes its own. */
export const PROVIDER_NAMES =
  /(Asana|Azure DevOps|Azure AD|ClickUp|Discord|Freshdesk|GitHub|GitLab(\.com)?|HubSpot|Intercom|Jira|Linear|Make|Monday\.com|n8n|Notion|ntfy(\.sh)?|Salesforce|Segment|Shortcut|Slack|Microsoft Teams|Teams|Stripe|Trello|Zapier|Zendesk|Integromat)(?![A-Za-z])/g

/**
 * The provider's own words that steps quote as the provider shows them, and
 * the short technical names translations keep (URL, PAT, CRM).
 */
export const PROVIDER_TERMS = [
  'Work Items (Read & Write)',
  'Webhooks by Zapier',
  'Catch Hook',
  'Webhooks',
  'Webhook',
  'Application ID',
  'Secret',
  'Connected App',
  'Power-Up',
  'Customers',
  'Title',
  'Basic Information > App Credentials',
  'Profile Settings → API Key',
  'identify',
  'Zap',
  'URL',
  'URI',
  'PAT',
  'CRM',
  '@Quackback',
  '/quackback',
]
