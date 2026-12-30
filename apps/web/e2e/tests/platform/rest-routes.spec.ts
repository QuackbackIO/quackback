/**
 * One request per new route file. The scoped refusal must precede parsing
 * an ID or body, looking up a record, or contacting a provider. The other
 * REST journeys exercise successful requests with real records.
 */
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test } from '../../support/fixtures'
import { keyApi } from '../../product/api-rest-keys'
import { client, type Method } from '../../product/rest-journeys'

// Method, v1 path, and the permission where the refusal names one.
const routes: Record<string, string> = {
  'read:access': `
GET audit audit.view
GET boards/$boardId/access
GET invitations
GET keys/$keyId
GET keys
GET keys/policy
GET keys/roles
GET members/seats
GET portal/access
GET portal/invitations
GET roles/$roleId
GET roles
GET settings/email/configuration
GET teams/$teamId/members
GET teams/$teamId
GET teams
GET workspace/limits
`,
  'read:account': `
GET notifications
GET notifications/preferences
GET notifications/unread
GET profile/changelog
GET profile
GET settings/email/preview
GET workspace/owned
`,
  'read:article': `
GET languages/help-center
`,
  'read:billing': `
GET billing
GET billing/invoices
GET billing/limits
GET billing/plans
GET billing/usage
`,
  'read:chat': `
GET conversation-attributes/counts conversation.view
GET conversation-attributes conversation.view
GET conversation-tags conversation.view
GET conversation-tags/usage
GET conversations/$conversationId/attributes conversation.view
GET conversations/$conversationId/incident conversation.view
GET conversations/$conversationId/participants conversation.view
GET conversations/$conversationId/post-files conversation.view
GET conversations/$conversationId/posts conversation.view
GET conversations/$conversationId/transcript conversation.view
GET inbox/availability conversation.view
GET inbox/counts
GET inbox
PUT inbox-views/$inboxViewId/pin conversation.view
GET inbox-views conversation.view
GET macros/$macroId/preview
GET macros/$macroId
GET macros
GET messages/$messageId
GET messages/saved conversation.view
GET posts/$postId/conversations conversation.view
GET settings/email/log
GET settings/email/spam-filter
GET status/downtimes/$downtimeId/conversations conversation.view
GET status/incidents/$incidentId/conversations conversation.view
GET ticket-statuses/stages ticket.view
GET ticket-types/$ticketTypeId ticket.view
GET ticket-types ticket.view
GET ticket-types/usage
GET tickets/$ticketId/activity ticket.view
GET tickets/$ticketId/attributes ticket.view
GET tickets/$ticketId/issue-operations/$operationId ticket.view
GET tickets/$ticketId/issue-preview ticket.view
GET tickets/$ticketId/issues ticket.view
GET tickets/$ticketId/links ticket.view
POST tickets/$ticketId/mute ticket.view
GET tickets/$ticketId/provenance ticket.view
GET tickets/$ticketId/transcript ticket.view
POST tickets/$ticketId/unmute ticket.view
POST tickets/$ticketId/unwatch ticket.view
GET tickets/$ticketId/watch ticket.view
GET tickets/$ticketId/watchers ticket.view
`,
  'read:exports': `
GET exports/$exportId/download
GET exports/$exportId
GET exports
`,
  'read:feedback': `
GET ai/agent/deployment
GET ai/agent
GET ai/copilot
GET ai/guidance
GET ai/guidance/stats
GET ai/pages
GET ai/skills/$skillId
GET ai/skills
GET ai/tools
GET ai/websites
GET analytics/agent analytics.view
GET analytics/attributes analytics.view
GET analytics/copilot analytics.view
GET analytics/dashboard analytics.view
GET analytics/feedback analytics.view
GET analytics/support analytics.view
GET analytics/tools analytics.view
GET analytics/visitors analytics.view
GET changelog/labels changelog.view_draft
GET changelog/top changelog.view_draft
GET companies/$companyId/activity company.view
GET companies/$companyId/members company.view
GET company-attributes company.view
GET integration-sync integration.view
GET integrations/catalog integration.view
GET integrations integration.view
GET moderation/default
GET post-views post.view_private
GET posts/$postId/issues post.view_private
GET posts/$postId/merge-preview post.view_private
GET posts/$postId/status-audience post.view_private
GET posts/$postId/subscription post.view_private
GET posts/owners
GET segments/$slug segment.view
GET segments/attributes/values segment.view
GET segments segment.view
GET status/groups
GET status/incidents/linkable
GET status/monitors/$monitorId/uptime
GET status/overview
GET status/subscribers/counts
GET status/subscribers/follows
GET status/subscribers
GET status/subscribers/pending
GET status/templates
GET suggestions post.view_private
GET user-attributes user_attribute.view
GET user-tags people.view
GET users/$principalId/block people.view
GET users/$principalId/changelog people.view
GET users/$principalId/company company.view
GET users/$principalId/segments segment.view
GET users/$principalId/tags people.view
GET widget/install
`,
  'read:settings': `
GET ai/connectors/$connectorId
GET ai/connectors
GET assets/status
GET developers
GET domains/detail
GET domains
GET domains/sections
GET domains/sending
GET domains/sign-in
GET identity/domains
GET identity/methods
GET identity/oauth
GET identity/providers/$identityProviderId
GET identity/providers
GET imports/runs
GET integration-sync/$operationId
GET integrations/$integrationId/destinations
GET integrations/$integrationId/status-sync
GET integrations/$integrationId
GET integrations/credentials
GET integrations/issue-search
GET integrations/issue-statuses
GET languages
GET languages/messenger
GET languages/preview
GET portal/appearance
GET settings/email/sender
GET widget/configuration
GET widget/snippet
GET workspace
`,
  'write:access': `
PATCH identity/domains/$domainId auth.manage
PUT identity/providers/$identityProviderId/credentials auth.manage
POST identity/providers/$identityProviderId/domains/$domainId/verify auth.manage
POST identity/providers/$identityProviderId/domains auth.manage
PATCH identity/providers/$identityProviderId/mapping auth.manage
PUT identity/providers/$identityProviderId/redirect-style auth.manage
POST invitations/$invitationId/resend member.manage
DELETE invitations/$invitationId member.manage
PUT keys/$keyId/role api_key.manage
POST keys/$keyId/rotate api_key.manage
POST teams/$teamId/default team.manage
PUT workspace/limits/seats member.manage
`,
  'write:account': `
POST notifications/$notificationId/archive
POST notifications/$notificationId/read
POST notifications/archive
POST notifications/read
POST profile/avatar
POST settings/email/test
`,
  'write:article': `
POST assets/article-image help_center.manage
GET help-center/articles/$articleId/feedback-reasons help_center.manage
POST help-center/articles/$articleId/restore help_center.manage
GET help-center/articles/$articleId/translations/$locale/changes help_center.manage
POST help-center/articles/$articleId/translations/$locale/status help_center.manage
GET help-center/articles/$articleId/translations help_center.manage
GET help-center/articles/performance help_center.manage
GET help-center/articles/search-terms help_center.manage
POST help-center/categories/$categoryId/restore help_center.manage
GET help-center/categories/$categoryId/translations help_center.manage
`,
  'write:billing': `
POST billing/changes billing.manage
PUT billing/limits/board billing.manage
PUT billing/limits/components billing.manage
PUT billing/limits/domains billing.manage
PUT billing/limits/seats billing.manage
GET billing/reviews/$reviewId billing.manage
POST billing/reviews billing.manage
`,
  'write:changelog': `
POST assets/changelog-image changelog.manage
GET changelog/$entryId/audience changelog.manage
POST changelog/$entryId/translations/$locale/status changelog.manage
PATCH changelog/labels/$releaseLabelId changelog.manage
PUT changelog/labels/order changelog.manage
POST changelog/releases changelog.manage
GET changelog/shipped changelog.manage
POST changelog/subscribers/import changelog.manage
`,
  'write:chat': `
POST conversation-attributes/$supportAttributeId/archive conversation.manage
POST conversation-attributes/$supportAttributeId/restore conversation.manage
PATCH conversation-attributes/$supportAttributeId conversation.manage
POST conversation-attributes/draft conversation.manage
POST conversation-attributes/preview conversation.manage
DELETE conversation-tags/$labelId/purge conversation.manage_tags
POST conversation-tags/$labelId/restore conversation.manage_tags
PATCH conversation-tags/$labelId conversation.manage_tags
POST conversations/$conversationId/end conversation.set_status
POST conversations/$conversationId/participants/remove conversation.reply
POST conversations/$conversationId/restore conversation.set_status
POST conversations/$conversationId/share-post conversation.reply
DELETE conversations/$conversationId/sla conversation.set_status
POST conversations/$conversationId/snooze conversation.set_status
POST conversations/$conversationId/suggest-post conversation.note
POST conversations/$conversationId/unread conversation.set_status
POST conversations/bulk
PATCH inbox-views/$inboxViewId conversation.manage_views
POST macros/$macroId/apply conversation.reply
POST messages/$messageId/reaction/remove conversation.note
POST messages/$messageId/reaction conversation.note
PUT messages/$messageId/saved conversation.note
PUT settings/email/forwarding channel_account.manage
PUT settings/email/support-sender channel_account.manage
PUT settings/email/trust channel_account.manage
PATCH ticket-statuses/$ticketStatusId ticket.manage_types
PUT ticket-statuses/order ticket.manage_types
POST ticket-types/$ticketTypeId/restore ticket.manage_types
POST tickets/$ticketId/conversation ticket.create
POST tickets/$ticketId/issue-operations ticket.assign
DELETE tickets/$ticketId/issues/$issueLinkId ticket.assign
POST tickets/$ticketId/read ticket.set_status
POST tickets/$ticketId/unread ticket.set_status
POST tickets/$ticketId/watchers/remove ticket.assign
POST tickets/bulk
PUT workspace/limits/domains channel_account.manage
`,
  'write:feedback': `
PATCH ai/guidance/$guidanceId
PUT ai/guidance/order
PUT ai/pages/$webPageId/availability
PUT ai/pages/$webPageId/enabled
DELETE ai/pages/$webPageId
PUT ai/websites/$websiteId/availability
POST ai/websites/$websiteId/sync
DELETE ai/websites/$websiteId
POST ai/websites/notices/dismiss
POST assets/agent-avatar ai.customer.manage
POST assets/post-image post.create
POST boards/$boardId/tag-backfill tag.manage
POST comments/$commentId/pin comment.pin
POST comments/$commentId/reactions
POST comments/$commentId/restore comment.moderate
PATCH company-attributes/$companyAttributeId company.manage
POST conversations/$conversationId/track post.vote_on_behalf
POST integration-sync/$operationId/recover integration.manage
POST integration-sync/$operationId/verify integration.manage
PUT integrations/$integrationId/channel integration.manage
PUT integrations/$integrationId/destination integration.manage
POST integrations/$integrationId/status-sync/disable integration.manage
POST integrations/$integrationId/status-sync/enable integration.manage
POST integrations/authorize integration.manage
POST integrations/connect integration.manage
DELETE post-views/$postViewId post.edit
PUT posts/$postId/board post.set_board
PUT posts/$postId/comments-lock post.edit
PUT posts/$postId/eta post.set_eta
POST posts/$postId/restore post.delete
POST posts/$postId/unmerge post.merge
POST posts/$postId/unpin comment.pin
PUT posts/$postId/voter-subscription post.vote_on_behalf
PUT roadmaps/order roadmap.manage
POST segments/$slug/evaluate segment.manage
POST segments/actions/evaluate-all segment.manage
PATCH status/downtimes/$downtimeId/draft status_page.publish
PUT status/downtimes/$downtimeId/reply status_page.publish
POST status/downtimes/$downtimeId/retry-replies status_page.publish
PATCH status/groups/$monitorGroupId status_page.manage
PUT status/groups/order status_page.manage
POST status/history/clear status_page.manage
PUT status/incidents/$incidentId/reply status_page.publish
POST status/incidents/$incidentId/retry-replies status_page.publish
POST status/incidents/$incidentId/start status_page.publish
DELETE status/links/$incidentLinkId status_page.publish
PUT status/monitors/order status_page.manage
DELETE status/subscribers/$principalId status_page.manage
POST status/subscribers/import status_page.manage
DELETE status/subscribers/pending/$subscriptionRequestId status_page.manage
PATCH status/templates/$incidentTemplateId status_page.manage
PATCH user-attributes/$userAttributeId user_attribute.manage
POST users/$principalId/company/qualify company.manage
POST users/$principalId/merge people.manage
DELETE users/$principalId/tags/$userTagId people.manage
PUT workspace/limits/components status_page.manage
`,
  'write:settings': `
POST ai/connectors/$connectorId/authorize
POST ai/connectors/$connectorId/refresh
PUT ai/connectors/$connectorId/token
POST assets/favicon settings.manage
POST assets/font settings.branding
POST assets/header-logo settings.branding
POST assets/icon settings.manage
POST domains/sections/verify settings.custom_domain
POST domains/verify settings.manage
GET imports/plans/$planId/diff settings.manage
GET imports/plans/$planId settings.manage
POST imports/plans settings.manage
GET imports/runs/$runId/report settings.manage
GET imports/runs/$runId settings.manage
POST imports/websites settings.manage
POST portal/invitations/$invitationId/resend settings.manage
DELETE portal/invitations/$invitationId settings.manage
POST settings/email/addresses/$addressId/send-test settings.manage
PATCH settings/email/addresses/$addressId settings.manage
POST settings/email/addresses settings.manage
DELETE settings/email/sending-domains/$sendingDomainId settings.manage
POST settings/email/sending-domains/$sendingDomainId/verify settings.manage
POST widget/hero settings.manage
POST widget/instructions settings.manage
POST widget/pair settings.manage
POST widget/secret/rotate settings.manage
POST widget/secret settings.manage
PUT workspace/limits/board settings.manage
`,
}

