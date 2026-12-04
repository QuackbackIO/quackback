import type { RuleName } from './admin-consistency.rules'

/**
 * Files (or, for registry-pages, registry paths) that do not comply with a
 * rule. Every entry is a deliberate exception with its reason above it. The
 * guard fails on an offender that is not listed and on a listed entry that no
 * longer offends, so entries are only ever removed.
 */
export const ALLOWLIST: Record<RuleName, string[]> = {
  'page-shell': [],
  'page-width': [],
  'registry-pages': [
    // A module label with no page of its own: its URL redirects to the first page of the module.
    '/admin/settings/feedback',
    // A module label with no page of its own: its URL redirects to the first page of the module.
    '/admin/settings/support',
    // A module label with no page of its own: its URL redirects to the first tab of the module.
    '/admin/settings/ai',
  ],
  'create-labels': [
    // The webhook events by the names the API gives them ("New Post Created").
    'components/admin/settings/webhooks/webhook-event-words.ts',
  ],
  'no-dashes': [],
  'tab-icons': [],
  'toggle-rows': [
    // The Agent and Copilot switch tiles side by side in the Skills and guidance dialogs.
    'components/admin/automation/agent-copilot-switches.tsx',
    // The Agent's on switch with its confirm dialog; WhereItWorksCard puts it in a SettingRow.
    'components/admin/automation/assistant-deployment-card.tsx',
    // Copilot's on switch with its confirm dialog; WhereItWorksCard puts it in a SettingRow.
    'components/admin/automation/copilot-deployment-card.tsx',
    // Two switches per knowledge source, in the Agent and Copilot columns of a grid.
    'components/admin/automation/assistant-knowledge-card.tsx',
    // A switch on a provider tile in a card grid, not a setting row.
    'components/admin/settings/auth-shared/oauth-provider-grid.tsx',
    // A switch inside a dense draggable row of the portal tab list.
    'components/admin/settings/branding/portal-nav-editor.tsx',
    // The Enabled switch sits in the page header actions, not in a setting row.
    'components/admin/settings/security/identity-providers/provider-detail-page.tsx',
    // A switch inside a provider list row, not a setting row.
    'components/admin/settings/security/identity-providers/provider-list.tsx',
    // One switch per email in the dense list of Settings > Email, and in its sheet.
    'components/admin/settings/email/email-row-control.tsx',
    // A switch inside a dense draggable row.
    'components/admin/settings/statuses/status-list.tsx',
    // A per-field Visible switch inside a dense draggable row.
    'components/admin/settings/tickets/fields-editor.tsx',
  ],
  palette: [
    // Avatar hues picked from the connector's name, so each connector keeps its own colour.
    'components/admin/automation/connectors/connector-mark.tsx',
    // Per-provider brand tints for integration badges.
    'components/admin/settings/integrations/integration-ui.tsx',
  ],
  ellipsis: [
    // Also edited by the open portal builder stack; fixed after it merges.
    'components/admin/conversation/copilot-panel.tsx',
    'components/admin/feedback/voters-avatar-stack.tsx',
  ],
  exclamation: [],
  uppercase: [
    // Also edited by the open portal builder stack; fixed after it merges.
    'components/admin/settings/security/audit-log-page.tsx',
  ],
}
