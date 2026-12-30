/**
 * One request per new scoped method. The scoped refusal must precede parsing
 * an ID or body, looking up a record, or contacting a provider. The other
 * REST journeys exercise successful requests with real records.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Node } from '@typescript/typescript6'
import { expect, test } from '../../support/fixtures'
import { apiFor } from '../../support/api-client'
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
PATCH inbox/availability conversation.view
GET inbox/counts
GET inbox
PUT inbox-views/$inboxViewId/pin conversation.view
DELETE inbox-views/$inboxViewId/pin conversation.view
GET inbox-views conversation.view
GET macros/$macroId/preview
GET macros/$macroId
GET macros
GET messages/$messageId
GET messages/saved conversation.view
GET posts/$postId/conversations conversation.view
GET settings/email/log
GET settings/email/spam-filter
GET sla-policies
GET sla-policies/$policyId
GET sla-policies/office-hours
GET sla-policies/options conversation.view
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
GET tickets/$ticketId/participants ticket.view
POST tickets/$ticketId/mute ticket.view
GET tickets/$ticketId/provenance ticket.view
GET tickets/$ticketId/transcript ticket.view
POST tickets/$ticketId/unmute ticket.view
POST tickets/$ticketId/unwatch ticket.view
GET tickets/$ticketId/watch ticket.view
POST tickets/$ticketId/watch ticket.view
GET tickets/$ticketId/watchers ticket.view
GET workflows
GET workflows/$workflowId/preview/$conversationId conversation.view
GET workflows/$workflowId/versions
GET workflows/runnable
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
GET posts/$postId/subscribers post.view_private
GET posts/$postId/subscription post.view_private
PUT posts/$postId/subscription post.view_private
GET posts/owners
GET segments/$slug segment.view
GET segments/$slug/members segment.view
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
GET workflows/$workflowId
GET workspace
`,
  'write:access': `
PATCH identity/domains/$domainId auth.manage
DELETE identity/domains/$domainId auth.manage
PATCH identity/methods auth.manage
DELETE identity/oauth auth.manage
PUT identity/oauth auth.manage
PUT identity/providers auth.manage
DELETE identity/providers/$identityProviderId auth.manage
PUT identity/providers/$identityProviderId/credentials auth.manage
POST identity/providers/$identityProviderId/domains/$domainId/verify auth.manage
POST identity/providers/$identityProviderId/domains auth.manage
PATCH identity/providers/$identityProviderId/mapping auth.manage
PUT identity/providers/$identityProviderId/redirect-style auth.manage
POST invitations member.manage
POST invitations/$invitationId/resend member.manage
DELETE invitations/$invitationId member.manage
POST keys api_key.manage
DELETE keys/$keyId api_key.manage
PATCH keys/$keyId api_key.manage
PUT keys/$keyId/role api_key.manage
POST keys/$keyId/rotate api_key.manage
PUT keys/policy api_key.manage
POST roles role.manage
DELETE roles/$roleId role.manage
PATCH roles/$roleId role.manage
POST teams team.manage
PATCH teams/$teamId team.manage
DELETE teams/$teamId team.manage
POST teams/$teamId/default team.manage
PUT teams/$teamId/members team.manage
PUT workspace/limits/seats member.manage
`,
  'write:account': `
PATCH messages/$messageId
DELETE messages/$messageId
POST notifications/$notificationId/archive
POST notifications/$notificationId/read
POST notifications/archive
PATCH notifications/preferences
POST notifications/read
PATCH profile
POST profile/avatar
DELETE profile/avatar
PATCH profile/changelog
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
POST languages/help-center help_center.manage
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
POST changelog/labels changelog.manage
PATCH changelog/labels/$releaseLabelId changelog.manage
DELETE changelog/labels/$releaseLabelId changelog.manage
PUT changelog/labels/order changelog.manage
POST changelog/releases changelog.manage
GET changelog/shipped changelog.manage
POST changelog/subscribers/import changelog.manage
`,
  'write:chat': `
POST conversation-attributes conversation.manage
POST conversation-attributes/$supportAttributeId/archive conversation.manage
POST conversation-attributes/$supportAttributeId/restore conversation.manage
PATCH conversation-attributes/$supportAttributeId conversation.manage
POST conversation-attributes/draft conversation.manage
POST conversation-attributes/preview conversation.manage
POST conversation-tags conversation.manage_tags
DELETE conversation-tags/$labelId/purge conversation.manage_tags
POST conversation-tags/$labelId/restore conversation.manage_tags
PATCH conversation-tags/$labelId conversation.manage_tags
DELETE conversation-tags/$labelId conversation.manage_tags
PATCH conversations/$conversationId/attributes conversation.set_attributes
POST conversations/$conversationId/end conversation.set_status
POST conversations/$conversationId/participants conversation.reply
POST conversations/$conversationId/participants/remove conversation.reply
POST conversations/$conversationId/restore conversation.set_status
POST conversations/$conversationId/share-post conversation.reply
DELETE conversations/$conversationId/sla conversation.set_status
POST conversations/$conversationId/snooze conversation.set_status
POST conversations/$conversationId/suggest-post conversation.note
POST conversations/$conversationId/unread conversation.set_status
POST conversations/bulk
POST inbox-views conversation.manage_views
PATCH inbox-views/$inboxViewId conversation.manage_views
DELETE inbox-views/$inboxViewId conversation.manage_views
POST macros conversation.manage
PATCH macros/$macroId conversation.manage
DELETE macros/$macroId conversation.manage
POST macros/$macroId/apply conversation.reply
POST messages/$messageId/reaction/remove conversation.note
POST messages/$messageId/reaction conversation.note
PUT messages/$messageId/saved conversation.note
DELETE messages/$messageId/saved conversation.note
PUT settings/email/forwarding channel_account.manage
DELETE settings/email/forwarding channel_account.manage
PUT settings/email/support-sender channel_account.manage
PUT settings/email/trust channel_account.manage
POST sla-policies sla.manage
PATCH sla-policies/$policyId sla.manage
DELETE sla-policies/$policyId sla.manage
POST sla-policies/$policyId/restore sla.manage
POST ticket-statuses ticket.manage_types
PATCH ticket-statuses/$ticketStatusId ticket.manage_types
DELETE ticket-statuses/$ticketStatusId ticket.manage_types
PUT ticket-statuses/order ticket.manage_types
PUT ticket-statuses/stages ticket.manage_types
POST ticket-types ticket.manage_types
DELETE ticket-types/$ticketTypeId ticket.manage_types
PATCH ticket-types/$ticketTypeId ticket.manage_types
POST ticket-types/$ticketTypeId/restore ticket.manage_types
DELETE tickets/$ticketId ticket.set_status
PATCH tickets/$ticketId/attributes ticket.set_status
POST tickets/$ticketId/conversation ticket.create
POST tickets/$ticketId/due ticket.set_status
POST tickets/$ticketId/issue-operations ticket.assign
POST tickets/$ticketId/issues ticket.assign
DELETE tickets/$ticketId/issues/$issueLinkId ticket.assign
POST tickets/$ticketId/links ticket.assign
DELETE tickets/$ticketId/links ticket.assign
POST tickets/$ticketId/participants ticket.reply
DELETE tickets/$ticketId/participants/$principalId ticket.reply
POST tickets/$ticketId/read ticket.set_status
POST tickets/$ticketId/title ticket.set_status
POST tickets/$ticketId/unread ticket.set_status
POST tickets/$ticketId/watchers ticket.assign
POST tickets/$ticketId/watchers/remove ticket.assign
POST tickets/bulk
POST workflows workflow.manage
PATCH workflows/$workflowId workflow.manage
DELETE workflows/$workflowId workflow.manage
POST workflows/$workflowId/run conversation.reply
PUT workflows/$workflowId/status workflow.manage
POST workflows/$workflowId/versions/$versionId/restore workflow.manage
PUT workflows/order workflow.manage
POST workflows/webhook-secret workflow.manage
PUT workspace/limits/domains channel_account.manage
`,
  'write:exports': `
POST exports
`,
  'write:feedback': `
PATCH ai/agent ai.customer.manage
PUT ai/agent/deployment ai.customer.manage
PATCH ai/copilot ai.teammate.manage
POST ai/guidance
PATCH ai/guidance/$guidanceId
DELETE ai/guidance/$guidanceId
PUT ai/guidance/order
PUT ai/pages/$webPageId/availability
PUT ai/pages/$webPageId/enabled
DELETE ai/pages/$webPageId
POST ai/skills
PATCH ai/skills/$skillId
DELETE ai/skills/$skillId
POST ai/websites
PUT ai/websites/$websiteId/availability
POST ai/websites/$websiteId/sync
DELETE ai/websites/$websiteId
POST ai/websites/notices/dismiss
POST assets/agent-avatar ai.customer.manage
POST assets/post-image post.create
PUT boards/$boardId/access board.manage
POST boards/$boardId/tag-backfill tag.manage
POST comments/$commentId/pin comment.pin
POST comments/$commentId/reactions
POST comments/$commentId/restore comment.moderate
POST companies company.manage
DELETE companies/$companyId company.manage
PATCH companies/$companyId company.manage
POST company-attributes company.manage
PATCH company-attributes/$companyAttributeId company.manage
DELETE company-attributes/$companyAttributeId company.manage
POST conversations/$conversationId/incident status_page.publish
POST conversations/$conversationId/posts post.create
POST conversations/$conversationId/track post.vote_on_behalf
POST integration-sync/$operationId/recover integration.manage
POST integration-sync/$operationId/verify integration.manage
DELETE integrations/$integrationId integration.manage
PATCH integrations/$integrationId integration.manage
PUT integrations/$integrationId/channel integration.manage
DELETE integrations/$integrationId/channel integration.manage
PUT integrations/$integrationId/destination integration.manage
PUT integrations/$integrationId/status-sync integration.manage
POST integrations/$integrationId/status-sync/disable integration.manage
POST integrations/$integrationId/status-sync/enable integration.manage
POST integrations/authorize integration.manage
POST integrations/connect integration.manage
PUT integrations/credentials integration.manage
DELETE integrations/credentials integration.manage
PUT moderation/default settings.moderation
POST post-views post.edit
DELETE post-views/$postViewId post.edit
PUT posts/$postId/board post.set_board
PUT posts/$postId/comments-lock post.edit
PUT posts/$postId/eta post.set_eta
POST posts/$postId/restore post.delete
POST posts/$postId/subscribers post.vote_on_behalf
DELETE posts/$postId/subscribers/$principalId post.vote_on_behalf
POST posts/$postId/unmerge post.merge
POST posts/$postId/unpin comment.pin
PUT posts/$postId/voter-subscription post.vote_on_behalf
PUT roadmaps/order roadmap.manage
POST segments segment.manage
DELETE segments/$slug segment.manage
PATCH segments/$slug segment.manage
POST segments/$slug/evaluate segment.manage
POST segments/actions/evaluate-all segment.manage
PATCH status/downtimes/$downtimeId/draft status_page.publish
PUT status/downtimes/$downtimeId/reply status_page.publish
POST status/downtimes/$downtimeId/retry-replies status_page.publish
POST status/groups status_page.manage
PATCH status/groups/$monitorGroupId status_page.manage
DELETE status/groups/$monitorGroupId status_page.manage
PUT status/groups/order status_page.manage
POST status/history/clear status_page.manage
DELETE status/incidents/$incidentId status_page.publish
PATCH status/incidents/$incidentId status_page.publish
PUT status/incidents/$incidentId/reply status_page.publish
POST status/incidents/$incidentId/retry-replies status_page.publish
POST status/incidents/$incidentId/start status_page.publish
DELETE status/links/$incidentLinkId status_page.publish
PUT status/monitors/order status_page.manage
POST status/subscribers status_page.manage
DELETE status/subscribers/$principalId status_page.manage
POST status/subscribers/import status_page.manage
DELETE status/subscribers/pending/$subscriptionRequestId status_page.manage
POST status/templates status_page.manage
PATCH status/templates/$incidentTemplateId status_page.manage
DELETE status/templates/$incidentTemplateId status_page.manage
POST user-attributes user_attribute.manage
PATCH user-attributes/$userAttributeId user_attribute.manage
DELETE user-attributes/$userAttributeId user_attribute.manage
DELETE users/$principalId/block people.manage
POST users/$principalId/block people.manage
PATCH users/$principalId/changelog people.manage
PUT users/$principalId/company company.manage
DELETE users/$principalId/company company.manage
POST users/$principalId/company/qualify company.manage
POST users/$principalId/merge people.manage
POST users/$principalId/tags people.manage
DELETE users/$principalId/tags/$userTagId people.manage
PUT workspace/limits/components status_page.manage
`,
  'write:settings': `
POST ai/connectors
DELETE ai/connectors/$connectorId
PATCH ai/connectors/$connectorId
POST ai/connectors/$connectorId/authorize
POST ai/connectors/$connectorId/refresh
PUT ai/connectors/$connectorId/token
POST assets/favicon settings.manage
POST assets/font settings.branding
POST assets/header-logo settings.branding
POST assets/icon settings.manage
PATCH developers settings.manage
DELETE domains settings.manage
POST domains settings.manage
PUT domains/sections settings.custom_domain
POST domains/sections/verify settings.custom_domain
POST domains/verify settings.manage
GET imports/plans/$planId/diff settings.manage
GET imports/plans/$planId settings.manage
POST imports/plans settings.manage
POST imports/runs settings.manage
GET imports/runs/$runId/report settings.manage
GET imports/runs/$runId settings.manage
POST imports/websites settings.manage
POST languages/messenger settings.manage
PATCH portal/access settings.manage
PATCH portal/appearance settings.branding
POST portal/invitations settings.manage
POST portal/invitations/$invitationId/resend settings.manage
DELETE portal/invitations/$invitationId settings.manage
POST settings/email/addresses/$addressId/send-test settings.manage
PATCH settings/email/addresses/$addressId settings.manage
DELETE settings/email/addresses/$addressId settings.manage
POST settings/email/addresses settings.manage
PUT settings/email/sender settings.manage
DELETE settings/email/sending-domains/$sendingDomainId settings.manage
POST settings/email/sending-domains/$sendingDomainId/verify settings.manage
PUT settings/email/spam-filter settings.manage
PATCH widget/configuration settings.manage
POST widget/hero settings.manage
DELETE widget/hero settings.manage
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
      const contexts = [key.api]
      let api = client(key)
      let sent = 0
      try {
        for (const line of table.trim().split('\n')) {
          if (sent >= 80) {
            const next = await apiFor(playwright, baseURL, key.key)
            contexts.push(next)
            api = client({ ...key, api: next })
            sent = 0
          }
          sent++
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
        for (const ctx of contexts) await ctx.dispose()
      }
    }
  )
}

// Frozen at v0.18.0. CI and the built-copy runner need no git history.
const existing = `
admin/usage GET
ai/documents GET POST
ai/documents/$documentId GET PATCH DELETE
ai/documents/$documentId/file PUT
ai/snippets GET POST
ai/snippets/$snippetId GET PATCH DELETE
apps/boards OPTIONS GET
apps/link OPTIONS POST
apps/linked OPTIONS GET
apps/posts OPTIONS POST
apps/search OPTIONS GET
apps/suggest OPTIONS GET
apps/unlink OPTIONS POST
boards GET POST
boards/$boardId GET PATCH DELETE
changelog GET POST
changelog/$entryId GET PATCH DELETE
changelog/$entryId/translations GET
changelog/$entryId/translations/$locale GET PUT DELETE
changelog/$entryId/translations/$locale/ai-draft POST
changelog/$entryId/translations/$locale/mark-current POST
comments/$commentId GET PATCH DELETE
companies GET
companies/$companyId GET
conversations GET
conversations/$conversationId GET
conversations/$conversationId/assign POST
conversations/$conversationId/messages GET
conversations/$conversationId/note POST
conversations/$conversationId/priority POST
conversations/$conversationId/read POST
conversations/$conversationId/reply POST
conversations/$conversationId/status POST
conversations/$conversationId/tags POST DELETE
docs GET
files POST
help-center/articles GET POST
help-center/articles/$articleId GET PATCH DELETE
help-center/articles/$articleId/feedback POST
help-center/articles/$articleId/translations/$locale PUT DELETE
help-center/articles/$articleId/translations/$locale/ai-draft POST
help-center/articles/$articleId/translations/$locale/discard-update POST
help-center/articles/$articleId/translations/$locale/mark-current POST
help-center/articles/$articleId/translations/$locale/publish-update POST
help-center/categories GET POST
help-center/categories/$categoryId GET PATCH DELETE
help-center/categories/$categoryId/translations/$locale PUT DELETE
members GET
members/$principalId GET PATCH DELETE
mentions/suggest GET
moderation/comments/$commentId/approve POST
moderation/comments/$commentId/reject POST
moderation/pending GET
moderation/posts/$postId/approve POST
moderation/posts/$postId/reject POST
openapi/json GET
posts GET POST
posts/$postId GET PATCH DELETE
posts/$postId/activity GET
posts/$postId/comments GET POST
posts/$postId/merge POST
posts/$postId/vote POST
posts/$postId/vote/proxy POST DELETE
posts/$postId/voters GET
posts/bulk-status POST
principals GET
principals/$principalId GET PATCH DELETE
roadmaps GET POST
roadmaps/$roadmapId GET PATCH DELETE
roadmaps/$roadmapId/columns GET POST
roadmaps/$roadmapId/columns/$columnId PATCH DELETE
roadmaps/$roadmapId/posts GET
segments/$slug/members POST DELETE
settings GET
settings/$area GET PATCH
settings/email/footer GET PATCH
settings/email/switches GET
settings/email/switches/$purposeId PATCH
settings/receipts/$receiptId/undo POST
setup POST
status/badge.svg GET
status/components GET POST
status/components/$componentId GET PATCH
status/downtimes/$downtimeId/dismiss POST DELETE
status/downtimes/$downtimeId/past-incident POST
status/downtimes/$downtimeId/post POST
status/downtimes/$downtimeId/snooze POST
status/heartbeat/$token GET POST HEAD
status/inbound/$token POST
status/incidents GET POST
status/incidents/$incidentId GET
status/incidents/$incidentId/updates POST
status/maintenance-windows GET POST
status/maintenance-windows/$windowId GET PATCH DELETE
status/monitor-ips GET
status/monitors GET POST
status/monitors/$monitorId GET PATCH DELETE
status/monitors/$monitorId/downtimes GET
status/monitors/$monitorId/ping-url POST
status/monitors/$monitorId/webhook-url POST
status/monitors/import POST
status/services GET POST
status/services/$serviceId GET PATCH
status/summary GET
status/summary.json GET
statuses GET POST
statuses/$statusId GET PATCH DELETE
suggestions/$suggestionId/accept POST
suggestions/$suggestionId/dismiss POST
suggestions/$suggestionId/restore POST
tags GET POST
tags/$tagId GET PATCH DELETE
ticket-statuses GET
tickets GET POST
tickets/$ticketId GET
tickets/$ticketId/assign POST
tickets/$ticketId/messages GET
tickets/$ticketId/note POST
tickets/$ticketId/priority POST
tickets/$ticketId/reply POST
tickets/$ticketId/status POST
users GET
users/$principalId GET PATCH DELETE
users/$principalId/card GET
users/identify POST
webhooks GET POST
webhooks/$webhookId GET PATCH DELETE
webhooks/$webhookId/rotate POST
`

// A valid key can inspect its own identity and permissions or revoke itself.
const unscoped = ['GET me', 'GET me/permissions', 'DELETE me/key']

test(
  'API-R-230 every new v1 method has a scope check or an explicit exemption',
  { tag: '@core' },
  async () => {
    const ts = await import('@typescript/typescript6')
    const root = fileURLToPath(new URL('../../../src/routes/api/v1/', import.meta.url))
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
      (file) => file.endsWith('.ts') && !/(^|\/)(-|__)|\.test\./.test(file)
    )
    const handlers = files.flatMap((file) => {
      const path = file
        .replace(/(\/index)?\.ts$/, '')
        .replaceAll('[.]', '@')
        .replaceAll('.', '/')
        .replaceAll('@', '.')
      // The deprecated members aliases import their handlers from principals.
      const source = readFileSync(root + file, 'utf8')
      const shared = source.match(/handlers:\s*(\w+Handlers)\b/)?.[1]
      const code = shared
        ? readFileSync(root + file.replace(/^members\//, 'principals/'), 'utf8')
        : source
      const methods: string[] = []
      function visit(node: Node) {
        if (
          (shared && ts.isVariableDeclaration(node) && node.name.getText() === shared) ||
          (!shared && ts.isPropertyAssignment(node) && node.name.getText() === 'handlers')
        ) {
          const value = node.initializer
          if (!value || !ts.isObjectLiteralExpression(value))
            throw new Error(`Check handlers in ${file}`)
          for (const property of value.properties) {
            const name = property.name
            if (!name || !(ts.isIdentifier(name) || ts.isStringLiteral(name)))
              throw new Error(`Check method in ${file}`)
            methods.push(`${name.text} ${path}`)
          }
          return
        }
        ts.forEachChild(node, visit)
      }
      visit(ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true))
      expect(methods, file).not.toHaveLength(0)
      return methods
    })
    const baseline = existing
      .trim()
      .split('\n')
      .flatMap((line) => {
        const [path, ...methods] = line.split(' ')
        return methods.map((method) => `${method} ${path}`)
      })
    const tested = Object.values(routes).flatMap((table) =>
      table
        .trim()
        .split('\n')
        .map((line) => line.split(' ', 2).join(' '))
    )
    expect([...baseline, ...unscoped, ...tested].sort()).toEqual(handlers.sort())
  }
)