for (const [scope, table] of Object.entries(routes)) {
  test(
    `API-R-229 routes requiring ${scope} refuse a key without it`,
    { tag: '@core' },
    async ({ playwright, baseURL, newTeammate }) => {
      test.setTimeout(60_000)
      const owner = await newTeammate({ roleKey: 'owner', principalRole: 'admin' })
      const key = await keyApi(playwright, baseURL, {
        creatorEmail: owner.email,
        kind: 'personal',
        scopes: [scope === 'read:article' ? 'read:chat' : 'read:article'],
      })
      const api = client(key)
      try {
        for (const line of table.trim().split('\n')) {
          const [method, path, permission] = line.split(' ')
          await test.step(line, async () => {
            await api.refused(
              method as Method,
              path.replace(/\$\w+/g, 'missing'),
              undefined,
              scope,
              permission
            )
          })
        }
      } finally {
        await api.remove('me/key')
        await key.api.dispose()
      }
    }
  )
}

// Frozen at v0.18.0. CI and the built-copy runner need no git history.
const existing = `
admin/usage ai/documents/$documentId/file ai/documents/$documentId ai/documents
ai/snippets/$snippetId ai/snippets apps/boards apps/link apps/linked apps/posts apps/search
apps/suggest apps/unlink boards/$boardId boards changelog/$entryId/translations/$locale/ai-draft
changelog/$entryId/translations/$locale/mark-current changelog/$entryId/translations/$locale
changelog/$entryId/translations changelog/$entryId changelog comments/$commentId
companies/$companyId companies conversations/$conversationId/assign
conversations/$conversationId/messages conversations/$conversationId/note
conversations/$conversationId/priority conversations/$conversationId/read
conversations/$conversationId/reply conversations/$conversationId/status
conversations/$conversationId/tags conversations/$conversationId conversations docs files
help-center/articles/$articleId/feedback
help-center/articles/$articleId/translations/$locale/ai-draft
help-center/articles/$articleId/translations/$locale/discard-update
help-center/articles/$articleId/translations/$locale/mark-current
help-center/articles/$articleId/translations/$locale/publish-update
help-center/articles/$articleId/translations/$locale help-center/articles/$articleId
help-center/articles help-center/categories/$categoryId/translations/$locale
help-center/categories/$categoryId help-center/categories members/$principalId members
mentions/suggest moderation/comments/$commentId/approve moderation/comments/$commentId/reject
moderation/pending moderation/posts/$postId/approve moderation/posts/$postId/reject openapi/json
posts/$postId/activity posts/$postId/comments posts/$postId/merge posts/$postId
posts/$postId/vote/proxy posts/$postId/vote posts/$postId/voters posts/bulk-status posts
principals/$principalId principals roadmaps/$roadmapId/columns/$columnId
roadmaps/$roadmapId/columns roadmaps/$roadmapId/posts roadmaps/$roadmapId roadmaps
segments/$slug/members settings/$area settings/email/footer settings/email/switches/$purposeId
settings/email/switches settings settings/receipts/$receiptId/undo setup status/badge.svg
status/components/$componentId status/components status/downtimes/$downtimeId/dismiss
status/downtimes/$downtimeId/past-incident status/downtimes/$downtimeId/post
status/downtimes/$downtimeId/snooze status/heartbeat/$token status/inbound/$token
status/incidents/$incidentId status/incidents/$incidentId/updates status/incidents
status/maintenance-windows/$windowId status/maintenance-windows status/monitor-ips
status/monitors/$monitorId/downtimes status/monitors/$monitorId/ping-url
status/monitors/$monitorId status/monitors/$monitorId/webhook-url status/monitors/import
status/monitors status/services/$serviceId status/services status/summary status/summary.json
statuses/$statusId statuses suggestions/$suggestionId/accept suggestions/$suggestionId/dismiss
suggestions/$suggestionId/restore tags/$tagId tags ticket-statuses tickets/$ticketId/assign
tickets/$ticketId/messages tickets/$ticketId/note tickets/$ticketId/priority
tickets/$ticketId/reply tickets/$ticketId/status tickets/$ticketId tickets users/$principalId/card
users/$principalId users/identify users webhooks/$webhookId/rotate webhooks/$webhookId webhooks
`

