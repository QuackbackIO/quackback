/**
 * Where each entitlement's gate sits, or will sit. Documentation, kept honest
 * by a test that every file named here holds its gate, and by one per seam
 * that drives the named entry point on a plan that does and does not grant the
 * key. An entry that reads "not wired:" names a verified seam with no live
 * gate, and the comment above its key in `cloud.types.ts` says why.
 */
import type { EntitlementKey } from './cloud.types'

export const ENTITLEMENT_CHOKEPOINTS: Record<EntitlementKey, string> = {
  customDomain:
    'lib/server/functions/cloud-identity.ts (mutateCloudCustomDomainFn); a section domain write refuses without it, as a value (setSectionDomain)',
  sso: 'lib/server/domains/settings/sso-management.ts (manageUpsertIdentityProvider)',
  aiAssistant:
    'lib/server/domains/assistant/assistant-liveness.ts (assistantLiveness), which the assistant turn and the widget and portal conversation reads all call',
  aiInsights:
    'lib/server/domains/summary/summary.service.ts (generateAndSavePostSummary), lib/server/domains/sentiment/sentiment.service.ts (analyzeSentiment)',
  aiDrafts:
    'lib/server/domains/assistant/copilot-gate.ts (gateCopilotAguiRequest, the shared gate for the drafting routes), lib/server/domains/macros/macro.service.ts (listMacros, createMacro)',
  aiArticleTranslation:
    'lib/server/domains/posts/post-translation.limits.ts (newTranslationsAllowed); turning a switch on is refused in assertTranslationCanTurnOn (domains/settings/automatic-translations)',
  workflows: 'lib/server/domains/workflows/workflow.service.ts (createWorkflow)',
  apiAccess: 'not wired: lib/server/domains/api/auth.ts (withApiKeyAuth)',
  mcpServer:
    'lib/server/mcp/handler.ts (handleMcpRequest, after auth), lib/server/domains/settings/settings.service.ts (updateDeveloperConfig when enabling)',
  webhooks: 'lib/server/domains/webhooks/webhook.service.ts (createWebhook)',
  auditLog: 'lib/server/functions/audit-log.ts (listAuditEventsFn)',
  hideBranding:
    'not wired: display-only via shouldShowPoweredBy; lib/server/domains/settings/cloud/powered-by.ts',
}