// The automation suite owns workflow and SLA coverage.
const automation = `
sla-policies/$policyId/restore sla-policies/$policyId sla-policies sla-policies/office-hours
sla-policies/options workflows/$workflowId/preview/$conversationId workflows/$workflowId/run
workflows/$workflowId/status workflows/$workflowId
workflows/$workflowId/versions/$versionId/restore workflows/$workflowId/versions workflows
workflows/order workflows/runnable workflows/webhook-secret
`

test('API-R-230 every new v1 route has a journey or an explicit owner', { tag: '@core' }, () => {
  const root = fileURLToPath(new URL('../../../src/routes/api/v1/', import.meta.url))
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !/(^|\/)(-|__)|\.test\./.test(file))
    .map((file) =>
      file
        .replace(/(\/index)?\.ts$/, '')
        .replaceAll('[.]', '@')
        .replaceAll('.', '/')
        .replaceAll('@', '.')
    )
  const tested = Object.values(routes).flatMap((table) =>
    table
      .trim()
      .split('\n')
      .map((line) => line.split(' ')[1])
  )
  // All three identity endpoints work without a resource-specific scope.
  const identity = ['me', 'me/permissions', 'me/key']
  expect(
    [
      ...existing.trim().split(/\s+/),
      ...automation.trim().split(/\s+/),
      ...identity,
      ...tested,
    ].sort()
  ).toEqual(files.sort())
})
