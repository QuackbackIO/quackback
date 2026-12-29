# Authorization matrix (generated — do not edit by hand)

Regenerate with `bunx vitest run apps/web/src/lib/server/policy/authz-matrix -u`.
A diff here means a gate, a role preset, or the set of surfaces changed — review it as an access-control change.

## 1. Permission reach by role profile

Profiles: **Owner** = admin class + an admin-owned full API key (scoped keys hold the subset their scopes map to); **Manager** = member class + member OAuth grant; **None** = portal user + every widget class (holds no teammate permission).

| Permission | Category | Owner | Manager |
| --- | --- | :---: | :---: |
| settings.manage | workspace | ✓ | · |
| settings.branding | workspace | ✓ | · |
| settings.moderation | workspace | ✓ | · |
| settings.notifications | workspace | ✓ | · |
| settings.custom_domain | workspace | ✓ | · |
| billing.manage | workspace | ✓ | · |
| role.manage | workspace | ✓ | · |
| api_key.manage | workspace | ✓ | · |
| webhook.view | workspace | ✓ | · |
| webhook.manage | workspace | ✓ | · |
| auth.manage | workspace | ✓ | · |
| audit.view | workspace | ✓ | · |
| custom_field.manage | workspace | ✓ | · |
| member.view | members | ✓ | ✓ |
| member.manage | members | ✓ | · |
| people.view | people | ✓ | ✓ |
| people.manage | people | ✓ | ✓ |
| company.view | company | ✓ | ✓ |
| company.manage | company | ✓ | ✓ |
| segment.view | audience | ✓ | ✓ |
| segment.manage | audience | ✓ | ✓ |
| user_attribute.view | audience | ✓ | ✓ |
| user_attribute.manage | audience | ✓ | ✓ |
| post.view_private | feedback | ✓ | ✓ |
| post.create | feedback | ✓ | ✓ |
| post.edit | feedback | ✓ | ✓ |
| post.delete | feedback | ✓ | ✓ |
| post.set_status | feedback | ✓ | ✓ |
| post.set_board | feedback | ✓ | ✓ |
| post.set_tags | feedback | ✓ | ✓ |
| post.set_owner | feedback | ✓ | ✓ |
| post.set_author | feedback | ✓ | ✓ |
| post.merge | feedback | ✓ | ✓ |
| post.export | feedback | ✓ | ✓ |
| post.set_pinned | feedback | ✓ | ✓ |
| post.set_eta | feedback | ✓ | ✓ |
| post.approve | feedback | ✓ | ✓ |
| post.vote_on_behalf | feedback | ✓ | ✓ |
| comment.moderate | feedback | ✓ | ✓ |
| comment.edit | feedback | ✓ | ✓ |
| comment.pin | feedback | ✓ | ✓ |
| comment.view_private | feedback | ✓ | ✓ |
| board.manage | feedback | ✓ | ✓ |
| roadmap.manage | feedback | ✓ | ✓ |
| status.view | feedback | ✓ | ✓ |
| status.manage | feedback | ✓ | ✓ |
| tag.view | feedback | ✓ | ✓ |
| tag.manage | feedback | ✓ | ✓ |
| suggestion.view | feedback | ✓ | ✓ |
| suggestion.manage | feedback | ✓ | ✓ |
| prioritization.manage | feedback | ✓ | ✓ |
| changelog.view_draft | changelog | ✓ | ✓ |
| changelog.manage | changelog | ✓ | ✓ |
| help_center.manage | help_center | ✓ | ✓ |
| survey.view | survey | ✓ | ✓ |
| survey.manage | survey | ✓ | ✓ |
| conversation.view | conversation | ✓ | ✓ |
| conversation.view_all | conversation | ✓ | ✓ |
| conversation.reply | conversation | ✓ | ✓ |
| conversation.note | conversation | ✓ | ✓ |
| conversation.assign | conversation | ✓ | ✓ |
| conversation.manage | conversation | ✓ | ✓ |
| conversation.set_status | conversation | ✓ | ✓ |
| conversation.set_tags | conversation | ✓ | ✓ |
| conversation.manage_tags | conversation | ✓ | ✓ |
| conversation.manage_views | conversation | ✓ | ✓ |
| conversation.set_attributes | conversation | ✓ | ✓ |
| analytics.view | analytics | ✓ | ✓ |
| integration.view | integration | ✓ | ✓ |
| integration.manage | integration | ✓ | · |
| ticket.view | support | ✓ | ✓ |
| ticket.view_all | support | ✓ | ✓ |
| ticket.reply | support | ✓ | ✓ |
| ticket.note | support | ✓ | ✓ |
| ticket.assign | support | ✓ | ✓ |
| ticket.set_status | support | ✓ | ✓ |
| ticket.create | support | ✓ | ✓ |
| ticket.manage_types | support | ✓ | ✓ |
| sla.manage | support | ✓ | · |
| office_hours.manage | support | ✓ | · |
| routing.manage | support | ✓ | · |
| team.manage | support | ✓ | · |
| workflow.manage | support | ✓ | · |
| channel_account.manage | support | ✓ | · |
| ai.customer.manage | ai | ✓ | · |
| ai.teammate.manage | ai | ✓ | · |
| copilot.use | ai | ✓ | ✓ |
| status_page.manage | status_page | ✓ | · |
| status_page.publish | status_page | ✓ | ✓ |

### Session reach beyond the gated surfaces

- **settings.custom_domain**: Maps section hostnames. Each verified section host (on Cloud a ready custom domain; self-hosted, one whose lookups still answer) becomes a trusted sign-in origin and a host a signed-in session can be carried to through the section handoff. A carried session is a new portal-scope session for the same person: it never holds team permissions, so it cannot open /admin or pass a permission gate.

## 2. Surfaces and their enforced authorization

### Server functions (`requireAuth`) — 906 surfaces

| Surface | Enforces |
| --- | --- |
| `integrations/asana/server/functions.ts`::getAsanaConnectUrl | integration.manage |
| `integrations/asana/server/functions.ts`::fetchAsanaProjectsFn | integration.manage |
| `integrations/azure-devops/server/functions.ts`::connectAzureDevOpsFn | integration.manage |
| `integrations/azure-devops/server/functions.ts`::fetchAzureDevOpsProjectsFn | integration.manage |
| `integrations/azure-devops/server/functions.ts`::fetchAzureDevOpsWorkItemTypesFn | integration.manage |
| `integrations/clickup/server/functions.ts`::getClickUpConnectUrl | integration.manage |
| `integrations/clickup/server/functions.ts`::fetchClickUpSpacesFn | integration.manage |
| `integrations/clickup/server/functions.ts`::fetchClickUpListsFn | integration.manage |
| `integrations/discord/server/functions.ts`::getDiscordConnectUrl | integration.manage |
| `integrations/discord/server/functions.ts`::fetchDiscordChannelsFn | integration.manage |
| `integrations/freshdesk/server/functions.ts`::saveFreshdeskKeyFn | integration.manage |
| `integrations/github/server/functions.ts`::getGitHubConnectUrl | integration.manage |
| `integrations/github/server/functions.ts`::getGitHubChannelStatusFn | DYNAMIC (settings.manage | channel_account.manage) |
| `integrations/github/server/functions.ts`::setGitHubInboxEnabledFn | channel_account.manage |
| `integrations/github/server/functions.ts`::setGitHubRepositoryInboxFn | channel_account.manage |
| `integrations/github/server/functions.ts`::fetchGitHubReposFn | integration.manage |
| `integrations/github/server/functions.ts`::retryGitHubAgentMessageFn | conversation.reply |
| `integrations/github/server/functions.ts`::suggestGitHubPeopleFn | integration.manage |
| `integrations/github/server/functions.ts`::findGitHubUserFn | integration.manage |
| `integrations/gitlab/server/functions.ts`::getGitLabConnectUrl | integration.manage |
| `integrations/gitlab/server/functions.ts`::fetchGitLabProjectsFn | integration.manage |
| `integrations/hubspot/server/functions.ts`::getHubSpotConnectUrl | integration.manage |
| `integrations/hubspot/server/functions.ts`::searchHubSpotContactFn | integration.view |
| `integrations/intercom/server/functions.ts`::getIntercomConnectUrl | integration.manage |
| `integrations/intercom/server/functions.ts`::searchIntercomContactFn | integration.view |
| `integrations/jira/server/functions.ts`::getJiraConnectUrl | integration.manage |
| `integrations/jira/server/functions.ts`::fetchJiraProjectsFn | integration.manage |
| `integrations/jira/server/functions.ts`::fetchJiraIssueTypesFn | integration.manage |
| `integrations/linear/server/functions.ts`::getLinearConnectUrl | integration.manage |
| `integrations/linear/server/functions.ts`::fetchLinearTeamsFn | integration.manage |
| `integrations/make/server/functions.ts`::saveMakeWebhookFn | integration.manage |
| `integrations/monday/server/functions.ts`::getMondayConnectUrl | integration.manage |
| `integrations/monday/server/functions.ts`::fetchMondayBoardsFn | integration.manage |
| `integrations/n8n/server/functions.ts`::saveN8nWebhookFn | integration.manage |
| `integrations/notion/server/functions.ts`::getNotionConnectUrl | integration.manage |
| `integrations/notion/server/functions.ts`::fetchNotionDatabasesFn | integration.manage |
| `integrations/ntfy/server/functions.ts`::saveNtfyFn | integration.manage |
| `integrations/salesforce/server/functions.ts`::getSalesforceConnectUrl | integration.manage |
| `integrations/shortcut/server/functions.ts`::saveShortcutTokenFn | integration.manage |
| `integrations/shortcut/server/functions.ts`::fetchShortcutProjectsFn | integration.manage |
| `integrations/slack/server/agent/settings.ts`::getSlackAgentSettingsFn | ai.teammate.manage |
| `integrations/slack/server/agent/settings.ts`::setSlackAssistantEnabledFn | ai.teammate.manage |
| `integrations/slack/server/functions.ts`::getSlackConnectUrl | integration.manage |
| `integrations/slack/server/functions.ts`::fetchSlackChannelsFn | integration.manage |
| `integrations/stripe/server/functions.ts`::saveStripeKeyFn | integration.manage |
| `integrations/teams/server/functions.ts`::getTeamsConnectUrl | integration.manage |
| `integrations/teams/server/functions.ts`::fetchTeamsTeamsFn | integration.manage |
| `integrations/teams/server/functions.ts`::fetchTeamsChannelsFn | integration.manage |
| `integrations/trello/server/functions.ts`::getTrelloConnectUrl | integration.manage |
| `integrations/trello/server/functions.ts`::fetchTrelloBoardsFn | integration.manage |
| `integrations/trello/server/functions.ts`::fetchTrelloListsFn | integration.manage |
| `integrations/zapier/server/functions.ts`::saveZapierWebhookFn | integration.manage |
| `integrations/zendesk/server/functions.ts`::getZendeskConnectUrl | integration.manage |
| `integrations/zendesk/server/functions.ts`::searchZendeskUserFn | integration.view |
| `lib/server/domains/assistant/copilot-gate.ts`::gateCopilotFn | copilot.use |
| `lib/server/domains/assistant/copilot-gate.ts`::gateCopilotAguiRequest | copilot.use |
| `lib/server/domains/files/files.owner-route.ts`::resolveFileReader | PUBLIC (any valid key) |
| `lib/server/functions/activation.ts`::getStartingPointContextFn | settings.manage |
| `lib/server/functions/activation.ts`::getActivationBridgeContextFn | settings.manage |
| `lib/server/functions/activation.ts`::markPublicBoardLinkCopiedFn | board.manage |
| `lib/server/functions/activation.ts`::markStatusLinkCopiedFn | settings.manage |
| `lib/server/functions/activation.ts`::markHelpCenterLinkCopiedFn | help_center.manage |
| `lib/server/functions/activation.ts`::acknowledgeActivationHandoffFn | settings.manage |
| `lib/server/functions/activity.ts`::fetchActivityForPost | post.view_private |
| `lib/server/functions/admin-overview.ts`::fetchAdminOverviewFn | END_USER (any authenticated) |
| `lib/server/functions/admin-reset-two-factor.ts`::adminResetTwoFactorFn | auth.manage |
| `lib/server/functions/admin.ts`::fetchInboxPosts | post.view_private |
| `lib/server/functions/admin.ts`::fetchTagsList | tag.view |
| `lib/server/functions/admin.ts`::fetchStatusesList | status.view |
| `lib/server/functions/admin.ts`::fetchTeamMembers | member.view |
| `lib/server/functions/admin.ts`::searchPeopleFn | people.view |
| `lib/server/functions/admin.ts`::updateMemberRoleFn | member.manage |
| `lib/server/functions/admin.ts`::forceSignOutUserFn | auth.manage |
| `lib/server/functions/admin.ts`::fetchOpenWorkOwnedByFn | member.manage |
| `lib/server/functions/admin.ts`::removeTeamMemberFn | member.manage |
| `lib/server/functions/admin.ts`::fetchOnboardingStatus | member.view |
| `lib/server/functions/admin.ts`::setLaunchTaskResolutionFn | settings.manage |
| `lib/server/functions/admin.ts`::fetchIntegrationsList | integration.view |
| `lib/server/functions/admin.ts`::fetchIntegrationByType | integration.manage |
| `lib/server/functions/admin.ts`::listPortalUsersFn | people.view |
| `lib/server/functions/admin.ts`::getPortalUserFn | people.view |
| `lib/server/functions/admin.ts`::updatePortalUserFn | people.manage |
| `lib/server/functions/admin.ts`::createPortalUserFn | people.manage |
| `lib/server/functions/admin.ts`::findPortalUsersByEmailFn | people.manage |
| `lib/server/functions/admin.ts`::listDuplicateUsersFn | people.view |
| `lib/server/functions/admin.ts`::listUserTagsFn | people.view |
| `lib/server/functions/admin.ts`::listUserTagsForPrincipalFn | people.view |
| `lib/server/functions/admin.ts`::assignUserTagFn | people.manage |
| `lib/server/functions/admin.ts`::removeUserTagFn | people.manage |
| `lib/server/functions/admin.ts`::deletePortalUserFn | people.manage |
| `lib/server/functions/admin.ts`::mergeLeadIntoUserFn | people.manage |
| `lib/server/functions/admin.ts`::cancelInvitationFn | member.manage |
| `lib/server/functions/admin.ts`::resendInvitationFn | member.manage |
| `lib/server/functions/admin.ts`::fetchSegmentAttributeValuesFn | segment.view |
| `lib/server/functions/admin.ts`::listSegmentsFn | segment.view |
| `lib/server/functions/admin.ts`::createSegmentFn | segment.manage |
| `lib/server/functions/admin.ts`::updateSegmentFn | segment.manage |
| `lib/server/functions/admin.ts`::deleteSegmentFn | segment.manage |
| `lib/server/functions/admin.ts`::assignUsersToSegmentFn | segment.manage |
| `lib/server/functions/admin.ts`::removeUsersFromSegmentFn | segment.manage |
| `lib/server/functions/admin.ts`::evaluateSegmentFn | segment.manage |
| `lib/server/functions/admin.ts`::evaluateAllSegmentsFn | segment.manage |
| `lib/server/functions/analytics.ts`::getAnalyticsData | analytics.view |
| `lib/server/functions/api-keys.ts`::fetchApiKeys | api_key.manage |
| `lib/server/functions/api-keys.ts`::fetchApiKey | api_key.manage |
| `lib/server/functions/api-keys.ts`::createApiKeyFn | api_key.manage |
| `lib/server/functions/api-keys.ts`::updateApiKeyFn | api_key.manage |
| `lib/server/functions/api-keys.ts`::rotateApiKeyFn | api_key.manage |
| `lib/server/functions/api-keys.ts`::revokeApiKeyFn | api_key.manage |
| `lib/server/functions/api-keys.ts`::setWorkspaceKeyRoleFn | api_key.manage |
| `lib/server/functions/ask-search.ts`::searchWorkspaceFn | DYNAMIC (post.view_private | help_center.manage | changelog.view_draft | changelog.manage | conversation.view | conversation.view_all | ticket.view | ticket.view_all | people.view | member.view | company.view) |
| `lib/server/functions/assistant-actions.ts`::approveAssistantActionFn | DYNAMIC (conversation.view | ticket.view | copilot.use | settings.manage | settings.branding | office_hours.manage | changelog.manage | conversation.set_attributes | conversation.set_status | ticket.create | post.create | post.vote_on_behalf) |
| `lib/server/functions/assistant-actions.ts`::rejectAssistantActionFn | DYNAMIC (conversation.view | ticket.view | copilot.use) |
| `lib/server/functions/assistant-analytics.ts`::getQuinnPerformanceFn | analytics.view |
| `lib/server/functions/assistant-connectors.ts`::listConnectorsFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-connectors.ts`::getConnectorFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-connectors.ts`::createConnectorFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-connectors.ts`::updateConnectorFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-connectors.ts`::refreshConnectorFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-connectors.ts`::startConnectorOAuthFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-connectors.ts`::deleteConnectorFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-copilot-analytics.ts`::getCopilotUsageMetricsFn | analytics.view |
| `lib/server/functions/assistant-documents.ts`::startAssistantDocumentUploadFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-documents.ts`::confirmAssistantDocumentUploadFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-documents.ts`::renameAssistantDocumentFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-documents.ts`::setAssistantDocumentAvailabilityFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-documents.ts`::listAssistantDocumentsFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-documents.ts`::deleteAssistantDocumentFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-documents.ts`::dismissAssistantDocumentReplacementFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-guidance-stats.ts`::getGuidanceRuleStatsFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-guidance.ts`::listGuidanceRulesFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-guidance.ts`::createGuidanceRuleFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-guidance.ts`::updateGuidanceRuleFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-guidance.ts`::reorderGuidanceRulesFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-guidance.ts`::deleteGuidanceRuleFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-guidance.ts`::listAssistantToolsFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-pending-actions.ts`::getAssistantPendingActionFn | DYNAMIC (conversation.view | ticket.view | copilot.use) |
| `lib/server/functions/assistant-settings.ts`::getAssistantSettingsFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-settings.ts`::updateAssistantIdentityFn | ai.customer.manage |
| `lib/server/functions/assistant-settings.ts`::updateAssistantVoiceFn | ai.customer.manage |
| `lib/server/functions/assistant-settings.ts`::updateAssistantAgentKnowledgeFn | ai.customer.manage |
| `lib/server/functions/assistant-settings.ts`::updateAssistantCopilotKnowledgeFn | ai.teammate.manage |
| `lib/server/functions/assistant-settings.ts`::updateAssistantCopilotCapabilitiesFn | ai.teammate.manage |
| `lib/server/functions/assistant-settings.ts`::updateAssistantHandoffFn | ai.customer.manage |
| `lib/server/functions/assistant-settings.ts`::updateAssistantToolRulesFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-settings.ts`::updateWidgetAssistantDeploymentFn | ai.customer.manage |
| `lib/server/functions/assistant-skills.ts`::listSkillsFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-skills.ts`::createSkillFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-skills.ts`::updateSkillFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-skills.ts`::deleteSkillFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-snippets.ts`::listSnippetsFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-snippets.ts`::createSnippetFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-snippets.ts`::updateSnippetFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-snippets.ts`::deleteSnippetFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-tools-analytics.ts`::getQuinnToolMetricsFn | analytics.view |
| `lib/server/functions/assistant-web-sources.ts`::listWebSourcesFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-web-sources.ts`::addWebSourceFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-web-sources.ts`::setWebSourceEnabledFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-web-sources.ts`::setWebSourceAvailabilityFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-web-sources.ts`::deleteWebSourceFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-web-sources.ts`::listWebsitesFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-web-sources.ts`::syncWebsiteFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-web-sources.ts`::setWebsiteAvailabilityFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-web-sources.ts`::deleteWebsiteFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/assistant-website-notices.ts`::dismissWebsiteDropNoticeFn | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `lib/server/functions/audit-log.ts`::listAuditEventsFn | audit.view |
| `lib/server/functions/auth-provider-credentials.ts`::saveAuthProviderCredentialsFn | auth.manage |
| `lib/server/functions/auth-provider-credentials.ts`::deleteAuthProviderCredentialsFn | auth.manage |
| `lib/server/functions/auth-provider-credentials.ts`::fetchAuthProviderCredentialsMaskedFn | auth.manage |
| `lib/server/functions/auth-provider-credentials.ts`::fetchAuthProviderStatusFn | auth.manage |
| `lib/server/functions/billing.ts`::fetchBillingOverviewFn | billing.manage |
| `lib/server/functions/billing.ts`::fetchBillingCatalogueFn | END_USER (any authenticated) |
| `lib/server/functions/billing.ts`::fetchUpgradeContextFn | END_USER (any authenticated) |
| `lib/server/functions/billing.ts`::fetchBillingInvoicesFn | billing.manage |
| `lib/server/functions/billing.ts`::fetchPlanUsageFn | billing.manage |
| `lib/server/functions/billing.ts`::fetchDowngradePreviewFn | billing.manage |
| `lib/server/functions/billing.ts`::fetchFreeDowngradePreviewFn | billing.manage |
| `lib/server/functions/blocking.ts`::getPersonBlockStatusFn | people.view |
| `lib/server/functions/blocking.ts`::blockPersonFn | people.manage |
| `lib/server/functions/blocking.ts`::unblockPersonFn | people.manage |
| `lib/server/functions/boards.ts`::fetchBoardsFn | board.manage |
| `lib/server/functions/boards.ts`::fetchBoardsWithCountsFn | board.manage |
| `lib/server/functions/boards.ts`::fetchBoardFn | board.manage |
| `lib/server/functions/boards.ts`::createBoardFn | board.manage |
| `lib/server/functions/boards.ts`::updateBoardFn | board.manage |
| `lib/server/functions/boards.ts`::deleteBoardFn | board.manage |
| `lib/server/functions/boards.ts`::updateBoardAccessFn | board.manage |
| `lib/server/functions/changelog-categories.ts`::createChangelogCategoryFn | changelog.manage |
| `lib/server/functions/changelog-categories.ts`::updateChangelogCategoryFn | changelog.manage |
| `lib/server/functions/changelog-categories.ts`::deleteChangelogCategoryFn | changelog.manage |
| `lib/server/functions/changelog-categories.ts`::reorderChangelogCategoriesFn | changelog.manage |
| `lib/server/functions/changelog-subscriptions.ts`::subscribeToChangelogFn | END_USER (any authenticated) |
| `lib/server/functions/changelog-subscriptions.ts`::unsubscribeFromChangelogFn | END_USER (any authenticated) |
| `lib/server/functions/changelog-subscriptions.ts`::getMyChangelogSubscriptionFn | END_USER (any authenticated) |
| `lib/server/functions/changelog-subscriptions.ts`::getChangelogSubscriptionStatusFn | people.view |
| `lib/server/functions/changelog-subscriptions.ts`::setChangelogSubscriptionFn | people.manage |
| `lib/server/functions/changelog-subscriptions.ts`::importChangelogSubscribersFn | changelog.manage |
| `lib/server/functions/changelog-translations.ts`::getChangelogLanguagesFn | changelog.view_draft |
| `lib/server/functions/changelog-translations.ts`::getChangelogTranslationFn | changelog.view_draft |
| `lib/server/functions/changelog-translations.ts`::saveChangelogTranslationFn | changelog.manage |
| `lib/server/functions/changelog-translations.ts`::setChangelogTranslationStatusFn | changelog.manage |
| `lib/server/functions/changelog-translations.ts`::deleteChangelogTranslationFn | changelog.manage |
| `lib/server/functions/changelog-translations.ts`::markChangelogTranslationCurrentFn | changelog.manage |
| `lib/server/functions/changelog-translations.ts`::translateChangelogEntryFn | changelog.manage |
| `lib/server/functions/changelog-translations.ts`::previewChangelogEmailAudienceFn | changelog.manage |
| `lib/server/functions/changelog.ts`::createChangelogFn | changelog.manage |
| `lib/server/functions/changelog.ts`::updateChangelogFn | changelog.manage |
| `lib/server/functions/changelog.ts`::deleteChangelogFn | changelog.manage |
| `lib/server/functions/changelog.ts`::getChangelogFn | changelog.view_draft |
| `lib/server/functions/changelog.ts`::listChangelogsFn | changelog.view_draft |
| `lib/server/functions/changelog.ts`::searchShippedPostsFn | changelog.manage |
| `lib/server/functions/changelog.ts`::topViewedChangelogsFn | changelog.view_draft |
| `lib/server/functions/channel-accounts.ts`::getEmailChannelConfigFn | DYNAMIC (settings.manage | channel_account.manage) |
| `lib/server/functions/channel-accounts.ts`::workflowRecipientsFn | routing.manage |
| `lib/server/functions/channel-accounts.ts`::createInboundRouteFn | channel_account.manage |
| `lib/server/functions/channel-accounts.ts`::createSendingAddressFn | settings.manage |
| `lib/server/functions/channel-accounts.ts`::updateSendingAddressNameFn | settings.manage |
| `lib/server/functions/channel-accounts.ts`::setEmailSenderFn | DYNAMIC (settings.manage | channel_account.manage) |
| `lib/server/functions/channel-accounts.ts`::setEmailSenderFn | settings.manage |
| `lib/server/functions/channel-accounts.ts`::getSurfaceSenderFn | DYNAMIC (settings.manage | board.manage | changelog.manage | status_page.manage) |
| `lib/server/functions/channel-accounts.ts`::restartSendingDomainChecksFn | settings.manage |
| `lib/server/functions/channel-accounts.ts`::deleteSendingDomainFn | settings.manage |
| `lib/server/functions/channel-accounts.ts`::updateInboundTrustFn | channel_account.manage |
| `lib/server/functions/channel-accounts.ts`::clearInboundForwardingFn | channel_account.manage |
| `lib/server/functions/channel-accounts.ts`::deleteChannelAccountFn | settings.manage |
| `lib/server/functions/channel-accounts.ts`::sendTestEmailFn | settings.manage |
| `lib/server/functions/channel-accounts.ts`::listRecentEmailLogFn | channel_account.manage |
| `lib/server/functions/cli-login.ts`::previewCliLoginFn | END_USER (any authenticated) |
| `lib/server/functions/cli-login.ts`::previewCliLoginFn | TEAM-ONLY |
| `lib/server/functions/cli-login.ts`::approveCliLoginFn | END_USER (any authenticated) |
| `lib/server/functions/cli-login.ts`::approveCliLoginFn | TEAM-ONLY |
| `lib/server/functions/cloud-identity.ts`::getCloudIdentityFn | settings.manage |
| `lib/server/functions/cloud-identity.ts`::markCloudWorkspaceDetailsSeenFn | settings.manage |
| `lib/server/functions/cloud-identity.ts`::getCloudCustomDomainsFn | settings.custom_domain |
| `lib/server/functions/cloud-identity.ts`::hasCustomDomainEntitlementFn | settings.custom_domain |
| `lib/server/functions/cloud-identity.ts`::mutateCloudCustomDomainFn | settings.custom_domain |
| `lib/server/functions/cloud-identity.ts`::updateCloudIdentityFn | settings.manage |
| `lib/server/functions/comments.ts`::createCommentFn | END_USER (any authenticated) |
| `lib/server/functions/comments.ts`::addReactionFn | END_USER (any authenticated) |
| `lib/server/functions/comments.ts`::removeReactionFn | END_USER (any authenticated) |
| `lib/server/functions/comments.ts`::userEditCommentFn | END_USER (any authenticated) |
| `lib/server/functions/comments.ts`::userDeleteCommentFn | END_USER (any authenticated) |
| `lib/server/functions/comments.ts`::restoreCommentFn | comment.moderate |
| `lib/server/functions/comments.ts`::pinCommentFn | comment.pin |
| `lib/server/functions/comments.ts`::unpinCommentFn | comment.pin |
| `lib/server/functions/companies.ts`::listCompaniesFn | company.view |
| `lib/server/functions/companies.ts`::listCompaniesPageFn | company.view |
| `lib/server/functions/companies.ts`::countCompaniesFn | company.view |
| `lib/server/functions/companies.ts`::listCompanyMembersFn | company.view |
| `lib/server/functions/companies.ts`::getCompanyActivityFn | company.view |
| `lib/server/functions/companies.ts`::getCompanyFn | company.view |
| `lib/server/functions/companies.ts`::getCompanyForPrincipalFn | company.view |
| `lib/server/functions/companies.ts`::createCompanyFn | company.manage |
| `lib/server/functions/companies.ts`::updateCompanyFn | company.manage |
| `lib/server/functions/companies.ts`::deleteCompanyFn | company.manage |
| `lib/server/functions/companies.ts`::attachPrincipalToCompanyFn | company.manage |
| `lib/server/functions/companies.ts`::detachPrincipalFromCompanyFn | company.manage |
| `lib/server/functions/companies.ts`::qualifyCompanyFn | company.manage |
| `lib/server/functions/company-attributes.ts`::listCompanyAttributesFn | company.view |
| `lib/server/functions/company-attributes.ts`::createCompanyAttributeFn | company.manage |
| `lib/server/functions/company-attributes.ts`::updateCompanyAttributeFn | company.manage |
| `lib/server/functions/company-attributes.ts`::deleteCompanyAttributeFn | company.manage |
| `lib/server/functions/contact-email.ts`::getEmailChangeStateFn | END_USER (any authenticated) |
| `lib/server/functions/contact-email.ts`::sendCurrentAddressCodeFn | END_USER (any authenticated) |
| `lib/server/functions/contact-email.ts`::requestEmailChangeFn | END_USER (any authenticated) |
| `lib/server/functions/contact-email.ts`::confirmEmailChangeFn | END_USER (any authenticated) |
| `lib/server/functions/conversation-attributes.ts`::listConversationAttributesFn | conversation.view |
| `lib/server/functions/conversation-attributes.ts`::createConversationAttributeFn | conversation.manage |
| `lib/server/functions/conversation-attributes.ts`::updateConversationAttributeFn | conversation.manage |
| `lib/server/functions/conversation-attributes.ts`::archiveConversationAttributeFn | conversation.manage |
| `lib/server/functions/conversation-attributes.ts`::restoreConversationAttributeFn | conversation.manage |
| `lib/server/functions/conversation-attributes.ts`::setConversationAttributeValueFn | DYNAMIC (conversation.set_attributes | ticket.set_status) |
| `lib/server/functions/conversation-attributes.ts`::previewAttributeDetectionFn | conversation.manage |
| `lib/server/functions/conversation-attributes.ts`::draftAttributeDescriptionsFn | conversation.manage |
| `lib/server/functions/conversation-attributes.ts`::attributeValueCountsFn | conversation.view |
| `lib/server/functions/conversation-files.ts`::listConversationFilesFn | conversation.view |
| `lib/server/functions/conversation-files.ts`::listConversationFilesFn | TEAM-ONLY (~conversation.view) |
| `lib/server/functions/conversation-files.ts`::listConversationFilesFn | ticket.view |
| `lib/server/functions/conversation-segments.ts`::fetchInboxSegmentsWithCountsFn | conversation.view |
| `lib/server/functions/conversation-tags.ts`::fetchConversationTagsFn | conversation.view |
| `lib/server/functions/conversation-tags.ts`::fetchConversationTagsWithCountsFn | conversation.view |
| `lib/server/functions/conversation-tags.ts`::createConversationTagFn | conversation.manage_tags |
| `lib/server/functions/conversation-tags.ts`::updateConversationTagFn | conversation.manage_tags |
| `lib/server/functions/conversation-tags.ts`::deleteConversationTagFn | conversation.manage_tags |
| `lib/server/functions/conversation-tags.ts`::listConversationTagsForSettingsFn | conversation.manage_tags |
| `lib/server/functions/conversation-tags.ts`::restoreConversationTagFn | conversation.manage_tags |
| `lib/server/functions/conversation-tags.ts`::hardDeleteConversationTagFn | conversation.manage_tags |
| `lib/server/functions/conversation-tags.ts`::addConversationTagFn | conversation.set_tags |
| `lib/server/functions/conversation-tags.ts`::removeConversationTagFn | conversation.set_tags |
| `lib/server/functions/conversation-views.ts`::listConversationViewsFn | conversation.view |
| `lib/server/functions/conversation-views.ts`::createConversationViewFn | conversation.manage_views |
| `lib/server/functions/conversation-views.ts`::updateConversationViewFn | conversation.manage_views |
| `lib/server/functions/conversation-views.ts`::deleteConversationViewFn | conversation.manage_views |
| `lib/server/functions/conversation-views.ts`::pinConversationViewFn | conversation.view |
| `lib/server/functions/conversation-views.ts`::unpinConversationViewFn | conversation.view |
| `lib/server/functions/conversation.ts`::sendConversationMessageFn | END_USER (any authenticated) |
| `lib/server/functions/conversation.ts`::listConversationMessagesFn | END_USER (any authenticated) |
| `lib/server/functions/conversation.ts`::exportConversationTranscriptFn | conversation.view |
| `lib/server/functions/conversation.ts`::exportConversationTranscriptFn | TEAM-ONLY (~conversation.view) |
| `lib/server/functions/conversation.ts`::markConversationReadFn | END_USER (any authenticated) |
| `lib/server/functions/conversation.ts`::sendConversationTypingFn | END_USER (any authenticated) |
| `lib/server/functions/conversation.ts`::submitCsatFn | END_USER (any authenticated) |
| `lib/server/functions/conversation.ts`::setAgentAvailabilityFn | conversation.view |
| `lib/server/functions/conversation.ts`::mintConversationStreamTokenFn | END_USER (any authenticated) |
| `lib/server/functions/conversation.ts`::editConversationMessageFn | DYNAMIC (conversation.reply | conversation.note | ticket.reply | ticket.note) |
| `lib/server/functions/conversation.ts`::addMessageAttachmentsFn | DYNAMIC (conversation.reply | conversation.note | ticket.reply | ticket.note) |
| `lib/server/functions/conversation.ts`::removeMessageAttachmentFn | DYNAMIC (conversation.reply | conversation.note | ticket.reply | ticket.note) |
| `lib/server/functions/conversation.ts`::deleteConversationMessageFn | END_USER (any authenticated) |
| `lib/server/functions/conversation.ts`::listConversationsFn | conversation.view |
| `lib/server/functions/conversation.ts`::fetchAssistantInboxCountsFn | conversation.view |
| `lib/server/functions/conversation.ts`::getConversationAssistantActivityFn | conversation.view |
| `lib/server/functions/conversation.ts`::listConversationsForUserFn | conversation.view |
| `lib/server/functions/conversation.ts`::getConversationFn | conversation.view |
| `lib/server/functions/conversation.ts`::sendAgentMessageFn | conversation.reply |
| `lib/server/functions/conversation.ts`::startAgentConversationFn | conversation.reply |
| `lib/server/functions/conversation.ts`::addConversationNoteFn | conversation.note |
| `lib/server/functions/conversation.ts`::listConversationFilesForPostFn | post.create |
| `lib/server/functions/conversation.ts`::createPostFromConversationFn | post.create |
| `lib/server/functions/conversation.ts`::captureVisitorContactEmailFn | conversation.manage |
| `lib/server/functions/conversation.ts`::sharePostFn | conversation.reply |
| `lib/server/functions/conversation.ts`::setConversationStatusFn | conversation.set_status |
| `lib/server/functions/conversation.ts`::snoozeConversationFn | conversation.set_status |
| `lib/server/functions/conversation.ts`::endConversationFn | conversation.set_status |
| `lib/server/functions/conversation.ts`::restoreConversationFromSpamFn | conversation.set_status |
| `lib/server/functions/conversation.ts`::assignConversationFn | conversation.assign |
| `lib/server/functions/conversation.ts`::setConversationPriorityFn | conversation.set_status |
| `lib/server/functions/conversation.ts`::addMessageReactionFn | conversation.note |
| `lib/server/functions/conversation.ts`::removeMessageReactionFn | conversation.note |
| `lib/server/functions/conversation.ts`::setMessageFlagFn | conversation.note |
| `lib/server/functions/conversation.ts`::markConversationUnreadFromMessageFn | conversation.view |
| `lib/server/functions/conversation.ts`::bulkUpdateConversationsFn | DYNAMIC (conversation.assign | conversation.set_tags | conversation.reply | conversation.set_status | conversation.manage) |
| `lib/server/functions/conversation.ts`::addConversationParticipantFn | conversation.reply |
| `lib/server/functions/conversation.ts`::removeConversationParticipantFn | conversation.reply |
| `lib/server/functions/conversation.ts`::listConversationParticipantsFn | conversation.view |
| `lib/server/functions/conversation.ts`::listFlaggedMessagesFn | conversation.view |
| `lib/server/functions/conversation.ts`::getLinkedPostsForConversationFn | conversation.view |
| `lib/server/functions/conversation.ts`::getLinkedConversationsForPostFn | conversation.view |
| `lib/server/functions/conversation.ts`::translateConversationMessagesFn | conversation.view |
| `lib/server/functions/conversation.ts`::setInboxTranslationEnabledFn | conversation.manage |
| `lib/server/functions/conversation.ts`::dismissInboxTranslationSuggestionFn | conversation.manage |
| `lib/server/functions/copilot-languages.ts`::getCopilotLanguagesFn | copilot.use |
| `lib/server/functions/customer-context.ts`::fetchCustomerContextFn | integration.view |
| `lib/server/functions/customer-fields.ts`::changeCustomerFieldsFn | integration.manage |
| `lib/server/functions/data-runs.ts`::listExportRunsFn | settings.manage |
| `lib/server/functions/data-runs.ts`::listImportRunsFn | settings.manage |
| `lib/server/functions/data-runs.ts`::listImportRunsFn | ADMIN-ONLY |
| `lib/server/functions/device-auth.ts`::lookupDeviceCodeFn | END_USER (any authenticated) |
| `lib/server/functions/device-auth.ts`::decideDeviceCodeFn | END_USER (any authenticated) |
| `lib/server/functions/domains-overview.ts`::getSendingDomainSummariesFn | settings.manage |
| `lib/server/functions/domains-overview.ts`::getSignInDomainSummariesFn | auth.manage |
| `lib/server/functions/domains.ts`::addDomainFn | settings.manage |
| `lib/server/functions/domains.ts`::checkDomainOwnershipFn | settings.manage |
| `lib/server/functions/domains.ts`::removeDomainFn | settings.manage |
| `lib/server/functions/domains.ts`::getDomainFn | DYNAMIC (settings.custom_domain | settings.manage | auth.manage) |
| `lib/server/functions/domains.ts`::listDomainsFn | DYNAMIC (settings.custom_domain | settings.manage | auth.manage) |
| `lib/server/functions/email-footer.ts`::getEmailFooterFn | settings.manage |
| `lib/server/functions/email-footer.ts`::setEmailFooterFn | settings.manage |
| `lib/server/functions/email-preview.ts`::renderEmailPreviewFn | DYNAMIC (settings.manage | board.manage | settings.moderation | channel_account.manage | changelog.manage | status_page.manage) |
| `lib/server/functions/email-preview.ts`::sendEmailTestFn | DYNAMIC (settings.manage | board.manage | settings.moderation | channel_account.manage | changelog.manage | status_page.manage) |
| `lib/server/functions/email-switches.ts`::getEmailSwitchesFn | DYNAMIC (settings.manage | board.manage | settings.moderation | channel_account.manage | changelog.manage | status_page.manage) |
| `lib/server/functions/email-switches.ts`::setEmailPurposeOnFn | DYNAMIC (settings.manage | board.manage | settings.moderation | channel_account.manage | changelog.manage | status_page.manage) |
| `lib/server/functions/external-item-search.ts`::searchExternalItemsFn | integration.manage |
| `lib/server/functions/external-statuses.ts`::fetchExternalStatusesFn | integration.manage |
| `lib/server/functions/feature-flags.ts`::updateFeatureFlagsFn | settings.manage |
| `lib/server/functions/feedback.ts`::acceptSuggestionFn | suggestion.manage |
| `lib/server/functions/feedback.ts`::dismissSuggestionFn | suggestion.manage |
| `lib/server/functions/following.ts`::getMyFollowingFn | END_USER (any authenticated) |
| `lib/server/functions/github-star-prompt.ts`::getStarPromptFn | member.view |
| `lib/server/functions/github-star-prompt.ts`::markStarPromptShownFn | member.view |
| `lib/server/functions/going-live.ts`::getMessengerInstallStatusFn | settings.manage |
| `lib/server/functions/going-live.ts`::readyMessengerInstallFn | settings.manage |
| `lib/server/functions/going-live.ts`::sendMessengerInstallInstructionsFn | settings.manage |
| `lib/server/functions/help-center-article-languages.ts`::getArticleLanguagesFn | help_center.manage |
| `lib/server/functions/help-center-article-languages.ts`::getArticleTranslationFn | help_center.manage |
| `lib/server/functions/help-center-article-languages.ts`::markArticleTranslationCurrentFn | help_center.manage |
| `lib/server/functions/help-center-article-languages.ts`::publishArticleTranslationUpdateFn | help_center.manage |
| `lib/server/functions/help-center-article-languages.ts`::discardArticleTranslationUpdateFn | help_center.manage |
| `lib/server/functions/help-center-article-languages.ts`::getArticleTranslationChangesFn | help_center.manage |
| `lib/server/functions/help-center-article-languages.ts`::requestArticleAiTranslationFn | help_center.manage |
| `lib/server/functions/help-center-redirect-rules.ts`::listRedirectRulesFn | help_center.manage |
| `lib/server/functions/help-center-redirect-rules.ts`::createRedirectRuleFn | help_center.manage |
| `lib/server/functions/help-center-redirect-rules.ts`::deleteRedirectRuleFn | help_center.manage |
| `lib/server/functions/help-center-settings-changes.ts`::updateHelpCenterConfigFn | help_center.manage |
| `lib/server/functions/help-center-settings-changes.ts`::updateHelpCenterSeoFn | help_center.manage |
| `lib/server/functions/help-center-settings-changes.ts`::updateHelpCenterLocaleChromeFn | help_center.manage |
| `lib/server/functions/help-center-settings.ts`::getHelpCenterConfigFn | help_center.manage |
| `lib/server/functions/help-center-translations.ts`::listArticleTranslationsFn | help_center.manage |
| `lib/server/functions/help-center-translations.ts`::getArticleTranslationStatusesFn | help_center.manage |
| `lib/server/functions/help-center-translations.ts`::upsertArticleTranslationFn | help_center.manage |
| `lib/server/functions/help-center-translations.ts`::setArticleTranslationStatusFn | help_center.manage |
| `lib/server/functions/help-center-translations.ts`::deleteArticleTranslationFn | help_center.manage |
| `lib/server/functions/help-center-translations.ts`::listCategoryTranslationsFn | help_center.manage |
| `lib/server/functions/help-center-translations.ts`::getCategoryTranslationStatusesFn | help_center.manage |
| `lib/server/functions/help-center-translations.ts`::upsertCategoryTranslationFn | help_center.manage |
| `lib/server/functions/help-center-translations.ts`::deleteCategoryTranslationFn | help_center.manage |
| `lib/server/functions/help-center.ts`::listCategoriesFn | help_center.manage |
| `lib/server/functions/help-center.ts`::getCategoryFn | help_center.manage |
| `lib/server/functions/help-center.ts`::createCategoryFn | help_center.manage |
| `lib/server/functions/help-center.ts`::updateCategoryFn | help_center.manage |
| `lib/server/functions/help-center.ts`::deleteCategoryFn | help_center.manage |
| `lib/server/functions/help-center.ts`::listArticlesFn | help_center.manage |
| `lib/server/functions/help-center.ts`::listArticlePerformanceFn | help_center.manage |
| `lib/server/functions/help-center.ts`::listSearchTermsFn | help_center.manage |
| `lib/server/functions/help-center.ts`::restoreCategoryFn | help_center.manage |
| `lib/server/functions/help-center.ts`::restoreArticleFn | help_center.manage |
| `lib/server/functions/help-center.ts`::getArticleFn | help_center.manage |
| `lib/server/functions/help-center.ts`::createArticleFn | help_center.manage |
| `lib/server/functions/help-center.ts`::updateArticleFn | help_center.manage |
| `lib/server/functions/help-center.ts`::publishArticleFn | help_center.manage |
| `lib/server/functions/help-center.ts`::unpublishArticleFn | help_center.manage |
| `lib/server/functions/help-center.ts`::deleteArticleFn | help_center.manage |
| `lib/server/functions/help-center.ts`::listArticleFeedbackReasonsFn | help_center.manage |
| `lib/server/functions/inbox.ts`::listInboxItemsFn | DYNAMIC (conversation.view | conversation.view_all | ticket.view | ticket.view_all) |
| `lib/server/functions/inbox.ts`::fetchInboxCountsFn | DYNAMIC (conversation.view | conversation.view_all | ticket.view | ticket.view_all) |
| `lib/server/functions/inbox.ts`::getConversationTicketLinkFn | conversation.view |
| `lib/server/functions/integration-destinations.ts`::fetchIntegrationDestinationsFn | integration.manage |
| `lib/server/functions/integration-destinations.ts`::listIntegrationDestinationsFn | integration.view |
| `lib/server/functions/integration-destinations.ts`::reconnectIntegrationDestinationFn | integration.manage |
| `lib/server/functions/integration-destinations.ts`::addIntegrationDestinationFn | integration.manage |
| `lib/server/functions/integration-destinations.ts`::removeIntegrationDestinationFn | integration.manage |
| `lib/server/functions/integration-destinations.ts`::setIntegrationDestinationEnabledFn | integration.manage |
| `lib/server/functions/integration-destinations.ts`::setIntegrationDestinationConfigFn | integration.manage |
| `lib/server/functions/integration-destinations.ts`::setIntegrationDestinationTicketIssuesFn | integration.manage |
| `lib/server/functions/integration-sync.ts`::listIntegrationSyncHistoryFn | integration.view |
| `lib/server/functions/integration-sync.ts`::inspectIntegrationSyncFn | integration.view |
| `lib/server/functions/integration-sync.ts`::recoverIntegrationSyncFn | integration.manage |
| `lib/server/functions/integration-sync.ts`::verifyIntegrationSyncReferenceFn | integration.manage |
| `lib/server/functions/integration-user-mappings.ts`::listIntegrationUserMappingsFn | integration.view |
| `lib/server/functions/integration-user-mappings.ts`::upsertIntegrationUserMappingFn | integration.manage |
| `lib/server/functions/integration-user-mappings.ts`::deleteIntegrationUserMappingFn | integration.manage |
| `lib/server/functions/integrations.ts`::updateIntegrationFn | integration.manage |
| `lib/server/functions/integrations.ts`::deleteIntegrationFn | integration.manage |
| `lib/server/functions/integrations.ts`::addNotificationChannelFn | integration.manage |
| `lib/server/functions/integrations.ts`::updateNotificationChannelFn | integration.manage |
| `lib/server/functions/integrations.ts`::removeNotificationChannelFn | integration.manage |
| `lib/server/functions/language-settings-changes.ts`::addLanguageFn | settings.manage |
| `lib/server/functions/language-settings-changes.ts`::removeLanguageFn | settings.manage |
| `lib/server/functions/language-settings-changes.ts`::updateLanguageSettingsFn | settings.manage |
| `lib/server/functions/language-settings-changes.ts`::saveGlossaryTermFn | settings.manage |
| `lib/server/functions/language-settings-changes.ts`::removeGlossaryTermFn | settings.manage |
| `lib/server/functions/language-settings-changes.ts`::previewMainLanguageChangeFn | settings.manage |
| `lib/server/functions/language-settings.ts`::getLanguageSettingsFn | settings.manage |
| `lib/server/functions/link-preview.ts`::unfurlLinkFn | END_USER (any authenticated) |
| `lib/server/functions/macros.ts`::listMacrosFn | conversation.reply |
| `lib/server/functions/macros.ts`::createMacroFn | conversation.manage |
| `lib/server/functions/macros.ts`::updateMacroFn | conversation.manage |
| `lib/server/functions/macros.ts`::deleteMacroFn | conversation.manage |
| `lib/server/functions/macros.ts`::applyMacroFn | conversation.reply |
| `lib/server/functions/merge-suggestions.ts`::getMergeSuggestionsForPostFn | post.view_private |
| `lib/server/functions/merge-suggestions.ts`::fetchMergeSuggestionSummaryFn | post.view_private |
| `lib/server/functions/merge-suggestions.ts`::fetchMergeSuggestionCountsForPostsFn | post.view_private |
| `lib/server/functions/moderation.ts`::requireTeamAuth | post.approve |
| `lib/server/functions/moderation.ts`::listPendingPostsFn | post.approve |
| `lib/server/functions/moderation.ts`::listPendingCommentsFn | post.approve |
| `lib/server/functions/moderation.ts`::approvePostFn | post.approve |
| `lib/server/functions/moderation.ts`::approveCommentFn | post.approve |
| `lib/server/functions/moderation.ts`::rejectCommentFn | post.approve |
| `lib/server/functions/moderation.ts`::rejectPostFn | post.approve |
| `lib/server/functions/moderation.ts`::getModerationStatus | post.approve |
| `lib/server/functions/notifications.ts`::getNotificationsFn | END_USER (any authenticated) |
| `lib/server/functions/notifications.ts`::getUnreadCountFn | END_USER (any authenticated) |
| `lib/server/functions/notifications.ts`::markNotificationAsReadFn | END_USER (any authenticated) |
| `lib/server/functions/notifications.ts`::markAllNotificationsAsReadFn | END_USER (any authenticated) |
| `lib/server/functions/notifications.ts`::archiveNotificationFn | END_USER (any authenticated) |
| `lib/server/functions/notifications.ts`::archiveAllReadNotificationsFn | END_USER (any authenticated) |
| `lib/server/functions/onboarding-progress.ts`::getOnboardingProgressFn | member.view |
| `lib/server/functions/onboarding-progress.ts`::markTourSeenFn | member.view |
| `lib/server/functions/onboarding-progress.ts`::dismissTourOfferFn | member.view |
| `lib/server/functions/onboarding-progress.ts`::getWinCardFn | member.view |
| `lib/server/functions/onboarding-progress.ts`::getLaunchWindowOpenFn | member.view |
| `lib/server/functions/onboarding-progress.ts`::dismissWinCardFn | member.view |
| `lib/server/functions/onboarding-progress.ts`::getTourContextFn | member.view |
| `lib/server/functions/onboarding-progress.ts`::hasConversationsFn | conversation.view |
| `lib/server/functions/onboarding.ts`::saveWorkspaceAndGoalFn | ADMIN-ONLY |
| `lib/server/functions/onboarding.ts`::ensureOnboardingHomeReadyFn | ADMIN-ONLY |
| `lib/server/functions/onboarding.ts`::getInstallChecksFn | settings.manage |
| `lib/server/functions/owner-workspaces.ts`::listOwnerWorkspacesFn | settings.manage |
| `lib/server/functions/owner-workspaces.ts`::openOwnerWorkspaceFn | settings.manage |
| `lib/server/functions/ownership.ts`::getCloudOwnerEmailFn | END_USER (any authenticated) |
| `lib/server/functions/ownership.ts`::transferWorkspaceOwnershipFn | END_USER (any authenticated) |
| `lib/server/functions/ownership.ts`::leaveCloudWorkspaceFn | END_USER (any authenticated) |
| `lib/server/functions/person-language.ts`::getMyLanguageFn | END_USER (any authenticated) |
| `lib/server/functions/person-language.ts`::setMyLanguageFn | END_USER (any authenticated) |
| `lib/server/functions/personal-api-keys.ts`::fetchMyApiKeysFn | END_USER (any authenticated) |
| `lib/server/functions/personal-api-keys.ts`::fetchMyApiKeysFn | TEAM-ONLY |
| `lib/server/functions/personal-api-keys.ts`::createMyApiKeyFn | END_USER (any authenticated) |
| `lib/server/functions/personal-api-keys.ts`::createMyApiKeyFn | TEAM-ONLY |
| `lib/server/functions/personal-api-keys.ts`::renameMyApiKeyFn | END_USER (any authenticated) |
| `lib/server/functions/personal-api-keys.ts`::renameMyApiKeyFn | TEAM-ONLY |
| `lib/server/functions/personal-api-keys.ts`::rotateMyApiKeyFn | END_USER (any authenticated) |
| `lib/server/functions/personal-api-keys.ts`::rotateMyApiKeyFn | TEAM-ONLY |
| `lib/server/functions/personal-api-keys.ts`::revokeMyApiKeyFn | END_USER (any authenticated) |
| `lib/server/functions/personal-api-keys.ts`::revokeMyApiKeyFn | TEAM-ONLY |
| `lib/server/functions/personal-key-policy.ts`::setPersonalKeyPolicyFn | api_key.manage |
| `lib/server/functions/plan-limits.ts`::getPlanLimitsFn | member.view |
| `lib/server/functions/plan-limits.ts`::setKeptBoardFn | DYNAMIC (billing.manage | settings.manage) |
| `lib/server/functions/plan-limits.ts`::setSeatHoldersFn | DYNAMIC (billing.manage | member.manage) |
| `lib/server/functions/plan-limits.ts`::setVisibleStatusComponentsFn | DYNAMIC (billing.manage | status_page.manage) |
| `lib/server/functions/plan-limits.ts`::setKeptSendingDomainsFn | DYNAMIC (billing.manage | channel_account.manage) |
| `lib/server/functions/plan-limits.ts`::getPlanLimitsSummaryFn | member.view |
| `lib/server/functions/plan-limits.ts`::getPlanLimitsNoticeFn | END_USER (any authenticated) |
| `lib/server/functions/plan-limits.ts`::getPlanLimitsNoticeFn | TEAM-ONLY |
| `lib/server/functions/plan-notice.ts`::getPlanNotice | END_USER (any authenticated) |
| `lib/server/functions/plan-notice.ts`::getPlanNotice | TEAM-ONLY |
| `lib/server/functions/platform-credentials.ts`::savePlatformCredentialsFn | integration.manage |
| `lib/server/functions/platform-credentials.ts`::deletePlatformCredentialsFn | integration.manage |
| `lib/server/functions/platform-credentials.ts`::fetchPlatformCredentialsMaskedFn | integration.manage |
| `lib/server/functions/portal-access.ts`::updatePortalAccessFn | settings.manage |
| `lib/server/functions/portal-customise.ts`::publishPortalCustomisationFn | settings.branding |
| `lib/server/functions/portal-customise.ts`::importBrandFn | settings.branding |
| `lib/server/functions/portal-customise.ts`::askPortalCustomiseFn | settings.branding |
| `lib/server/functions/portal-invites.ts`::sendPortalInviteFn | settings.manage |
| `lib/server/functions/portal-invites.ts`::cancelPortalInviteFn | settings.manage |
| `lib/server/functions/portal-invites.ts`::resendPortalInviteFn | settings.manage |
| `lib/server/functions/portal-invites.ts`::fetchPortalInvitesFn | settings.manage |
| `lib/server/functions/portal-invites.ts`::getPortalInviteLinkFn | settings.manage |
| `lib/server/functions/portal-permissions.ts`::getMyPortalPermissionsFn | TEAM-ONLY |
| `lib/server/functions/portal-summary.ts`::fetchPortalSummaryFn | DYNAMIC (settings.manage | settings.branding) |
| `lib/server/functions/portal.ts`::fetchSubscriptionStatus | END_USER (any authenticated) |
| `lib/server/functions/post-merge.ts`::mergePostFn | post.merge |
| `lib/server/functions/post-merge.ts`::unmergePostFn | post.merge |
| `lib/server/functions/post-merge.ts`::getMergedPostsFn | post.view_private |
| `lib/server/functions/post-merge.ts`::fetchMergePreviewFn | post.view_private |
| `lib/server/functions/post-owner-context.ts`::listOwnerCandidatesFn | post.set_owner |
| `lib/server/functions/post-owner-context.ts`::getPostOwnerFn | post.set_owner |
| `lib/server/functions/post-status-hold.ts`::cancelHeldStatusNoticeFn | post.set_status |
| `lib/server/functions/post-status-hold.ts`::pauseHeldStatusNoticeFn | post.set_status |
| `lib/server/functions/post-subscribers.ts`::listPostSubscribersFn | post.view_private |
| `lib/server/functions/post-subscribers.ts`::addPostSubscriberFn | post.vote_on_behalf |
| `lib/server/functions/post-subscribers.ts`::removePostSubscriberFn | post.vote_on_behalf |
| `lib/server/functions/post-tags.ts`::fetchTags | tag.view |
| `lib/server/functions/post-tags.ts`::fetchTag | tag.view |
| `lib/server/functions/post-tags.ts`::createPostTagFn | tag.manage |
| `lib/server/functions/post-tags.ts`::updatePostTagFn | tag.manage |
| `lib/server/functions/post-tags.ts`::deletePostTagFn | tag.manage |
| `lib/server/functions/post-tags.ts`::backfillAiTagsFn | tag.manage |
| `lib/server/functions/post-views.ts`::listPostViewsFn | post.view_private |
| `lib/server/functions/post-views.ts`::createPostViewFn | post.edit |
| `lib/server/functions/post-views.ts`::deletePostViewFn | post.edit |
| `lib/server/functions/post-voters-context.ts`::listPostVotersForVoteManagerFn | post.vote_on_behalf |
| `lib/server/functions/posts.ts`::fetchInboxPostsForAdmin | post.view_private |
| `lib/server/functions/posts.ts`::fetchInboxFilterCounts | post.view_private |
| `lib/server/functions/posts.ts`::fetchPostWithDetails | post.view_private |
| `lib/server/functions/posts.ts`::fetchPostVotersFn | post.view_private |
| `lib/server/functions/posts.ts`::createPostFn | post.create |
| `lib/server/functions/posts.ts`::updatePostFn | post.edit |
| `lib/server/functions/posts.ts`::setPostOwnerFn | post.set_owner |
| `lib/server/functions/posts.ts`::setPostEtaFn | post.set_eta |
| `lib/server/functions/posts.ts`::deletePostFn | post.delete |
| `lib/server/functions/posts.ts`::fetchPostExternalLinksFn | post.view_private |
| `lib/server/functions/posts.ts`::retryPostIntegrationSyncFn | integration.manage |
| `lib/server/functions/posts.ts`::statusEmailFollowerSummaryFn | post.set_status |
| `lib/server/functions/posts.ts`::changePostStatusFn | post.set_status |
| `lib/server/functions/posts.ts`::changePostBoardFn | post.set_board |
| `lib/server/functions/posts.ts`::restorePostFn | post.delete |
| `lib/server/functions/posts.ts`::updatePostTagsFn | post.set_tags |
| `lib/server/functions/posts.ts`::proxyVoteFn | post.vote_on_behalf |
| `lib/server/functions/posts.ts`::removeVoteFn | post.vote_on_behalf |
| `lib/server/functions/posts.ts`::toggleCommentsLockFn | post.edit |
| `lib/server/functions/posts.ts`::searchPostIssuesFn | post.set_status |
| `lib/server/functions/posts.ts`::linkPostIssueFn | post.set_status |
| `lib/server/functions/posts.ts`::createPostIssueFn | post.set_status |
| `lib/server/functions/posts.ts`::unlinkPostIssueFn | post.set_status |
| `lib/server/functions/public-posts.ts`::userEditPostFn | END_USER (any authenticated) |
| `lib/server/functions/public-posts.ts`::userDeletePostFn | END_USER (any authenticated) |
| `lib/server/functions/public-posts.ts`::toggleVoteFn | END_USER (any authenticated) |
| `lib/server/functions/public-posts.ts`::createPublicPostFn | END_USER (any authenticated) |
| `lib/server/functions/public-profile.ts`::getProfileTeamContextFn | people.view |
| `lib/server/functions/recovery-codes.ts`::generateRecoveryCodesFn | auth.manage |
| `lib/server/functions/recovery-codes.ts`::listRecoveryCodesFn | auth.manage |
| `lib/server/functions/roadmaps.ts`::fetchRoadmaps | roadmap.manage |
| `lib/server/functions/roadmaps.ts`::fetchRoadmap | roadmap.manage |
| `lib/server/functions/roadmaps.ts`::createRoadmapFn | roadmap.manage |
| `lib/server/functions/roadmaps.ts`::updateRoadmapFn | roadmap.manage |
| `lib/server/functions/roadmaps.ts`::deleteRoadmapFn | roadmap.manage |
| `lib/server/functions/roadmaps.ts`::createRoadmapColumnFn | roadmap.manage |
| `lib/server/functions/roadmaps.ts`::updateRoadmapColumnFn | roadmap.manage |
| `lib/server/functions/roadmaps.ts`::deleteRoadmapColumnFn | roadmap.manage |
| `lib/server/functions/roadmaps.ts`::reorderRoadmapsFn | roadmap.manage |
| `lib/server/functions/roadmaps.ts`::getRoadmapPostsFn | roadmap.manage |
| `lib/server/functions/roadmaps.ts`::getRoadmapColumnsFn | roadmap.manage |
| `lib/server/functions/roadmaps.ts`::getRoadmapDateBucketsFn | roadmap.manage |
| `lib/server/functions/roles.ts`::listRolesFn | member.view |
| `lib/server/functions/roles.ts`::createRoleFn | role.manage |
| `lib/server/functions/roles.ts`::updateRoleFn | role.manage |
| `lib/server/functions/roles.ts`::deleteRoleFn | role.manage |
| `lib/server/functions/section-domains.ts`::getSectionDomainsFn | settings.custom_domain |
| `lib/server/functions/section-domains.ts`::setSectionDomainFn | settings.custom_domain |
| `lib/server/functions/section-domains.ts`::verifySectionDomainFn | settings.custom_domain |
| `lib/server/functions/segment-integration.ts`::saveSegmentConnectionFn | integration.manage |
| `lib/server/functions/settings-texts-drafts.ts`::draftHelpCenterTextsFn | help_center.manage |
| `lib/server/functions/settings-texts-drafts.ts`::draftMessengerTextsFn | settings.manage |
| `lib/server/functions/settings-texts.ts`::getHelpCenterTextLanguagesFn | help_center.manage |
| `lib/server/functions/settings-texts.ts`::getMessengerTextLanguagesFn | settings.manage |
| `lib/server/functions/settings.ts`::fetchPortalConfig | settings.manage |
| `lib/server/functions/settings.ts`::fetchPortalPageConfigFn | DYNAMIC (settings.manage | settings.moderation | settings.branding) |
| `lib/server/functions/settings.ts`::fetchAuthConfigFn | auth.manage |
| `lib/server/functions/settings.ts`::fetchDeveloperConfig | settings.manage |
| `lib/server/functions/settings.ts`::fetchTeamMembersAndInvitations | member.view |
| `lib/server/functions/settings.ts`::updatePortalConfigFn | settings.manage |
| `lib/server/functions/settings.ts`::updateAuthConfigFn | auth.manage |
| `lib/server/functions/settings.ts`::saveLogoKeyFn | settings.manage |
| `lib/server/functions/settings.ts`::deleteLogoFn | settings.manage |
| `lib/server/functions/settings.ts`::saveFaviconKeyFn | settings.manage |
| `lib/server/functions/settings.ts`::deleteFaviconFn | settings.manage |
| `lib/server/functions/settings.ts`::updateWorkspaceNameFn | settings.branding |
| `lib/server/functions/settings.ts`::updateDeveloperConfigFn | settings.manage |
| `lib/server/functions/settings.ts`::fetchWidgetConfig | settings.manage |
| `lib/server/functions/settings.ts`::fetchWidgetSecret | settings.manage |
| `lib/server/functions/settings.ts`::updateWidgetConfigFn | settings.manage |
| `lib/server/functions/settings.ts`::saveWidgetHeroImageKeyFn | settings.manage |
| `lib/server/functions/settings.ts`::deleteWidgetHeroImageFn | settings.manage |
| `lib/server/functions/settings.ts`::regenerateWidgetSecretFn | settings.manage |
| `lib/server/functions/settings.ts`::mintWidgetInstallCodeFn | settings.manage |
| `lib/server/functions/settings.ts`::fetchOfficeHoursFn | office_hours.manage |
| `lib/server/functions/settings.ts`::fetchConversationRoutingFn | routing.manage |
| `lib/server/functions/settings.ts`::updateConversationRoutingFn | routing.manage |
| `lib/server/functions/settings.ts`::fetchEmailAutoAckFn | channel_account.manage |
| `lib/server/functions/settings.ts`::updateEmailAutoAckFn | channel_account.manage |
| `lib/server/functions/settings.ts`::updateOfficeHoursFn | office_hours.manage |
| `lib/server/functions/settings.ts`::fetchChangelogSettingsFn | changelog.manage |
| `lib/server/functions/settings.ts`::updateChangelogSettingsFn | changelog.manage |
| `lib/server/functions/settings.ts`::fetchWorkflowAbandonedAutoCloseFn | routing.manage |
| `lib/server/functions/settings.ts`::updateWorkflowAbandonedAutoCloseFn | workflow.manage |
| `lib/server/functions/settings.ts`::fetchWorkflowCloseSpamFn | routing.manage |
| `lib/server/functions/settings.ts`::updateWorkflowCloseSpamFn | workflow.manage |
| `lib/server/functions/settings.ts`::fetchDefaultSlaPolicyFn | sla.manage |
| `lib/server/functions/settings.ts`::updateDefaultSlaPolicyFn | sla.manage |
| `lib/server/functions/settings.ts`::getSpamFilterConfigFn | settings.manage |
| `lib/server/functions/settings.ts`::updateSpamFilterConfigFn | settings.manage |
| `lib/server/functions/settings.ts`::getEmailChannelStatusFn | settings.manage |
| `lib/server/functions/settings.ts`::updateModerationDefaultFn | settings.moderation |
| `lib/server/functions/sign-in-again.ts`::getSignInAgainOptionsFn | END_USER (any authenticated) |
| `lib/server/functions/sla.ts`::listSlaPoliciesFn | sla.manage |
| `lib/server/functions/sla.ts`::listSlaPolicyOptionsFn | conversation.view |
| `lib/server/functions/sla.ts`::getSlaOfficeHoursFn | sla.manage |
| `lib/server/functions/sla.ts`::createSlaPolicyFn | sla.manage |
| `lib/server/functions/sla.ts`::updateSlaPolicyFn | sla.manage |
| `lib/server/functions/sla.ts`::archiveSlaPolicyFn | sla.manage |
| `lib/server/functions/sla.ts`::restoreSlaPolicyFn | sla.manage |
| `lib/server/functions/sla.ts`::removeConversationSlaFn | conversation.set_status |
| `lib/server/functions/sso-test.ts`::startSsoTestFn | auth.manage |
| `lib/server/functions/sso-test.ts`::getSsoTestResultFn | auth.manage |
| `lib/server/functions/sso.ts`::clearSsoClientSecretFn | auth.manage |
| `lib/server/functions/sso.ts`::removeVerifiedDomainFn | auth.manage |
| `lib/server/functions/sso.ts`::getVerifiedDomainsFn | auth.manage |
| `lib/server/functions/sso.ts`::listIdentityProvidersFn | auth.manage |
| `lib/server/functions/sso.ts`::upsertIdentityProviderFn | auth.manage |
| `lib/server/functions/sso.ts`::saveIdentityProviderClaimMappingFn | auth.manage |
| `lib/server/functions/sso.ts`::deleteIdentityProviderFn | auth.manage |
| `lib/server/functions/sso.ts`::setIdentityProviderRedirectStyleFn | auth.manage |
| `lib/server/functions/sso.ts`::saveIdentityProviderLogoFn | auth.manage |
| `lib/server/functions/sso.ts`::deleteIdentityProviderLogoFn | auth.manage |
| `lib/server/functions/sso.ts`::setProviderCredentialsFn | auth.manage |
| `lib/server/functions/sso.ts`::addProviderDomainFn | auth.manage |
| `lib/server/functions/sso.ts`::verifyProviderDomainFn | auth.manage |
| `lib/server/functions/sso.ts`::getSsoDomainProofsFn | auth.manage |
| `lib/server/functions/sso.ts`::setDomainEnforcedFn | auth.manage |
| `lib/server/functions/sso.ts`::fetchDiscoveryScopesFn | auth.manage |
| `lib/server/functions/sso.ts`::getSsoLiveFn | auth.manage |
| `lib/server/functions/sso.ts`::getProviderAccountCountFn | auth.manage |
| `lib/server/functions/sso.ts`::listProviderAdminsFn | auth.manage |
| `lib/server/functions/status-conversation-links.ts`::getConversationIncidentLinkFn | conversation.view |
| `lib/server/functions/status-conversation-links.ts`::searchLinkableIncidentsFn | status_page.publish |
| `lib/server/functions/status-conversation-links.ts`::linkConversationToIncidentFn | conversation.reply |
| `lib/server/functions/status-conversation-links.ts`::unlinkConversationFromIncidentFn | conversation.reply |
| `lib/server/functions/status-conversation-links.ts`::setLinkedReplyFn | status_page.publish |
| `lib/server/functions/status-conversation-links.ts`::listIncidentLinksFn | status_page.publish |
| `lib/server/functions/status-conversation-links.ts`::retryLinkedRepliesFn | status_page.publish |
| `lib/server/functions/status-incidents.ts`::listStatusNotPostedFn | status_page.publish |
| `lib/server/functions/status-incidents.ts`::countStatusIncidentsBadgeFn | status_page.publish |
| `lib/server/functions/status-incidents.ts`::listStatusIncidentHistoryFn | status_page.publish |
| `lib/server/functions/status-incidents.ts`::getStatusDowntimeIncidentFn | status_page.publish |
| `lib/server/functions/status-incidents.ts`::getStatusIncidentReportFn | status_page.publish |
| `lib/server/functions/status-maintenance-windows.ts`::listStatusMaintenanceWindowsFn | status_page.publish |
| `lib/server/functions/status-maintenance-windows.ts`::getStatusMaintenanceWindowFn | status_page.publish |
| `lib/server/functions/status-maintenance-windows.ts`::createStatusMaintenanceWindowFn | status_page.publish |
| `lib/server/functions/status-maintenance-windows.ts`::updateStatusMaintenanceWindowFn | status_page.publish |
| `lib/server/functions/status-maintenance-windows.ts`::setStatusMaintenanceWindowPausedFn | status_page.publish |
| `lib/server/functions/status-maintenance-windows.ts`::deleteStatusMaintenanceWindowFn | status_page.publish |
| `lib/server/functions/status-monitors.ts`::listStatusMonitorHealthFn | status_page.manage |
| `lib/server/functions/status-monitors.ts`::getStatusMonitorDetailFn | status_page.manage |
| `lib/server/functions/status-subscriptions.ts`::getMyStatusSubscriptionFn | END_USER (any authenticated) |
| `lib/server/functions/status-subscriptions.ts`::subscribeStatusFn | END_USER (any authenticated) |
| `lib/server/functions/status-subscriptions.ts`::unsubscribeStatusFn | END_USER (any authenticated) |
| `lib/server/functions/status-sync.ts`::enableStatusSyncFn | integration.manage |
| `lib/server/functions/status-sync.ts`::disableStatusSyncFn | integration.manage |
| `lib/server/functions/status-sync.ts`::saveLabelToPostFn | integration.manage |
| `lib/server/functions/status-sync.ts`::fetchStatusRuleBoardsFn | integration.manage |
| `lib/server/functions/status-sync.ts`::updateStatusRulesFn | integration.manage |
| `lib/server/functions/status-sync.ts`::updateTicketStatusMappingsFn | integration.manage |
| `lib/server/functions/status-sync.ts`::updatePushStatusMappingsFn | integration.manage |
| `lib/server/functions/status.ts`::listStatusComponentsAdminFn | status_page.manage |
| `lib/server/functions/status.ts`::listStatusComponentChoicesFn | status_page.publish |
| `lib/server/functions/status.ts`::createStatusComponentFn | status_page.manage |
| `lib/server/functions/status.ts`::updateStatusComponentFn | status_page.manage |
| `lib/server/functions/status.ts`::setStatusMonitorPausedFn | status_page.manage |
| `lib/server/functions/status.ts`::rotateStatusHeartbeatPingUrlFn | status_page.manage |
| `lib/server/functions/status.ts`::rotateStatusInboundWebhookUrlFn | status_page.manage |
| `lib/server/functions/status.ts`::importStatusMonitorsFn | status_page.manage |
| `lib/server/functions/status.ts`::deleteStatusComponentFn | status_page.manage |
| `lib/server/functions/status.ts`::reorderStatusComponentsFn | status_page.manage |
| `lib/server/functions/status.ts`::setStatusComponentStatusFn | status_page.manage |
| `lib/server/functions/status.ts`::createStatusGroupFn | status_page.manage |
| `lib/server/functions/status.ts`::updateStatusGroupFn | status_page.manage |
| `lib/server/functions/status.ts`::deleteStatusGroupFn | status_page.manage |
| `lib/server/functions/status.ts`::reorderStatusGroupsFn | status_page.manage |
| `lib/server/functions/status.ts`::createStatusIncidentFn | status_page.publish |
| `lib/server/functions/status.ts`::updateStatusIncidentFn | status_page.publish |
| `lib/server/functions/status.ts`::postStatusIncidentUpdateFn | status_page.publish |
| `lib/server/functions/status.ts`::deleteStatusIncidentFn | status_page.publish |
| `lib/server/functions/status.ts`::clearStatusHistoryFn | status_page.manage |
| `lib/server/functions/status.ts`::postStatusDowntimeFn | status_page.publish |
| `lib/server/functions/status.ts`::postStatusDowntimeAsPastIncidentFn | status_page.publish |
| `lib/server/functions/status.ts`::snoozeStatusDowntimeFn | status_page.publish |
| `lib/server/functions/status.ts`::dismissStatusDowntimeFn | status_page.publish |
| `lib/server/functions/status.ts`::undoDismissStatusDowntimeFn | status_page.publish |
| `lib/server/functions/status.ts`::updateStatusDowntimeDraftFn | status_page.publish |
| `lib/server/functions/status.ts`::getStatusIncidentAdminFn | status_page.publish |
| `lib/server/functions/status.ts`::listStatusIncidentsAdminFn | status_page.publish |
| `lib/server/functions/status.ts`::getStatusUptimeAdminFn | status_page.manage |
| `lib/server/functions/status.ts`::testStatusMonitorNowFn | status_page.manage |
| `lib/server/functions/status.ts`::getStatusOverviewAdminFn | status_page.publish |
| `lib/server/functions/status.ts`::startStatusMaintenanceNowFn | status_page.publish |
| `lib/server/functions/status.ts`::listStatusIncidentTemplatesFn | status_page.publish |
| `lib/server/functions/status.ts`::createStatusIncidentTemplateFn | status_page.manage |
| `lib/server/functions/status.ts`::updateStatusIncidentTemplateFn | status_page.manage |
| `lib/server/functions/status.ts`::deleteStatusIncidentTemplateFn | status_page.manage |
| `lib/server/functions/status.ts`::listStatusSubscriptionsAdminFn | status_page.manage |
| `lib/server/functions/status.ts`::getStatusSubscriptionCountsFn | status_page.manage |
| `lib/server/functions/status.ts`::addStatusSubscriberFn | status_page.manage |
| `lib/server/functions/status.ts`::importStatusSubscribersFn | status_page.manage |
| `lib/server/functions/status.ts`::removeStatusSubscriberFn | status_page.manage |
| `lib/server/functions/status.ts`::listStatusIncidentFollowsAdminFn | status_page.manage |
| `lib/server/functions/status.ts`::listStatusSubscriptionRequestsAdminFn | status_page.manage |
| `lib/server/functions/status.ts`::removeStatusSubscriptionRequestFn | status_page.manage |
| `lib/server/functions/status.ts`::exportStatusSubscribersAdminFn | status_page.manage |
| `lib/server/functions/status.ts`::getStatusSettingsFn | status_page.manage |
| `lib/server/functions/status.ts`::updateStatusSettingsFn | status_page.manage |
| `lib/server/functions/statuses.ts`::fetchStatusesFn | status.view |
| `lib/server/functions/statuses.ts`::fetchStatusFn | status.view |
| `lib/server/functions/statuses.ts`::createStatusFn | status.manage |
| `lib/server/functions/statuses.ts`::updateStatusFn | status.manage |
| `lib/server/functions/statuses.ts`::deleteStatusFn | status.manage |
| `lib/server/functions/statuses.ts`::reorderStatusesFn | status.manage |
| `lib/server/functions/subscriptions.ts`::fetchSubscriptionStatus | END_USER (any authenticated) |
| `lib/server/functions/subscriptions.ts`::subscribeToPostFn | END_USER (any authenticated) |
| `lib/server/functions/subscriptions.ts`::unsubscribeFromPostFn | END_USER (any authenticated) |
| `lib/server/functions/subscriptions.ts`::updateSubscriptionLevelFn | END_USER (any authenticated) |
| `lib/server/functions/subscriptions.ts`::adminUpdateVoterSubscriptionFn | post.vote_on_behalf |
| `lib/server/functions/support-reporting.ts`::supportReportingFn | analytics.view |
| `lib/server/functions/support-reporting.ts`::attributeBreakdownFn | analytics.view |
| `lib/server/functions/team-people.ts`::searchPeopleToAddFn | member.manage |
| `lib/server/functions/team-people.ts`::addTeamMembersFn | member.manage |
| `lib/server/functions/team-people.ts`::getTeamSeatsFn | member.view |
| `lib/server/functions/team-people.ts`::changeTeamRoleFn | member.manage |
| `lib/server/functions/teammate-preferences.ts`::getMyLanguagePreferenceFn | END_USER (any authenticated) |
| `lib/server/functions/teammate-preferences.ts`::setMyLanguagePreferenceFn | END_USER (any authenticated) |
| `lib/server/functions/teams.ts`::listTeamsFn | member.view |
| `lib/server/functions/teams.ts`::listTeamsAdminFn | team.manage |
| `lib/server/functions/teams.ts`::listTeamMembersFn | team.manage |
| `lib/server/functions/teams.ts`::listAssignableTeammatesFn | team.manage |
| `lib/server/functions/teams.ts`::createTeamFn | team.manage |
| `lib/server/functions/teams.ts`::updateTeamFn | team.manage |
| `lib/server/functions/teams.ts`::deleteTeamFn | team.manage |
| `lib/server/functions/teams.ts`::setTeamMembersFn | team.manage |
| `lib/server/functions/teams.ts`::assignConversationTeamFn | conversation.assign |
| `lib/server/functions/test-customer.ts`::deleteTestConversationsFn | conversation.manage |
| `lib/server/functions/ticket-types.ts`::listTicketTypesFn | ticket.manage_types |
| `lib/server/functions/ticket-types.ts`::listTicketTypesFn | ticket.view |
| `lib/server/functions/ticket-types.ts`::createTicketTypeFn | ticket.manage_types |
| `lib/server/functions/ticket-types.ts`::updateTicketTypeFn | ticket.manage_types |
| `lib/server/functions/ticket-types.ts`::archiveTicketTypeFn | ticket.manage_types |
| `lib/server/functions/ticket-types.ts`::restoreTicketTypeFn | ticket.manage_types |
| `lib/server/functions/tickets.ts`::listTicketsFn | ticket.view |
| `lib/server/functions/tickets.ts`::getTicketFn | ticket.view |
| `lib/server/functions/tickets.ts`::fetchTicketActivityFn | ticket.view |
| `lib/server/functions/tickets.ts`::createTicketFn | ticket.create |
| `lib/server/functions/tickets.ts`::setTicketStatusFn | ticket.set_status |
| `lib/server/functions/tickets.ts`::assignTicketFn | ticket.assign |
| `lib/server/functions/tickets.ts`::setTicketPriorityFn | ticket.set_status |
| `lib/server/functions/tickets.ts`::setTicketDueAtFn | ticket.set_status |
| `lib/server/functions/tickets.ts`::setTicketTitleFn | ticket.set_status |
| `lib/server/functions/tickets.ts`::bulkUpdateTicketsFn | DYNAMIC (ticket.assign | ticket.set_status) |
| `lib/server/functions/tickets.ts`::getTicketLinksFn | ticket.view |
| `lib/server/functions/tickets.ts`::linkTicketToTrackerFn | ticket.assign |
| `lib/server/functions/tickets.ts`::unlinkTicketFromTrackerFn | ticket.assign |
| `lib/server/functions/tickets.ts`::fetchTicketExternalLinksFn | ticket.view |
| `lib/server/functions/tickets.ts`::linkTicketIssueFn | ticket.assign |
| `lib/server/functions/tickets.ts`::createTicketIssueFn | ticket.assign |
| `lib/server/functions/tickets.ts`::syncTicketIntegrationsFn | ticket.assign |
| `lib/server/functions/tickets.ts`::unlinkTicketIssueFn | ticket.assign |
| `lib/server/functions/tickets.ts`::linkTicketToConversationFn | ticket.create |
| `lib/server/functions/tickets.ts`::suggestTicketFieldValuesFn | ticket.create |
| `lib/server/functions/tickets.ts`::listTicketStatusesFn | ticket.view |
| `lib/server/functions/tickets.ts`::createTicketStatusFn | ticket.manage_types |
| `lib/server/functions/tickets.ts`::updateTicketStatusFn | ticket.manage_types |
| `lib/server/functions/tickets.ts`::reorderTicketStatusesFn | ticket.manage_types |
| `lib/server/functions/tickets.ts`::deleteTicketStatusFn | ticket.manage_types |
| `lib/server/functions/tickets.ts`::getTicketStageLabelsFn | ticket.view |
| `lib/server/functions/tickets.ts`::setTicketStageLabelsFn | ticket.manage_types |
| `lib/server/functions/tickets.ts`::sendTicketMessageFn | ticket.reply |
| `lib/server/functions/tickets.ts`::addTicketNoteFn | ticket.note |
| `lib/server/functions/tickets.ts`::getTicketProvenanceConversationsFn | ticket.view |
| `lib/server/functions/tickets.ts`::listTicketMessagesFn | ticket.view |
| `lib/server/functions/tickets.ts`::markTicketUnreadFromMessageFn | ticket.view |
| `lib/server/functions/tickets.ts`::markTicketReadFn | ticket.view |
| `lib/server/functions/tickets.ts`::exportTicketTranscriptFn | ticket.view |
| `lib/server/functions/tickets.ts`::exportTicketTranscriptFn | TEAM-ONLY (~ticket.view) |
| `lib/server/functions/tickets.ts`::getMyTicketStageLabelsFn | END_USER (any authenticated) |
| `lib/server/functions/tickets.ts`::getMyTicketFormFn | END_USER (any authenticated) |
| `lib/server/functions/tickets.ts`::searchTicketsFn | ticket.view |
| `lib/server/functions/tickets.ts`::getTicketWatchStatusFn | ticket.view |
| `lib/server/functions/tickets.ts`::watchTicketFn | ticket.view |
| `lib/server/functions/tickets.ts`::unwatchTicketFn | ticket.view |
| `lib/server/functions/tickets.ts`::muteTicketFn | ticket.view |
| `lib/server/functions/tickets.ts`::unmuteTicketFn | ticket.view |
| `lib/server/functions/tickets.ts`::listTicketWatchersFn | ticket.view |
| `lib/server/functions/tickets.ts`::listEligibleTicketWatcherIdsFn | ticket.assign |
| `lib/server/functions/tickets.ts`::adminAddTicketWatcherFn | ticket.assign |
| `lib/server/functions/tickets.ts`::adminRemoveTicketWatcherFn | ticket.assign |
| `lib/server/functions/tickets.ts`::getMyTicketWatchStatusFn | END_USER (any authenticated) |
| `lib/server/functions/tickets.ts`::getConversationLinkedTicketFn | END_USER (any authenticated) |
| `lib/server/functions/tickets.ts`::getMyTicketsFn | END_USER (any authenticated) |
| `lib/server/functions/tickets.ts`::createMyTicketFn | END_USER (any authenticated) |
| `lib/server/functions/tickets.ts`::watchMyTicketFn | END_USER (any authenticated) |
| `lib/server/functions/tickets.ts`::unwatchMyTicketFn | END_USER (any authenticated) |
| `lib/server/functions/tickets.ts`::getMyTicketSharingFn | END_USER (any authenticated) |
| `lib/server/functions/tickets.ts`::listMyTicketColleaguesFn | END_USER (any authenticated) |
| `lib/server/functions/tickets.ts`::shareMyTicketFn | END_USER (any authenticated) |
| `lib/server/functions/tickets.ts`::removeMyTicketShareFn | END_USER (any authenticated) |
| `lib/server/functions/tickets.ts`::listTicketParticipantsFn | ticket.view |
| `lib/server/functions/tickets.ts`::addTicketParticipantFn | ticket.reply |
| `lib/server/functions/tickets.ts`::removeTicketParticipantFn | ticket.reply |
| `lib/server/functions/tickets.ts`::searchTicketIssuesFn | ticket.assign |
| `lib/server/functions/try-it.ts`::tryFeedbackFn | post.set_status |
| `lib/server/functions/try-it.ts`::tryMessengerFn | conversation.reply |
| `lib/server/functions/try-it.ts`::sendTestStatusEmailFn | settings.manage |
| `lib/server/functions/uploads.ts`::getPresignedUploadUrlFn | post.create |
| `lib/server/functions/uploads.ts`::getChangelogImageUploadUrlFn | changelog.manage |
| `lib/server/functions/uploads.ts`::getPostImageUploadUrlFn | post.create |
| `lib/server/functions/uploads.ts`::getLogoUploadUrlFn | settings.manage |
| `lib/server/functions/uploads.ts`::getIconUploadUrlsFn | settings.manage |
| `lib/server/functions/uploads.ts`::getFaviconUploadUrlFn | settings.manage |
| `lib/server/functions/uploads.ts`::getHeaderLogoUploadUrlFn | settings.branding |
| `lib/server/functions/uploads.ts`::getIdentityProviderLogoUploadUrlFn | auth.manage |
| `lib/server/functions/uploads.ts`::getWidgetHeroUploadUrlFn | settings.manage |
| `lib/server/functions/uploads.ts`::getAvatarUploadUrlFn | END_USER (any authenticated) |
| `lib/server/functions/uploads.ts`::getAssistantAvatarUploadUrlFn | ai.customer.manage |
| `lib/server/functions/uploads.ts`::getFontUploadUrlFn | settings.branding |
| `lib/server/functions/user-attributes.ts`::listUserAttributesFn | user_attribute.view |
| `lib/server/functions/user-attributes.ts`::createUserAttributeFn | user_attribute.manage |
| `lib/server/functions/user-attributes.ts`::updateUserAttributeFn | user_attribute.manage |
| `lib/server/functions/user-attributes.ts`::deleteUserAttributeFn | user_attribute.manage |
| `lib/server/functions/user.ts`::requirePrincipalId | END_USER (any authenticated) |
| `lib/server/functions/user.ts`::updateNotificationPreferencesFn | END_USER (any authenticated) |
| `lib/server/functions/visitor-analytics.ts`::getVisitorAnalyticsData | analytics.view |
| `lib/server/functions/webhooks.ts`::fetchWebhooks | webhook.view |
| `lib/server/functions/webhooks.ts`::createWebhookFn | webhook.manage |
| `lib/server/functions/webhooks.ts`::updateWebhookFn | webhook.manage |
| `lib/server/functions/webhooks.ts`::deleteWebhookFn | webhook.manage |
| `lib/server/functions/webhooks.ts`::rotateWebhookSecretFn | webhook.manage |
| `lib/server/functions/widget/comments.ts`::widgetCreateCommentFn | END_USER (any authenticated) |
| `lib/server/functions/widget/comments.ts`::widgetAddReactionFn | END_USER (any authenticated) |
| `lib/server/functions/widget/comments.ts`::widgetRemoveReactionFn | END_USER (any authenticated) |
| `lib/server/functions/widget/conversation.ts`::widgetSendConversationMessageFn | END_USER (any authenticated) |
| `lib/server/functions/widget/conversation.ts`::widgetListConversationMessagesFn | END_USER (any authenticated) |
| `lib/server/functions/widget/conversation.ts`::widgetMarkConversationReadFn | END_USER (any authenticated) |
| `lib/server/functions/widget/conversation.ts`::widgetSendConversationTypingFn | END_USER (any authenticated) |
| `lib/server/functions/widget/conversation.ts`::widgetSubmitCsatFn | END_USER (any authenticated) |
| `lib/server/functions/widget/conversation.ts`::widgetMintConversationStreamTokenFn | END_USER (any authenticated) |
| `lib/server/functions/widget/posts.ts`::widgetCreatePublicPostFn | END_USER (any authenticated) |
| `lib/server/functions/widget/posts.ts`::widgetToggleVoteFn | END_USER (any authenticated) |
| `lib/server/functions/widget/tickets.ts`::widgetGetMyTicketsFn | END_USER (any authenticated) |
| `lib/server/functions/widget/tickets.ts`::widgetGetMyTicketStageLabelsFn | END_USER (any authenticated) |
| `lib/server/functions/widget/tickets.ts`::widgetGetMyTicketFormFn | END_USER (any authenticated) |
| `lib/server/functions/widget/tickets.ts`::widgetGetMyTicketWatchStatusFn | END_USER (any authenticated) |
| `lib/server/functions/widget/tickets.ts`::widgetGetConversationLinkedTicketFn | END_USER (any authenticated) |
| `lib/server/functions/widget/tickets.ts`::widgetCreateMyTicketFn | END_USER (any authenticated) |
| `lib/server/functions/widget/tickets.ts`::widgetWatchMyTicketFn | END_USER (any authenticated) |
| `lib/server/functions/widget/tickets.ts`::widgetUnwatchMyTicketFn | END_USER (any authenticated) |
| `lib/server/functions/widget/tickets.ts`::widgetGetMyTicketSharingFn | END_USER (any authenticated) |
| `lib/server/functions/widget/tickets.ts`::widgetListMyTicketColleaguesFn | END_USER (any authenticated) |
| `lib/server/functions/widget/tickets.ts`::widgetShareMyTicketFn | END_USER (any authenticated) |
| `lib/server/functions/widget/tickets.ts`::widgetRemoveMyTicketShareFn | END_USER (any authenticated) |
| `lib/server/functions/widget/user.ts`::widgetGetUserStatsFn | END_USER (any authenticated) |
| `lib/server/functions/workflow-chat-apps.ts`::listWorkflowChatAppsFn | integration.manage |
| `lib/server/functions/workflow-reporting.ts`::workflowEffectivenessFn | routing.manage |
| `lib/server/functions/workflow-reporting.ts`::workflowRunsFn | routing.manage |
| `lib/server/functions/workflow-reporting.ts`::workflowRunTimelineFn | routing.manage |
| `lib/server/functions/workflows.ts`::listWorkflowsFn | routing.manage |
| `lib/server/functions/workflows.ts`::getWorkflowFn | routing.manage |
| `lib/server/functions/workflows.ts`::createWorkflowFn | workflow.manage |
| `lib/server/functions/workflows.ts`::updateWorkflowFn | workflow.manage |
| `lib/server/functions/workflows.ts`::setWorkflowStatusFn | workflow.manage |
| `lib/server/functions/workflows.ts`::reorderWorkflowsFn | workflow.manage |
| `lib/server/functions/workflows.ts`::deleteWorkflowFn | workflow.manage |
| `lib/server/functions/workflows.ts`::listWorkflowVersionsFn | routing.manage |
| `lib/server/functions/workflows.ts`::restoreWorkflowVersionFn | workflow.manage |
| `lib/server/functions/workflows.ts`::previewWorkflowFn | routing.manage |
| `lib/server/functions/workflows.ts`::listRunnableWorkflowsFn | conversation.reply |
| `lib/server/functions/workflows.ts`::getWorkflowWebhookSecretFn | workflow.manage |
| `lib/server/functions/workflows.ts`::runWorkflowManuallyFn | conversation.reply |
| `lib/server/functions/workspace-api-key-settings.ts`::fetchWorkspaceKeyRolesFn | api_key.manage |
| `lib/server/functions/workspace-wipe.ts`::previewWorkspaceDeletionFn | END_USER (any authenticated) |
| `lib/server/functions/workspace-wipe.ts`::wipeCloudWorkspaceFn | END_USER (any authenticated) |

### Public REST API (`withApiKeyAuth`) — 644 surfaces

| Surface | Enforces |
| --- | --- |
| `routes/api/admin/assistant/documents.upload.ts`::handleDocumentUpload | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/billing/session.ts`::POST | billing.manage |
| `routes/api/billing/trial.ts`::POST | billing.manage |
| `routes/api/export.companies.ts`::GET | company.view |
| `routes/api/export.ts`::GET | post.export |
| `routes/api/export.users.ts`::handleExportUsers | people.view |
| `routes/api/v1/ai/agent/deployment.ts`::GET | SCOPED READ (read:settings; ai.customer.manage) + read:feedback |
| `routes/api/v1/ai/agent/deployment.ts`::PUT | ai.customer.manage + write:settings |
| `routes/api/v1/ai/agent/index.ts`::GET | SCOPED READ (read:settings; ai.customer.manage) + read:feedback |
| `routes/api/v1/ai/agent/index.ts`::PATCH | ai.customer.manage + write:settings |
| `routes/api/v1/ai/connectors/$connectorId.authorize.ts`::POST | write:settings + write:access + DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/connectors/$connectorId.refresh.ts`::POST | write:settings + write:access + DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/connectors/$connectorId.token.ts`::PUT | write:settings + write:access + DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/connectors/$connectorId.ts`::GET | SCOPED READ (read:feedback; ai.customer.manage | ai.teammate.manage) + read:settings |
| `routes/api/v1/ai/connectors/$connectorId.ts`::PATCH | write:settings + write:access + DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/connectors/$connectorId.ts`::DELETE | write:settings + write:access + DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/connectors/index.ts`::GET | SCOPED READ (read:feedback; ai.customer.manage | ai.teammate.manage) + read:settings |
| `routes/api/v1/ai/connectors/index.ts`::POST | write:settings + write:access + DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/copilot/index.ts`::GET | SCOPED READ (read:settings; ai.teammate.manage) + read:feedback |
| `routes/api/v1/ai/copilot/index.ts`::PATCH | ai.teammate.manage + write:settings |
| `routes/api/v1/ai/documents/$documentId.file.ts`::PUT | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/documents/$documentId.ts`::GET | SCOPED READ (read:feedback; ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/documents/$documentId.ts`::PATCH | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/documents/$documentId.ts`::DELETE | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/documents/index.ts`::GET | SCOPED READ (read:feedback; ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/documents/index.ts`::POST | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/guidance/$guidanceId.ts`::PATCH | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/guidance/$guidanceId.ts`::DELETE | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/guidance/index.ts`::GET | SCOPED READ (read:feedback; ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/guidance/index.ts`::POST | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/guidance/order.ts`::PUT | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/guidance/stats.ts`::GET | SCOPED READ (read:feedback; ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/pages/$webPageId.availability.ts`::PUT | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/pages/$webPageId.enabled.ts`::PUT | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/pages/$webPageId.ts`::DELETE | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/pages/index.ts`::GET | SCOPED READ (read:feedback; ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/skills/$skillId.ts`::GET | SCOPED READ (read:feedback; ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/skills/$skillId.ts`::PATCH | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/skills/$skillId.ts`::DELETE | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/skills/index.ts`::GET | SCOPED READ (read:feedback; ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/skills/index.ts`::POST | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/snippets/$snippetId.ts`::GET | SCOPED READ (read:feedback; ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/snippets/$snippetId.ts`::PATCH | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/snippets/$snippetId.ts`::DELETE | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/snippets/index.ts`::GET | SCOPED READ (read:feedback; ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/snippets/index.ts`::POST | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/tools/index.ts`::GET | SCOPED READ (read:feedback; ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/websites/$websiteId.availability.ts`::PUT | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/websites/$websiteId.sync.ts`::POST | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/websites/$websiteId.ts`::DELETE | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/websites/index.ts`::GET | SCOPED READ (read:feedback; ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/websites/index.ts`::POST | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/ai/websites/notices/dismiss.ts`::POST | DYNAMIC (ai.customer.manage | ai.teammate.manage) |
| `routes/api/v1/analytics/agent.ts`::GET | analytics.view + read:chat |
| `routes/api/v1/analytics/attributes.ts`::GET | analytics.view + conversation.view + read:chat |
| `routes/api/v1/analytics/copilot.ts`::GET | analytics.view + read:chat |
| `routes/api/v1/analytics/dashboard.ts`::GET | analytics.view + read:chat |
| `routes/api/v1/analytics/feedback.ts`::GET | analytics.view |
| `routes/api/v1/analytics/support.ts`::GET | analytics.view + read:chat |
| `routes/api/v1/analytics/tools.ts`::GET | analytics.view + read:chat |
| `routes/api/v1/analytics/visitors.ts`::GET | analytics.view |
| `routes/api/v1/apps/boards.ts`::GET | post.view_private |
| `routes/api/v1/apps/link.ts`::POST | post.vote_on_behalf |
| `routes/api/v1/apps/linked.ts`::GET | integration.view |
| `routes/api/v1/apps/posts.ts`::POST | post.create |
| `routes/api/v1/apps/search.ts`::GET | post.view_private |
| `routes/api/v1/apps/suggest.ts`::GET | post.view_private |
| `routes/api/v1/apps/unlink.ts`::POST | post.vote_on_behalf |
| `routes/api/v1/assets/agent-avatar.ts`::POST | ai.customer.manage + write:settings |
| `routes/api/v1/assets/article-image.ts`::POST | help_center.manage |
| `routes/api/v1/assets/changelog-image.ts`::POST | changelog.manage |
| `routes/api/v1/assets/favicon.ts`::POST | settings.manage |
| `routes/api/v1/assets/font.ts`::POST | settings.branding |
| `routes/api/v1/assets/header-logo.ts`::POST | settings.branding |
| `routes/api/v1/assets/icon.ts`::POST | settings.manage |
| `routes/api/v1/assets/post-image.ts`::POST | post.create |
| `routes/api/v1/assets/status.ts`::GET | SCOPED READ (read:settings; settings.manage) |
| `routes/api/v1/audit.ts`::GET | audit.view |
| `routes/api/v1/billing/changes.ts`::POST | billing.manage |
| `routes/api/v1/billing/index.ts`::GET | SCOPED READ (read:billing; billing.manage) |
| `routes/api/v1/billing/invoices.ts`::GET | SCOPED READ (read:billing; billing.manage) |
| `routes/api/v1/billing/limits.board.ts`::PUT | billing.manage |
| `routes/api/v1/billing/limits.components.ts`::PUT | billing.manage |
| `routes/api/v1/billing/limits.domains.ts`::PUT | billing.manage |
| `routes/api/v1/billing/limits.seats.ts`::PUT | billing.manage |
| `routes/api/v1/billing/limits.ts`::GET | SCOPED READ (read:billing; billing.manage) |
| `routes/api/v1/billing/plans.ts`::GET | SCOPED READ (read:billing; billing.manage) |
| `routes/api/v1/billing/reviews/$reviewId.ts`::GET | billing.manage |
| `routes/api/v1/billing/reviews/index.ts`::POST | billing.manage |
| `routes/api/v1/billing/usage.ts`::GET | SCOPED READ (read:billing; billing.manage) |
| `routes/api/v1/boards/$boardId.access.ts`::GET | SCOPED READ (read:access; board.manage) |
| `routes/api/v1/boards/$boardId.access.ts`::PUT | board.manage + write:access |
| `routes/api/v1/boards/$boardId.tag-backfill.ts`::POST | tag.manage + post.view_private + post.set_tags |
| `routes/api/v1/boards/$boardId.ts`::GET | post.view_private |
| `routes/api/v1/boards/$boardId.ts`::PATCH | board.manage |
| `routes/api/v1/boards/$boardId.ts`::DELETE | board.manage |
| `routes/api/v1/boards/index.ts`::GET | post.view_private |
| `routes/api/v1/boards/index.ts`::POST | board.manage |
| `routes/api/v1/changelog/$entryId.audience.ts`::GET | changelog.manage |
| `routes/api/v1/changelog/$entryId.translations.$locale.ai-draft.ts`::POST | changelog.manage |
| `routes/api/v1/changelog/$entryId.translations.$locale.mark-current.ts`::POST | changelog.manage |
| `routes/api/v1/changelog/$entryId.translations.$locale.status.ts`::POST | changelog.manage |
| `routes/api/v1/changelog/$entryId.translations.$locale.ts`::GET | changelog.view_draft |
| `routes/api/v1/changelog/$entryId.translations.$locale.ts`::PUT | changelog.manage |
| `routes/api/v1/changelog/$entryId.translations.$locale.ts`::DELETE | changelog.manage |
| `routes/api/v1/changelog/$entryId.translations.ts`::GET | changelog.view_draft |
| `routes/api/v1/changelog/$entryId.ts`::GET | changelog.view_draft |
| `routes/api/v1/changelog/$entryId.ts`::PATCH | changelog.manage |
| `routes/api/v1/changelog/$entryId.ts`::DELETE | changelog.manage |
| `routes/api/v1/changelog/index.ts`::GET | changelog.view_draft |
| `routes/api/v1/changelog/index.ts`::POST | changelog.manage |
| `routes/api/v1/changelog/labels/$releaseLabelId.ts`::PATCH | changelog.manage |
| `routes/api/v1/changelog/labels/$releaseLabelId.ts`::DELETE | changelog.manage |
| `routes/api/v1/changelog/labels/index.ts`::GET | changelog.view_draft |
| `routes/api/v1/changelog/labels/index.ts`::POST | changelog.manage |
| `routes/api/v1/changelog/labels/order.ts`::PUT | changelog.manage |
| `routes/api/v1/changelog/releases.ts`::POST | changelog.manage |
| `routes/api/v1/changelog/shipped.ts`::GET | changelog.manage + post.view_private |
| `routes/api/v1/changelog/subscribers.import.ts`::POST | changelog.manage |
| `routes/api/v1/changelog/top.ts`::GET | changelog.view_draft |
| `routes/api/v1/comments/$commentId.pin.ts`::POST | comment.pin |
| `routes/api/v1/comments/$commentId.reactions.ts`::POST | SCOPED WRITE (write:feedback) |
| `routes/api/v1/comments/$commentId.restore.ts`::POST | comment.moderate |
| `routes/api/v1/comments/$commentId.ts`::GET | post.view_private |
| `routes/api/v1/comments/$commentId.ts`::PATCH | comment.edit |
| `routes/api/v1/comments/$commentId.ts`::DELETE | comment.edit |
| `routes/api/v1/companies/$companyId.activity.ts`::GET | company.view + conversation.view + ticket.view |
| `routes/api/v1/companies/$companyId.members.ts`::GET | company.view + people.view |
| `routes/api/v1/companies/$companyId.ts`::PATCH | company.manage |
| `routes/api/v1/companies/$companyId.ts`::DELETE | company.manage |
| `routes/api/v1/companies/$companyId.ts`::GET | company.view |
| `routes/api/v1/companies/index.ts`::POST | company.manage |
| `routes/api/v1/companies/index.ts`::GET | company.view |
| `routes/api/v1/company-attributes/$companyAttributeId.ts`::PATCH | company.manage |
| `routes/api/v1/company-attributes/$companyAttributeId.ts`::DELETE | company.manage |
| `routes/api/v1/company-attributes/index.ts`::GET | company.view |
| `routes/api/v1/company-attributes/index.ts`::POST | company.manage |
| `routes/api/v1/conversation-attributes/$supportAttributeId.archive.ts`::POST | conversation.manage |
| `routes/api/v1/conversation-attributes/$supportAttributeId.restore.ts`::POST | conversation.manage |
| `routes/api/v1/conversation-attributes/$supportAttributeId.ts`::PATCH | conversation.manage |
| `routes/api/v1/conversation-attributes/counts.ts`::GET | conversation.view |
| `routes/api/v1/conversation-attributes/draft.ts`::POST | conversation.manage |
| `routes/api/v1/conversation-attributes/index.ts`::GET | conversation.view |
| `routes/api/v1/conversation-attributes/index.ts`::POST | conversation.manage |
| `routes/api/v1/conversation-attributes/preview.ts`::POST | conversation.manage |
| `routes/api/v1/conversation-tags/$labelId.purge.ts`::DELETE | conversation.manage_tags |
| `routes/api/v1/conversation-tags/$labelId.restore.ts`::POST | conversation.manage_tags |
| `routes/api/v1/conversation-tags/$labelId.ts`::PATCH | conversation.manage_tags |
| `routes/api/v1/conversation-tags/$labelId.ts`::DELETE | conversation.manage_tags |
| `routes/api/v1/conversation-tags/index.ts`::GET | conversation.view |
| `routes/api/v1/conversation-tags/index.ts`::POST | conversation.manage_tags |
| `routes/api/v1/conversation-tags/usage.ts`::GET | SCOPED READ (read:chat; conversation.manage_tags) |
| `routes/api/v1/conversations/$conversationId.assign.ts`::POST | conversation.assign |
| `routes/api/v1/conversations/$conversationId.attributes.ts`::GET | conversation.view |
| `routes/api/v1/conversations/$conversationId.attributes.ts`::PATCH | conversation.set_attributes + conversation.view |
| `routes/api/v1/conversations/$conversationId.end.ts`::POST | conversation.set_status |
| `routes/api/v1/conversations/$conversationId.incident.ts`::GET | SCOPED READ (read:feedback; status_page.publish) + conversation.view |
| `routes/api/v1/conversations/$conversationId.incident.ts`::POST | status_page.publish + conversation.view + conversation.reply + write:account |
| `routes/api/v1/conversations/$conversationId.messages.ts`::GET | conversation.view |
| `routes/api/v1/conversations/$conversationId.note.ts`::POST | conversation.note |
| `routes/api/v1/conversations/$conversationId.participants.remove.ts`::POST | conversation.reply + conversation.view |
| `routes/api/v1/conversations/$conversationId.participants.ts`::GET | conversation.view |
| `routes/api/v1/conversations/$conversationId.participants.ts`::POST | conversation.reply + conversation.view |
| `routes/api/v1/conversations/$conversationId.post-files.ts`::GET | conversation.view + post.create |
| `routes/api/v1/conversations/$conversationId.posts.ts`::GET | conversation.view + post.view_private |
| `routes/api/v1/conversations/$conversationId.posts.ts`::POST | post.create + post.set_author + conversation.reply + conversation.view |
| `routes/api/v1/conversations/$conversationId.priority.ts`::POST | conversation.set_status |
| `routes/api/v1/conversations/$conversationId.read.ts`::POST | conversation.set_status |
| `routes/api/v1/conversations/$conversationId.reply.ts`::POST | conversation.reply |
| `routes/api/v1/conversations/$conversationId.restore.ts`::POST | conversation.set_status |
| `routes/api/v1/conversations/$conversationId.share-post.ts`::POST | conversation.reply + post.view_private |
| `routes/api/v1/conversations/$conversationId.sla.ts`::DELETE | conversation.set_status |
| `routes/api/v1/conversations/$conversationId.snooze.ts`::POST | conversation.set_status |
| `routes/api/v1/conversations/$conversationId.status.ts`::POST | conversation.set_status |
| `routes/api/v1/conversations/$conversationId.suggest-post.ts`::POST | conversation.note + post.view_private |
| `routes/api/v1/conversations/$conversationId.tags.ts`::POST | conversation.set_tags |
| `routes/api/v1/conversations/$conversationId.tags.ts`::DELETE | conversation.set_tags |
| `routes/api/v1/conversations/$conversationId.track.ts`::POST | post.vote_on_behalf + post.view_private + conversation.reply + conversation.view |
| `routes/api/v1/conversations/$conversationId.transcript.ts`::GET | conversation.view |
| `routes/api/v1/conversations/$conversationId.ts`::GET | conversation.view |
| `routes/api/v1/conversations/$conversationId.unread.ts`::POST | conversation.set_status + conversation.view + conversation.reply |
| `routes/api/v1/conversations/bulk.ts`::POST | conversation.view + DYNAMIC (conversation.assign | conversation.set_status | conversation.set_tags | conversation.manage | conversation.reply) |
| `routes/api/v1/conversations/index.ts`::GET | conversation.view |
| `routes/api/v1/developers/index.ts`::GET | SCOPED READ (read:settings; settings.manage) |
| `routes/api/v1/developers/index.ts`::PATCH | settings.manage + write:access |
| `routes/api/v1/domains/detail.ts`::GET | SCOPED READ (read:settings; settings.custom_domain | settings.manage | auth.manage) |
| `routes/api/v1/domains/index.ts`::GET | SCOPED READ (read:settings; settings.custom_domain | settings.manage | auth.manage) |
| `routes/api/v1/domains/index.ts`::POST | settings.manage |
| `routes/api/v1/domains/index.ts`::DELETE | settings.manage |
| `routes/api/v1/domains/sections.ts`::GET | SCOPED READ (read:settings; settings.custom_domain) |
| `routes/api/v1/domains/sections.ts`::PUT | settings.custom_domain + write:access |
| `routes/api/v1/domains/sections/verify.ts`::POST | settings.custom_domain + write:access |
| `routes/api/v1/domains/sending.ts`::GET | SCOPED READ (read:settings; settings.manage) |
| `routes/api/v1/domains/sign-in.ts`::GET | SCOPED READ (read:access; auth.manage) + read:settings |
| `routes/api/v1/domains/verify.ts`::POST | settings.manage |
| `routes/api/v1/exports/$exportId.download.ts`::GET | read:exports + settings.manage + post.export + post.view_private + post.approve + comment.view_private + comment.moderate + status.view + tag.view + member.view + people.view + segment.view + company.view + user_attribute.view + conversation.view + conversation.view_all + ticket.view + ticket.view_all + changelog.view_draft + help_center.manage |
| `routes/api/v1/exports/$exportId.ts`::GET | read:exports + settings.manage + post.export + post.view_private + post.approve + comment.view_private + comment.moderate + status.view + tag.view + member.view + people.view + segment.view + company.view + user_attribute.view + conversation.view + conversation.view_all + ticket.view + ticket.view_all + changelog.view_draft + help_center.manage |
| `routes/api/v1/exports/index.ts`::GET | read:exports + settings.manage + post.export + post.view_private + post.approve + comment.view_private + comment.moderate + status.view + tag.view + member.view + people.view + segment.view + company.view + user_attribute.view + conversation.view + conversation.view_all + ticket.view + ticket.view_all + changelog.view_draft + help_center.manage |
| `routes/api/v1/exports/index.ts`::POST | write:exports + settings.manage + post.export + post.view_private + post.approve + comment.view_private + comment.moderate + status.view + tag.view + member.view + people.view + segment.view + company.view + user_attribute.view + conversation.view + conversation.view_all + ticket.view + ticket.view_all + changelog.view_draft + help_center.manage |
| `routes/api/v1/files/index.ts`::POST | DYNAMIC (conversation.reply | ticket.create | post.create | post.edit | comment.moderate | comment.edit) |
| `routes/api/v1/help-center/articles/$articleId.feedback-reasons.ts`::GET | help_center.manage |
| `routes/api/v1/help-center/articles/$articleId.feedback.ts`::POST | DYNAMIC (help_center.manage) |
| `routes/api/v1/help-center/articles/$articleId.restore.ts`::POST | help_center.manage |
| `routes/api/v1/help-center/articles/$articleId.translations.$locale.ai-draft.ts`::POST | help_center.manage |
| `routes/api/v1/help-center/articles/$articleId.translations.$locale.changes.ts`::GET | help_center.manage |
| `routes/api/v1/help-center/articles/$articleId.translations.$locale.discard-update.ts`::POST | help_center.manage |
| `routes/api/v1/help-center/articles/$articleId.translations.$locale.mark-current.ts`::POST | help_center.manage |
| `routes/api/v1/help-center/articles/$articleId.translations.$locale.publish-update.ts`::POST | help_center.manage |
| `routes/api/v1/help-center/articles/$articleId.translations.$locale.status.ts`::POST | help_center.manage |
| `routes/api/v1/help-center/articles/$articleId.translations.$locale.ts`::PUT | help_center.manage |
| `routes/api/v1/help-center/articles/$articleId.translations.$locale.ts`::DELETE | help_center.manage |
| `routes/api/v1/help-center/articles/$articleId.translations.ts`::GET | help_center.manage |
| `routes/api/v1/help-center/articles/$articleId.ts`::GET | DYNAMIC (help_center.manage) |
| `routes/api/v1/help-center/articles/$articleId.ts`::PATCH | help_center.manage |
| `routes/api/v1/help-center/articles/$articleId.ts`::DELETE | help_center.manage |
| `routes/api/v1/help-center/articles/index.ts`::GET | DYNAMIC (help_center.manage) |
| `routes/api/v1/help-center/articles/index.ts`::POST | help_center.manage |
| `routes/api/v1/help-center/articles/performance.ts`::GET | help_center.manage |
| `routes/api/v1/help-center/articles/search-terms.ts`::GET | help_center.manage |
| `routes/api/v1/help-center/categories/$categoryId.restore.ts`::POST | help_center.manage |
| `routes/api/v1/help-center/categories/$categoryId.translations.$locale.ts`::PUT | help_center.manage |
| `routes/api/v1/help-center/categories/$categoryId.translations.$locale.ts`::DELETE | help_center.manage |
| `routes/api/v1/help-center/categories/$categoryId.translations.ts`::GET | help_center.manage |
| `routes/api/v1/help-center/categories/$categoryId.ts`::GET | DYNAMIC (help_center.manage) |
| `routes/api/v1/help-center/categories/$categoryId.ts`::PATCH | help_center.manage |
| `routes/api/v1/help-center/categories/$categoryId.ts`::DELETE | help_center.manage |
| `routes/api/v1/help-center/categories/index.ts`::GET | DYNAMIC (help_center.manage) |
| `routes/api/v1/help-center/categories/index.ts`::POST | help_center.manage |
| `routes/api/v1/identity/domains/$domainId.ts`::PATCH | auth.manage + write:settings |
| `routes/api/v1/identity/domains/$domainId.ts`::DELETE | auth.manage + write:settings |
| `routes/api/v1/identity/domains/index.ts`::GET | SCOPED READ (read:access; auth.manage) + read:settings |
| `routes/api/v1/identity/methods.ts`::GET | SCOPED READ (read:access; auth.manage) + read:settings |
| `routes/api/v1/identity/methods.ts`::PATCH | auth.manage + write:settings |
| `routes/api/v1/identity/oauth.ts`::GET | SCOPED READ (read:access; auth.manage) + read:settings |
| `routes/api/v1/identity/oauth.ts`::PUT | auth.manage + write:settings |
| `routes/api/v1/identity/oauth.ts`::DELETE | auth.manage + write:settings |
| `routes/api/v1/identity/providers/$identityProviderId.credentials.ts`::PUT | auth.manage + write:settings |
| `routes/api/v1/identity/providers/$identityProviderId.domains.$domainId.verify.ts`::POST | auth.manage + write:settings |
| `routes/api/v1/identity/providers/$identityProviderId.domains.ts`::POST | auth.manage + write:settings |
| `routes/api/v1/identity/providers/$identityProviderId.mapping.ts`::PATCH | auth.manage + write:settings |
| `routes/api/v1/identity/providers/$identityProviderId.redirect-style.ts`::PUT | auth.manage + write:settings |
| `routes/api/v1/identity/providers/$identityProviderId.ts`::GET | SCOPED READ (read:access; auth.manage) + read:settings |
| `routes/api/v1/identity/providers/$identityProviderId.ts`::DELETE | auth.manage + write:settings |
| `routes/api/v1/identity/providers/index.ts`::GET | SCOPED READ (read:access; auth.manage) + read:settings |
| `routes/api/v1/identity/providers/index.ts`::PUT | auth.manage + write:settings |
| `routes/api/v1/imports/plans/$planId.diff.ts`::GET | settings.manage + help_center.manage |
| `routes/api/v1/imports/plans/$planId.ts`::GET | settings.manage |
| `routes/api/v1/imports/plans/index.ts`::POST | settings.manage |
| `routes/api/v1/imports/runs/$runId.report.ts`::GET | settings.manage |
| `routes/api/v1/imports/runs/$runId.ts`::GET | settings.manage |
| `routes/api/v1/imports/runs/index.ts`::GET | SCOPED READ (read:settings; settings.manage) (view=workspace also requires admin, audit.view and read:access) |
| `routes/api/v1/imports/runs/index.ts`::POST | settings.manage |
| `routes/api/v1/imports/websites.ts`::POST | settings.manage + help_center.manage |
| `routes/api/v1/inbox-views/$inboxViewId.pin.ts`::PUT | conversation.view + write:chat |
| `routes/api/v1/inbox-views/$inboxViewId.pin.ts`::DELETE | conversation.view + write:chat |
| `routes/api/v1/inbox-views/$inboxViewId.ts`::PATCH | conversation.manage_views |
| `routes/api/v1/inbox-views/$inboxViewId.ts`::DELETE | conversation.manage_views |
| `routes/api/v1/inbox-views/index.ts`::GET | conversation.view |
| `routes/api/v1/inbox-views/index.ts`::POST | conversation.manage_views |
| `routes/api/v1/inbox/availability.ts`::GET | conversation.view + read:account |
| `routes/api/v1/inbox/availability.ts`::PATCH | conversation.view + write:account |
| `routes/api/v1/inbox/counts.ts`::GET | SCOPED READ (read:chat; conversation.view | ticket.view) |
| `routes/api/v1/inbox/index.ts`::GET | SCOPED READ (read:chat; conversation.view | ticket.view) |
| `routes/api/v1/integration-sync/$operationId.recover.ts`::POST | integration.manage + write:settings + write:access |
| `routes/api/v1/integration-sync/$operationId.ts`::GET | SCOPED READ (read:feedback; integration.manage) + read:settings + read:access |
| `routes/api/v1/integration-sync/$operationId.verify.ts`::POST | integration.manage + write:settings + write:access |
| `routes/api/v1/integration-sync/index.ts`::GET | integration.view |
| `routes/api/v1/integrations/$integrationId.channel.ts`::PUT | integration.manage + write:settings + write:access |
| `routes/api/v1/integrations/$integrationId.channel.ts`::DELETE | integration.manage + write:settings + write:access |
| `routes/api/v1/integrations/$integrationId.destination.ts`::PUT | integration.manage + write:settings + write:access |
| `routes/api/v1/integrations/$integrationId.destinations.ts`::GET | SCOPED READ (read:feedback; integration.manage) + read:settings + read:access |
| `routes/api/v1/integrations/$integrationId.status-sync.disable.ts`::POST | integration.manage + status.view + post.view_private + ticket.view + ticket.view_all + post.set_status + ticket.set_status + write:settings + write:access |
| `routes/api/v1/integrations/$integrationId.status-sync.enable.ts`::POST | integration.manage + status.view + post.view_private + ticket.view + ticket.view_all + post.set_status + ticket.set_status + write:settings + write:access |
| `routes/api/v1/integrations/$integrationId.status-sync.ts`::GET | SCOPED READ (read:feedback; integration.manage) + status.view + post.view_private + ticket.view + ticket.view_all + read:settings + read:access |
| `routes/api/v1/integrations/$integrationId.status-sync.ts`::PUT | integration.manage + status.view + post.view_private + ticket.view + ticket.view_all + post.set_status + ticket.set_status + write:settings + write:access |
| `routes/api/v1/integrations/$integrationId.ts`::GET | SCOPED READ (read:feedback; integration.manage) + read:settings + read:access |
| `routes/api/v1/integrations/$integrationId.ts`::PATCH | integration.manage + write:settings + write:access |
| `routes/api/v1/integrations/$integrationId.ts`::DELETE | integration.manage + write:settings + write:access |
| `routes/api/v1/integrations/authorize.ts`::POST | integration.manage + write:settings + write:access (personal key with write:feedback, plus access to existing events and status sync) |
| `routes/api/v1/integrations/catalog.ts`::GET | integration.view |
| `routes/api/v1/integrations/connect.ts`::POST | integration.manage + write:settings + write:access (personal key with write:feedback, plus access to existing events and status sync. Segment also needs people.manage and segment.manage) |
| `routes/api/v1/integrations/credentials.ts`::GET | SCOPED READ (read:feedback; integration.manage) + read:settings + read:access |
| `routes/api/v1/integrations/credentials.ts`::PUT | integration.manage + write:settings + write:access |
| `routes/api/v1/integrations/credentials.ts`::DELETE | integration.manage + write:settings + write:access |
| `routes/api/v1/integrations/index.ts`::GET | integration.view |
| `routes/api/v1/integrations/issue-search.ts`::GET | SCOPED READ (read:feedback; integration.manage) + read:settings + read:access |
| `routes/api/v1/integrations/issue-statuses.ts`::GET | SCOPED READ (read:feedback; integration.manage) + read:settings + read:access |
| `routes/api/v1/invitations/$invitationId.resend.ts`::POST | member.manage |
| `routes/api/v1/invitations/$invitationId.ts`::DELETE | member.manage |
| `routes/api/v1/invitations/index.ts`::GET | SCOPED READ (read:access; member.manage) |
| `routes/api/v1/invitations/index.ts`::POST | member.manage |
| `routes/api/v1/keys/$keyId.role.ts`::PUT | api_key.manage |
| `routes/api/v1/keys/$keyId.rotate.ts`::POST | api_key.manage |
| `routes/api/v1/keys/$keyId.ts`::GET | SCOPED READ (read:access; api_key.manage) |
| `routes/api/v1/keys/$keyId.ts`::PATCH | api_key.manage |
| `routes/api/v1/keys/$keyId.ts`::DELETE | api_key.manage |
| `routes/api/v1/keys/index.ts`::GET | SCOPED READ (read:access; api_key.manage) |
| `routes/api/v1/keys/index.ts`::POST | api_key.manage |
| `routes/api/v1/keys/policy.ts`::GET | SCOPED READ (read:access; api_key.manage) |
| `routes/api/v1/keys/policy.ts`::PUT | api_key.manage |
| `routes/api/v1/keys/roles.ts`::GET | SCOPED READ (read:access; api_key.manage) |
| `routes/api/v1/languages/help-center.ts`::GET | SCOPED READ (read:article; help_center.manage) |
| `routes/api/v1/languages/help-center.ts`::POST | help_center.manage |
| `routes/api/v1/languages/index.ts`::GET | SCOPED READ (read:settings; settings.manage) |
| `routes/api/v1/languages/messenger.ts`::GET | SCOPED READ (read:settings; settings.manage) |
| `routes/api/v1/languages/messenger.ts`::POST | settings.manage |
| `routes/api/v1/languages/preview.ts`::GET | SCOPED READ (read:settings; settings.manage) |
| `routes/api/v1/macros/$macroId.apply.ts`::POST | conversation.reply |
| `routes/api/v1/macros/$macroId.preview.ts`::GET | SCOPED READ (read:chat; conversation.reply) |
| `routes/api/v1/macros/$macroId.ts`::GET | SCOPED READ (read:chat; conversation.reply) |
| `routes/api/v1/macros/$macroId.ts`::PATCH | conversation.manage |
| `routes/api/v1/macros/$macroId.ts`::DELETE | conversation.manage |
| `routes/api/v1/macros/index.ts`::GET | SCOPED READ (read:chat; conversation.reply) |
| `routes/api/v1/macros/index.ts`::POST | conversation.manage |
| `routes/api/v1/me.key.ts`::DELETE | KEY IDENTITY (own grant only) |
| `routes/api/v1/me.permissions.ts`::GET | KEY IDENTITY (own grant only) |
| `routes/api/v1/me.ts`::GET | KEY IDENTITY (own grant only) |
| `routes/api/v1/members/seats.ts`::GET | SCOPED READ (read:access; member.view) |
| `routes/api/v1/messages/$messageId.reaction.remove.ts`::POST | conversation.note + conversation.reply + write:account |
| `routes/api/v1/messages/$messageId.reaction.ts`::POST | conversation.note + conversation.reply + write:account |
| `routes/api/v1/messages/$messageId.saved.ts`::PUT | conversation.note + conversation.reply + write:account |
| `routes/api/v1/messages/$messageId.saved.ts`::DELETE | conversation.note + conversation.reply + write:account |
| `routes/api/v1/messages/$messageId.ts`::GET | SCOPED READ (read:chat; conversation.view | ticket.view) |
| `routes/api/v1/messages/$messageId.ts`::PATCH | write:account + DYNAMIC (conversation.note | conversation.reply | ticket.note | ticket.reply) |
| `routes/api/v1/messages/$messageId.ts`::DELETE | write:account + DYNAMIC (conversation.note | conversation.reply | ticket.note | ticket.reply | conversation.manage) |
| `routes/api/v1/messages/saved.ts`::GET | conversation.view + read:account |
| `routes/api/v1/moderation/comments.$commentId.approve.ts`::POST | post.approve |
| `routes/api/v1/moderation/comments.$commentId.reject.ts`::POST | post.approve |
| `routes/api/v1/moderation/default.ts`::GET | SCOPED READ (read:feedback; settings.moderation) |
| `routes/api/v1/moderation/default.ts`::PUT | settings.moderation |
| `routes/api/v1/moderation/pending.ts`::GET | post.approve |
| `routes/api/v1/moderation/posts.$postId.approve.ts`::POST | post.approve |
| `routes/api/v1/moderation/posts.$postId.reject.ts`::POST | post.approve |
| `routes/api/v1/notifications/$notificationId.archive.ts`::POST | SCOPED WRITE (write:account) |
| `routes/api/v1/notifications/$notificationId.read.ts`::POST | SCOPED WRITE (write:account) |
| `routes/api/v1/notifications/archive.ts`::POST | SCOPED WRITE (write:account) |
| `routes/api/v1/notifications/index.ts`::GET | SCOPED READ (read:account) |
| `routes/api/v1/notifications/preferences.ts`::GET | SCOPED READ (read:account) |
| `routes/api/v1/notifications/preferences.ts`::PATCH | SCOPED WRITE (write:account) |
| `routes/api/v1/notifications/read.ts`::POST | SCOPED WRITE (write:account) |
| `routes/api/v1/notifications/unread.ts`::GET | SCOPED READ (read:account) |
| `routes/api/v1/portal/access.ts`::GET | SCOPED READ (read:settings; settings.manage) + read:access |
| `routes/api/v1/portal/access.ts`::PATCH | settings.manage + write:access |
| `routes/api/v1/portal/appearance.ts`::GET | SCOPED READ (read:settings; settings.branding) |
| `routes/api/v1/portal/appearance.ts`::PATCH | settings.branding |
| `routes/api/v1/portal/invitations.$invitationId.resend.ts`::POST | settings.manage + write:access |
| `routes/api/v1/portal/invitations.$invitationId.ts`::DELETE | settings.manage + write:access |
| `routes/api/v1/portal/invitations.ts`::GET | SCOPED READ (read:settings; settings.manage) + read:access |
| `routes/api/v1/portal/invitations.ts`::POST | settings.manage + write:access |
| `routes/api/v1/post-views/$postViewId.ts`::DELETE | post.edit |
| `routes/api/v1/post-views/index.ts`::GET | post.view_private |
| `routes/api/v1/post-views/index.ts`::POST | post.edit |
| `routes/api/v1/posts/$postId.activity.ts`::GET | post.view_private |
| `routes/api/v1/posts/$postId.board.ts`::PUT | post.set_board |
| `routes/api/v1/posts/$postId.comments-lock.ts`::PUT | post.edit |
| `routes/api/v1/posts/$postId.comments.ts`::GET | post.view_private |
| `routes/api/v1/posts/$postId.comments.ts`::POST | comment.moderate |
| `routes/api/v1/posts/$postId.conversations.ts`::GET | conversation.view + post.view_private |
| `routes/api/v1/posts/$postId.eta.ts`::PUT | post.set_eta |
| `routes/api/v1/posts/$postId.issues.ts`::GET | post.view_private |
| `routes/api/v1/posts/$postId.merge-preview.ts`::GET | post.view_private |
| `routes/api/v1/posts/$postId.merge.ts`::POST | post.merge |
| `routes/api/v1/posts/$postId.restore.ts`::POST | post.delete |
| `routes/api/v1/posts/$postId.status-audience.ts`::GET | SCOPED READ (read:feedback; post.set_status) + post.view_private |
| `routes/api/v1/posts/$postId.subscribers.$principalId.ts`::DELETE | post.vote_on_behalf |
| `routes/api/v1/posts/$postId.subscribers.ts`::GET | post.view_private |
| `routes/api/v1/posts/$postId.subscribers.ts`::POST | post.vote_on_behalf |
| `routes/api/v1/posts/$postId.subscription.ts`::GET | post.view_private + read:account |
| `routes/api/v1/posts/$postId.subscription.ts`::PUT | post.view_private + write:account |
| `routes/api/v1/posts/$postId.ts`::GET | post.view_private |
| `routes/api/v1/posts/$postId.ts`::PATCH | post.view_private + DYNAMIC (post.edit | post.set_status | post.set_tags | post.set_owner) |
| `routes/api/v1/posts/$postId.ts`::DELETE | post.delete |
| `routes/api/v1/posts/$postId.unmerge.ts`::POST | post.merge |
| `routes/api/v1/posts/$postId.unpin.ts`::POST | comment.pin |
| `routes/api/v1/posts/$postId.vote.proxy.ts`::POST | post.vote_on_behalf |
| `routes/api/v1/posts/$postId.vote.proxy.ts`::DELETE | post.vote_on_behalf |
| `routes/api/v1/posts/$postId.vote.ts`::POST | post.vote_on_behalf |
| `routes/api/v1/posts/$postId.voter-subscription.ts`::PUT | post.vote_on_behalf + post.view_private |
| `routes/api/v1/posts/$postId.voters.ts`::GET | post.view_private |
| `routes/api/v1/posts/bulk-status.ts`::POST | post.set_status |
| `routes/api/v1/posts/index.ts`::GET | post.view_private |
| `routes/api/v1/posts/index.ts`::POST | post.create |
| `routes/api/v1/posts/owners.ts`::GET | SCOPED READ (read:feedback; post.set_owner) |
| `routes/api/v1/principals/$principalId.ts`::GET | member.view |
| `routes/api/v1/principals/$principalId.ts`::PATCH | member.manage |
| `routes/api/v1/principals/$principalId.ts`::DELETE | member.manage |
| `routes/api/v1/principals/index.ts`::GET | member.view |
| `routes/api/v1/profile/avatar.ts`::POST | SCOPED WRITE (write:account) |
| `routes/api/v1/profile/avatar.ts`::DELETE | SCOPED WRITE (write:account) |
| `routes/api/v1/profile/changelog.ts`::GET | SCOPED READ (read:account) |
| `routes/api/v1/profile/changelog.ts`::PATCH | SCOPED WRITE (write:account) |
| `routes/api/v1/profile/index.ts`::GET | SCOPED READ (read:account) |
| `routes/api/v1/profile/index.ts`::PATCH | SCOPED WRITE (write:account) |
| `routes/api/v1/roadmaps/$roadmapId.columns.$columnId.ts`::PATCH | roadmap.manage |
| `routes/api/v1/roadmaps/$roadmapId.columns.$columnId.ts`::DELETE | roadmap.manage |
| `routes/api/v1/roadmaps/$roadmapId.columns.ts`::GET | post.view_private |
| `routes/api/v1/roadmaps/$roadmapId.columns.ts`::POST | roadmap.manage |
| `routes/api/v1/roadmaps/$roadmapId.posts.ts`::GET | post.view_private |
| `routes/api/v1/roadmaps/$roadmapId.ts`::GET | post.view_private |
| `routes/api/v1/roadmaps/$roadmapId.ts`::PATCH | roadmap.manage |
| `routes/api/v1/roadmaps/$roadmapId.ts`::DELETE | roadmap.manage |
| `routes/api/v1/roadmaps/index.ts`::GET | post.view_private |
| `routes/api/v1/roadmaps/index.ts`::POST | roadmap.manage |
| `routes/api/v1/roadmaps/order.ts`::PUT | roadmap.manage |
| `routes/api/v1/roles/$roleId.ts`::GET | SCOPED READ (read:access; member.view) |
| `routes/api/v1/roles/$roleId.ts`::PATCH | role.manage |
| `routes/api/v1/roles/$roleId.ts`::DELETE | role.manage |
| `routes/api/v1/roles/index.ts`::GET | SCOPED READ (read:access; member.view) |
| `routes/api/v1/roles/index.ts`::POST | role.manage |
| `routes/api/v1/segments/$slug.evaluate.ts`::POST | segment.manage |
| `routes/api/v1/segments/$slug.members.ts`::GET | segment.view + people.view |
| `routes/api/v1/segments/$slug.members.ts`::POST | segment.manage |
| `routes/api/v1/segments/$slug.members.ts`::DELETE | segment.manage |
| `routes/api/v1/segments/$slug.ts`::GET | segment.view |
| `routes/api/v1/segments/$slug.ts`::PATCH | segment.manage |
| `routes/api/v1/segments/$slug.ts`::DELETE | segment.manage |
| `routes/api/v1/segments/actions/evaluate-all.ts`::POST | segment.manage |
| `routes/api/v1/segments/attributes/values.ts`::GET | segment.view + people.view |
| `routes/api/v1/segments/index.ts`::GET | segment.view |
| `routes/api/v1/segments/index.ts`::POST | segment.manage |
| `routes/api/v1/settings/$area.ts`::GET | DYNAMIC (settings.manage | settings.branding | office_hours.manage | changelog.manage | status_page.manage | routing.manage | channel_account.manage | workflow.manage | sla.manage | help_center.manage) |
| `routes/api/v1/settings/$area.ts`::PATCH | DYNAMIC (settings.manage | settings.branding | office_hours.manage | changelog.manage | status_page.manage | routing.manage | channel_account.manage | workflow.manage | sla.manage | help_center.manage) |
| `routes/api/v1/settings/email/addresses.$addressId.send-test.ts`::POST | settings.manage + write:access + write:account |
| `routes/api/v1/settings/email/addresses.$addressId.ts`::PATCH | settings.manage + write:access |
| `routes/api/v1/settings/email/addresses.$addressId.ts`::DELETE | settings.manage + write:access |
| `routes/api/v1/settings/email/addresses.ts`::POST | settings.manage + write:access |
| `routes/api/v1/settings/email/configuration.ts`::GET | SCOPED READ (read:settings; settings.manage | channel_account.manage) + read:access |
| `routes/api/v1/settings/email/footer.ts`::GET | DYNAMIC (settings.manage) |
| `routes/api/v1/settings/email/footer.ts`::PATCH | DYNAMIC (settings.manage) |
| `routes/api/v1/settings/email/forwarding.ts`::PUT | channel_account.manage + write:access |
| `routes/api/v1/settings/email/forwarding.ts`::DELETE | channel_account.manage + write:access |
| `routes/api/v1/settings/email/log.ts`::GET | SCOPED READ (read:chat; channel_account.manage) |
| `routes/api/v1/settings/email/preview.ts`::GET | SCOPED READ (read:settings; settings.manage | channel_account.manage | board.manage | changelog.manage | status_page.manage | settings.moderation) + read:account |
| `routes/api/v1/settings/email/sender.ts`::GET | SCOPED READ (read:settings; settings.manage | board.manage | changelog.manage | status_page.manage) |
| `routes/api/v1/settings/email/sender.ts`::PUT | settings.manage + write:access |
| `routes/api/v1/settings/email/sending-domains.$sendingDomainId.ts`::DELETE | settings.manage + write:access |
| `routes/api/v1/settings/email/sending-domains.$sendingDomainId.verify.ts`::POST | settings.manage + write:access |
| `routes/api/v1/settings/email/spam-filter.ts`::GET | SCOPED READ (read:settings; settings.manage) + read:chat + read:access |
| `routes/api/v1/settings/email/spam-filter.ts`::PUT | settings.manage + write:chat + write:access |
| `routes/api/v1/settings/email/support-sender.ts`::PUT | channel_account.manage + write:access |
| `routes/api/v1/settings/email/switches.$purposeId.ts`::PATCH | DYNAMIC (settings.manage | board.manage | settings.moderation | channel_account.manage | changelog.manage | status_page.manage) |
| `routes/api/v1/settings/email/switches.ts`::GET | DYNAMIC (settings.manage | board.manage | settings.moderation | channel_account.manage | changelog.manage | status_page.manage) |
| `routes/api/v1/settings/email/test.ts`::POST | write:account + DYNAMIC (settings.manage | board.manage | settings.moderation | channel_account.manage | changelog.manage | status_page.manage) |
| `routes/api/v1/settings/email/trust.ts`::PUT | channel_account.manage + write:access |
| `routes/api/v1/settings/index.ts`::GET | DYNAMIC (settings.manage | settings.branding | office_hours.manage | changelog.manage | status_page.manage | routing.manage | channel_account.manage | workflow.manage | sla.manage | help_center.manage) |
| `routes/api/v1/settings/receipts.$receiptId.undo.ts`::POST | DYNAMIC (settings.manage | settings.branding | office_hours.manage | changelog.manage | status_page.manage | routing.manage | channel_account.manage | workflow.manage | sla.manage | help_center.manage) |
| `routes/api/v1/sla-policies/$policyId.restore.ts`::POST | sla.manage |
| `routes/api/v1/sla-policies/$policyId.ts`::GET | SCOPED READ (read:chat; sla.manage) |
| `routes/api/v1/sla-policies/$policyId.ts`::PATCH | sla.manage |
| `routes/api/v1/sla-policies/$policyId.ts`::DELETE | sla.manage |
| `routes/api/v1/sla-policies/index.ts`::GET | SCOPED READ (read:chat; sla.manage) |
| `routes/api/v1/sla-policies/index.ts`::POST | sla.manage |
| `routes/api/v1/sla-policies/office-hours.ts`::GET | SCOPED READ (read:chat; sla.manage) |
| `routes/api/v1/sla-policies/options.ts`::GET | conversation.view |
| `routes/api/v1/status/-downtime-handlers.ts`::listDowntimesHandler | status_page.publish |
| `routes/api/v1/status/-downtime-handlers.ts`::downtimeActionHandler | status_page.publish |
| `routes/api/v1/status/-maintenance-window-handlers.ts`::listMaintenanceWindowsHandler | status_page.publish |
| `routes/api/v1/status/-maintenance-window-handlers.ts`::createMaintenanceWindowHandler | status_page.publish |
| `routes/api/v1/status/-maintenance-window-handlers.ts`::getMaintenanceWindowHandler | status_page.publish |
| `routes/api/v1/status/-maintenance-window-handlers.ts`::updateMaintenanceWindowHandler | status_page.publish |
| `routes/api/v1/status/-maintenance-window-handlers.ts`::deleteMaintenanceWindowHandler | status_page.publish |
| `routes/api/v1/status/-service-handlers.ts`::listStatusComponentsHandler | SCOPED READ (read:feedback; status_page.publish | status_page.manage) |
| `routes/api/v1/status/-service-handlers.ts`::createStatusComponentHandler | status_page.manage |
| `routes/api/v1/status/-service-handlers.ts`::getStatusComponentHandler | SCOPED READ (read:feedback; status_page.publish | status_page.manage) |
| `routes/api/v1/status/-service-handlers.ts`::patchStatusComponentHandler | status_page.manage |
| `routes/api/v1/status/-service-handlers.ts`::rotatePingUrlHandler | status_page.manage |
| `routes/api/v1/status/-service-handlers.ts`::rotateWebhookUrlHandler | status_page.manage |
| `routes/api/v1/status/-service-handlers.ts`::importMonitorsHandler | status_page.manage |
| `routes/api/v1/status/-service-handlers.ts`::deleteStatusComponentHandler | status_page.manage |
| `routes/api/v1/status/downtimes/$downtimeId.conversations.ts`::GET | SCOPED READ (read:feedback; status_page.publish) + conversation.view |
| `routes/api/v1/status/downtimes/$downtimeId.draft.ts`::PATCH | status_page.publish |
| `routes/api/v1/status/downtimes/$downtimeId.reply.ts`::PUT | status_page.publish + conversation.view + conversation.reply + conversation.view_all + write:account |
| `routes/api/v1/status/downtimes/$downtimeId.retry-replies.ts`::POST | status_page.publish + conversation.view + conversation.reply + conversation.view_all + write:account |
| `routes/api/v1/status/groups/$monitorGroupId.ts`::PATCH | status_page.manage |
| `routes/api/v1/status/groups/$monitorGroupId.ts`::DELETE | status_page.manage |
| `routes/api/v1/status/groups/index.ts`::GET | SCOPED READ (read:feedback; status_page.manage) |
| `routes/api/v1/status/groups/index.ts`::POST | status_page.manage |
| `routes/api/v1/status/groups/order.ts`::PUT | status_page.manage |
| `routes/api/v1/status/history.clear.ts`::POST | status_page.manage + write:settings |
| `routes/api/v1/status/incidents/$incidentId.conversations.ts`::GET | SCOPED READ (read:feedback; status_page.publish) + conversation.view |
| `routes/api/v1/status/incidents/$incidentId.reply.ts`::PUT | status_page.publish + conversation.view + conversation.reply + conversation.view_all + write:account |
| `routes/api/v1/status/incidents/$incidentId.retry-replies.ts`::POST | status_page.publish + conversation.view + conversation.reply + conversation.view_all + write:account |
| `routes/api/v1/status/incidents/$incidentId.start.ts`::POST | status_page.publish |
| `routes/api/v1/status/incidents/$incidentId.ts`::PATCH | status_page.publish |
| `routes/api/v1/status/incidents/$incidentId.ts`::DELETE | status_page.publish |
| `routes/api/v1/status/incidents/$incidentId.ts`::GET | SCOPED READ (read:feedback; status_page.publish | status_page.manage) |
| `routes/api/v1/status/incidents/$incidentId.updates.ts`::POST | status_page.publish |
| `routes/api/v1/status/incidents/index.ts`::GET | SCOPED READ (read:feedback; status_page.publish | status_page.manage) |
| `routes/api/v1/status/incidents/index.ts`::POST | status_page.publish |
| `routes/api/v1/status/incidents/linkable.ts`::GET | SCOPED READ (read:feedback; status_page.publish) |
| `routes/api/v1/status/links/$incidentLinkId.ts`::DELETE | status_page.publish + conversation.view + conversation.reply + write:account |
| `routes/api/v1/status/monitors/$monitorId.uptime.ts`::GET | SCOPED READ (read:feedback; status_page.manage) |
| `routes/api/v1/status/monitors/order.ts`::PUT | status_page.manage |
| `routes/api/v1/status/overview.ts`::GET | SCOPED READ (read:feedback; status_page.publish) |
| `routes/api/v1/status/subscribers/$principalId.ts`::DELETE | status_page.manage |
| `routes/api/v1/status/subscribers/counts.ts`::GET | SCOPED READ (read:feedback; status_page.manage) |
| `routes/api/v1/status/subscribers/follows.ts`::GET | SCOPED READ (read:feedback; status_page.manage) |
| `routes/api/v1/status/subscribers/import.ts`::POST | status_page.manage |
| `routes/api/v1/status/subscribers/index.ts`::GET | SCOPED READ (read:feedback; status_page.manage) |
| `routes/api/v1/status/subscribers/index.ts`::POST | status_page.manage |
| `routes/api/v1/status/subscribers/pending.$subscriptionRequestId.ts`::DELETE | status_page.manage |
| `routes/api/v1/status/subscribers/pending.ts`::GET | SCOPED READ (read:feedback; status_page.manage) |
| `routes/api/v1/status/summary.ts`::GET | SCOPED READ (read:feedback) |
| `routes/api/v1/status/templates/$incidentTemplateId.ts`::PATCH | status_page.manage |
| `routes/api/v1/status/templates/$incidentTemplateId.ts`::DELETE | status_page.manage |
| `routes/api/v1/status/templates/index.ts`::GET | SCOPED READ (read:feedback; status_page.publish) |
| `routes/api/v1/status/templates/index.ts`::POST | status_page.manage |
| `routes/api/v1/statuses/$statusId.ts`::GET | status.view |
| `routes/api/v1/statuses/$statusId.ts`::PATCH | status.manage |
| `routes/api/v1/statuses/$statusId.ts`::DELETE | status.manage |
| `routes/api/v1/statuses/index.ts`::GET | status.view |
| `routes/api/v1/statuses/index.ts`::POST | status.manage |
| `routes/api/v1/suggestions/$suggestionId.accept.ts`::POST | suggestion.manage + post.merge |
| `routes/api/v1/suggestions/$suggestionId.dismiss.ts`::POST | suggestion.manage |
| `routes/api/v1/suggestions/$suggestionId.restore.ts`::POST | suggestion.manage |
| `routes/api/v1/suggestions/index.ts`::GET | post.view_private |
| `routes/api/v1/tags/$tagId.ts`::GET | tag.view |
| `routes/api/v1/tags/$tagId.ts`::PATCH | tag.manage |
| `routes/api/v1/tags/$tagId.ts`::DELETE | tag.manage |
| `routes/api/v1/tags/index.ts`::GET | tag.view |
| `routes/api/v1/tags/index.ts`::POST | tag.manage |
| `routes/api/v1/teams/$teamId.default.ts`::POST | team.manage |
| `routes/api/v1/teams/$teamId.members.ts`::GET | SCOPED READ (read:access; team.manage) |
| `routes/api/v1/teams/$teamId.members.ts`::PUT | team.manage |
| `routes/api/v1/teams/$teamId.ts`::GET | SCOPED READ (read:access; team.manage) |
| `routes/api/v1/teams/$teamId.ts`::PATCH | team.manage |
| `routes/api/v1/teams/$teamId.ts`::DELETE | team.manage |
| `routes/api/v1/teams/index.ts`::GET | SCOPED READ (read:access; team.manage) |
| `routes/api/v1/teams/index.ts`::POST | team.manage |
| `routes/api/v1/ticket-statuses/$ticketStatusId.ts`::PATCH | ticket.manage_types |
| `routes/api/v1/ticket-statuses/$ticketStatusId.ts`::DELETE | ticket.manage_types |
| `routes/api/v1/ticket-statuses/index.ts`::GET | ticket.view |
| `routes/api/v1/ticket-statuses/index.ts`::POST | ticket.manage_types |
| `routes/api/v1/ticket-statuses/order.ts`::PUT | ticket.manage_types |
| `routes/api/v1/ticket-statuses/stages.ts`::GET | ticket.view |
| `routes/api/v1/ticket-statuses/stages.ts`::PUT | ticket.manage_types |
| `routes/api/v1/ticket-types/$ticketTypeId.restore.ts`::POST | ticket.manage_types |
| `routes/api/v1/ticket-types/$ticketTypeId.ts`::GET | ticket.view |
| `routes/api/v1/ticket-types/$ticketTypeId.ts`::PATCH | ticket.manage_types |
| `routes/api/v1/ticket-types/$ticketTypeId.ts`::DELETE | ticket.manage_types |
| `routes/api/v1/ticket-types/index.ts`::GET | ticket.view |
| `routes/api/v1/ticket-types/index.ts`::POST | ticket.manage_types |
| `routes/api/v1/ticket-types/usage.ts`::GET | SCOPED READ (read:chat; ticket.manage_types) |
| `routes/api/v1/tickets/$ticketId.activity.ts`::GET | ticket.view |
| `routes/api/v1/tickets/$ticketId.assign.ts`::POST | ticket.assign |
| `routes/api/v1/tickets/$ticketId.attributes.ts`::GET | ticket.view |
| `routes/api/v1/tickets/$ticketId.attributes.ts`::PATCH | ticket.set_status + ticket.view |
| `routes/api/v1/tickets/$ticketId.conversation.ts`::POST | ticket.create + conversation.view + ticket.view |
| `routes/api/v1/tickets/$ticketId.due.ts`::POST | ticket.set_status |
| `routes/api/v1/tickets/$ticketId.issue-operations.$operationId.ts`::GET | ticket.view |
| `routes/api/v1/tickets/$ticketId.issue-operations.ts`::POST | ticket.assign + ticket.view + write:account |
| `routes/api/v1/tickets/$ticketId.issue-preview.ts`::GET | ticket.view |
| `routes/api/v1/tickets/$ticketId.issues.$issueLinkId.ts`::DELETE | ticket.assign + ticket.view |
| `routes/api/v1/tickets/$ticketId.issues.ts`::GET | ticket.view |
| `routes/api/v1/tickets/$ticketId.issues.ts`::POST | ticket.assign + ticket.view |
| `routes/api/v1/tickets/$ticketId.links.ts`::GET | ticket.view |
| `routes/api/v1/tickets/$ticketId.links.ts`::POST | ticket.assign |
| `routes/api/v1/tickets/$ticketId.links.ts`::DELETE | ticket.assign |
| `routes/api/v1/tickets/$ticketId.messages.ts`::GET | ticket.view |
| `routes/api/v1/tickets/$ticketId.mute.ts`::POST | ticket.view + write:account |
| `routes/api/v1/tickets/$ticketId.note.ts`::POST | ticket.note |
| `routes/api/v1/tickets/$ticketId.participants.$principalId.ts`::DELETE | ticket.reply |
| `routes/api/v1/tickets/$ticketId.participants.ts`::GET | ticket.view |
| `routes/api/v1/tickets/$ticketId.participants.ts`::POST | ticket.reply |
| `routes/api/v1/tickets/$ticketId.priority.ts`::POST | ticket.set_status |
| `routes/api/v1/tickets/$ticketId.provenance.ts`::GET | ticket.view + conversation.view |
| `routes/api/v1/tickets/$ticketId.read.ts`::POST | ticket.set_status + ticket.view |
| `routes/api/v1/tickets/$ticketId.reply.ts`::POST | ticket.reply |
| `routes/api/v1/tickets/$ticketId.status.ts`::POST | ticket.set_status |
| `routes/api/v1/tickets/$ticketId.title.ts`::POST | ticket.set_status |
| `routes/api/v1/tickets/$ticketId.transcript.ts`::GET | ticket.view |
| `routes/api/v1/tickets/$ticketId.ts`::DELETE | ticket.set_status + ticket.view |
| `routes/api/v1/tickets/$ticketId.ts`::GET | ticket.view |
| `routes/api/v1/tickets/$ticketId.unmute.ts`::POST | ticket.view + write:account |
| `routes/api/v1/tickets/$ticketId.unread.ts`::POST | ticket.set_status + ticket.view + conversation.reply |
| `routes/api/v1/tickets/$ticketId.unwatch.ts`::POST | ticket.view + write:account |
| `routes/api/v1/tickets/$ticketId.watch.ts`::GET | ticket.view + read:account |
| `routes/api/v1/tickets/$ticketId.watch.ts`::POST | ticket.view + write:account |
| `routes/api/v1/tickets/$ticketId.watchers.remove.ts`::POST | ticket.assign + ticket.view |
| `routes/api/v1/tickets/$ticketId.watchers.ts`::GET | ticket.view |
| `routes/api/v1/tickets/$ticketId.watchers.ts`::POST | ticket.assign + ticket.view |
| `routes/api/v1/tickets/bulk.ts`::POST | ticket.view + DYNAMIC (ticket.assign | ticket.set_status) |
| `routes/api/v1/tickets/index.ts`::GET | ticket.view |
| `routes/api/v1/tickets/index.ts`::POST | ticket.create |
| `routes/api/v1/user-attributes/$userAttributeId.ts`::PATCH | user_attribute.manage |
| `routes/api/v1/user-attributes/$userAttributeId.ts`::DELETE | user_attribute.manage |
| `routes/api/v1/user-attributes/index.ts`::GET | user_attribute.view |
| `routes/api/v1/user-attributes/index.ts`::POST | user_attribute.manage |
| `routes/api/v1/user-tags/index.ts`::GET | people.view |
| `routes/api/v1/users/$principalId.block.ts`::GET | people.view |
| `routes/api/v1/users/$principalId.block.ts`::POST | people.manage |
| `routes/api/v1/users/$principalId.block.ts`::DELETE | people.manage |
| `routes/api/v1/users/$principalId.changelog.ts`::GET | people.view |
| `routes/api/v1/users/$principalId.changelog.ts`::PATCH | people.manage + people.view |
| `routes/api/v1/users/$principalId.company.qualify.ts`::POST | company.manage |
| `routes/api/v1/users/$principalId.company.ts`::GET | company.view |
| `routes/api/v1/users/$principalId.company.ts`::PUT | company.manage |
| `routes/api/v1/users/$principalId.company.ts`::DELETE | company.manage |
| `routes/api/v1/users/$principalId.merge.ts`::POST | people.manage |
| `routes/api/v1/users/$principalId.segments.ts`::GET | segment.view + people.view |
| `routes/api/v1/users/$principalId.tags.$userTagId.ts`::DELETE | people.manage |
| `routes/api/v1/users/$principalId.tags.ts`::GET | people.view |
| `routes/api/v1/users/$principalId.tags.ts`::POST | people.manage |
| `routes/api/v1/users/$principalId.ts`::GET | people.view |
| `routes/api/v1/users/$principalId.ts`::PATCH | people.manage |
| `routes/api/v1/users/$principalId.ts`::DELETE | people.manage |
| `routes/api/v1/users/identify.ts`::POST | people.manage |
| `routes/api/v1/users/index.ts`::GET | people.view |
| `routes/api/v1/webhooks/$webhookId.rotate.ts`::POST | webhook.manage |
| `routes/api/v1/webhooks/$webhookId.ts`::GET | webhook.view |
| `routes/api/v1/webhooks/$webhookId.ts`::PATCH | webhook.manage |
| `routes/api/v1/webhooks/$webhookId.ts`::DELETE | webhook.manage |
| `routes/api/v1/webhooks/index.ts`::GET | webhook.view |
| `routes/api/v1/webhooks/index.ts`::POST | webhook.manage |
| `routes/api/v1/widget/configuration.ts`::GET | SCOPED READ (read:settings; settings.manage) |
| `routes/api/v1/widget/configuration.ts`::PATCH | settings.manage |
| `routes/api/v1/widget/hero.ts`::POST | settings.manage |
| `routes/api/v1/widget/hero.ts`::DELETE | settings.manage |
| `routes/api/v1/widget/install.ts`::GET | SCOPED READ (read:feedback) |
| `routes/api/v1/widget/instructions.ts`::POST | settings.manage + write:account |
| `routes/api/v1/widget/pair.ts`::POST | settings.manage + write:access |
| `routes/api/v1/widget/secret.rotate.ts`::POST | settings.manage + write:access |
| `routes/api/v1/widget/secret.ts`::POST | settings.manage + write:access |
| `routes/api/v1/widget/snippet.ts`::GET | SCOPED READ (read:settings; settings.manage) |
| `routes/api/v1/workflows/$workflowId.preview.$conversationId.ts`::GET | SCOPED READ (read:chat; routing.manage) + conversation.view |
| `routes/api/v1/workflows/$workflowId.run.ts`::POST | conversation.reply + conversation.view |
| `routes/api/v1/workflows/$workflowId.status.ts`::PUT | workflow.manage + write:settings |
| `routes/api/v1/workflows/$workflowId.ts`::GET | SCOPED READ (read:chat; routing.manage) + read:settings |
| `routes/api/v1/workflows/$workflowId.ts`::PATCH | workflow.manage + write:settings |
| `routes/api/v1/workflows/$workflowId.ts`::DELETE | workflow.manage + write:settings |
| `routes/api/v1/workflows/$workflowId.versions.$versionId.restore.ts`::POST | workflow.manage + write:settings |
| `routes/api/v1/workflows/$workflowId.versions.ts`::GET | SCOPED READ (read:chat; routing.manage) |
| `routes/api/v1/workflows/index.ts`::GET | SCOPED READ (read:chat; routing.manage) |
| `routes/api/v1/workflows/index.ts`::POST | workflow.manage + write:settings |
| `routes/api/v1/workflows/order.ts`::PUT | workflow.manage + write:settings |
| `routes/api/v1/workflows/runnable.ts`::GET | SCOPED READ (read:chat; conversation.reply) |
| `routes/api/v1/workflows/webhook-secret.ts`::POST | workflow.manage + webhook.manage |
| `routes/api/v1/workspace/index.ts`::GET | SCOPED READ (read:settings; settings.manage) |
| `routes/api/v1/workspace/limits.board.ts`::PUT | settings.manage + write:access |
| `routes/api/v1/workspace/limits.components.ts`::PUT | status_page.manage + write:access |
| `routes/api/v1/workspace/limits.domains.ts`::PUT | channel_account.manage + write:access |
| `routes/api/v1/workspace/limits.seats.ts`::PUT | member.manage |
| `routes/api/v1/workspace/limits.ts`::GET | SCOPED READ (read:access; member.view) |
| `routes/api/v1/workspace/owned.ts`::GET | SCOPED READ (read:settings; settings.manage) + read:account + read:access |

### Session-authenticated routes (`requireAuth`) — 1 surface

| Surface | Enforces |
| --- | --- |
| `routes/api/plg-events.ts`::handlePlgEvent | END_USER (any authenticated) |

### SSE stream (inline gate) — 2 surfaces

| Surface | Enforces |
| --- | --- |
| `routes/api/chat/stream.ts`::loadInboxScope | TEAM-ONLY (~conversation.view) |
| `routes/api/chat/stream.ts`::GET | TEAM-ONLY (~conversation.view) |

### MCP transport entry — 1 surface

| Surface | Enforces |
| --- | --- |
| `lib/server/mcp/handler.ts`::resolveAuthContext | MCP entry (tool scopes authorize) |

## 3. MCP tools

81 tools. "Team" = requires an admin/member role in addition to the scope.

| Tool | Scope(s) | Team |
| --- | --- | :---: |
| accept_suggestion | write:feedback | ✓ |
| add_comment | write:feedback | · |
| add_status_incident_update | write:feedback | ✓ |
| add_ticket_note | write:chat | ✓ |
| add_ticket_participant | write:chat | ✓ |
| add_ticket_watcher | write:chat | ✓ |
| create_article | write:article | ✓ |
| create_changelog | write:changelog | ✓ |
| create_knowledge_snippet | write:feedback | ✓ |
| create_maintenance_window | write:feedback | ✓ |
| create_post | write:feedback | · |
| create_ticket | write:chat | ✓ |
| delete_article | write:article | ✓ |
| delete_changelog | write:changelog | ✓ |
| delete_comment | write:feedback | · |
| delete_knowledge_document | write:feedback | ✓ |
| delete_knowledge_snippet | write:feedback | ✓ |
| delete_post | write:feedback | ✓ |
| dismiss_status_incident | write:feedback | ✓ |
| dismiss_suggestion | write:feedback | ✓ |
| get_conversation | read:chat | ✓ |
| get_details | read:article, read:feedback | ✓ |
| get_email_footer | read:settings | ✓ |
| get_email_switches | read:settings | ✓ |
| get_knowledge_document | read:feedback | ✓ |
| get_knowledge_snippet | read:feedback | ✓ |
| get_monitor | read:feedback | ✓ |
| get_post_activity | read:feedback | ✓ |
| get_settings | read:settings | ✓ |
| get_ticket | read:chat | ✓ |
| link_ticket | write:chat | ✓ |
| list_conversations | read:chat | ✓ |
| list_knowledge_documents | read:feedback | ✓ |
| list_knowledge_snippets | read:feedback | ✓ |
| list_monitors | read:feedback | ✓ |
| list_post_subscribers | read:feedback | ✓ |
| list_status_incidents | read:feedback | ✓ |
| list_ticket_participants | read:chat | ✓ |
| list_ticket_watchers | read:chat | ✓ |
| list_tickets | read:chat | ✓ |
| manage_category | write:article | ✓ |
| merge_post | write:feedback | ✓ |
| navigate_workspace | read:article, read:chat, read:feedback, read:settings | ✓ |
| post_status_incident | write:feedback | ✓ |
| proxy_vote | write:feedback | ✓ |
| react_to_comment | write:feedback | · |
| remove_ticket_participant | write:chat | ✓ |
| remove_ticket_watcher | write:chat | ✓ |
| reply_to_conversation | write:chat | ✓ |
| reply_to_ticket | write:chat | ✓ |
| restore_post | write:feedback | ✓ |
| restore_suggestion | write:feedback | ✓ |
| search | read:article, read:feedback | ✓ |
| set_conversation_status | write:chat | ✓ |
| set_email_footer | write:settings | ✓ |
| set_email_switch | write:settings | ✓ |
| set_person_language | write:feedback | ✓ |
| set_posts_status | write:feedback | ✓ |
| set_ticket_due_date | write:chat | ✓ |
| share_post | write:chat | ✓ |
| snooze_status_incident | write:feedback | ✓ |
| subscribe_post | write:feedback | ✓ |
| suggest_post | write:chat | ✓ |
| translate_article | write:article | ✓ |
| translate_changelog | write:changelog | ✓ |
| triage_post | write:feedback | ✓ |
| unlink_ticket | write:chat | ✓ |
| unmerge_post | write:feedback | ✓ |
| unwatch_ticket | write:chat | ✓ |
| update_article | write:article | ✓ |
| update_changelog | write:changelog | ✓ |
| update_comment | write:feedback | · |
| update_knowledge_document | write:feedback | ✓ |
| update_knowledge_snippet | write:feedback | ✓ |
| update_settings | write:settings | ✓ |
| update_ticket | write:chat | ✓ |
| upload_file | write:chat | ✓ |
| upload_knowledge_document | write:feedback | ✓ |
| vote_post | write:feedback | · |
| watch_ticket | write:chat | ✓ |
| widget_install_status | read:feedback | ✓ |

### MCP scope holdings by class

Key scopes are enforced: an API key holds exactly its stored scopes (owner permissions ∩ key scopes on REST, per-tool scope guards on MCP). A key with NULL stored scopes (legacy, pre-scope-selection) holds every scope. OAuth grants carry their own enforced scopes.

| Class | read:article | read:chat | read:feedback | read:settings | write:article | write:changelog | write:chat | write:feedback | write:settings |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Scoped API key (admin-owned, read-only scopes) | ✓ | ✓ | ✓ | ✓ | · | · | · | · | · |
| Full API key (admin-owned) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| OAuth client (member, read-only grant) | ✓ | ✓ | ✓ | ✓ | · | · | · | · | · |

## 4. Entry points without a requireAuth/key gate

287 of 1799 entry points hold no `requireAuth` / `withApiKeyAuth` / `requireTeamAuth` gate.
Each is expected to be intentionally public, a pre-auth flow, a signature-verified webhook, or a handler that delegates auth (e.g. the MCP route).
**Adding a row here is an access-control change** — confirm the new entry point is meant to be reachable without a gate.

| Entry point | Kind |
| --- | --- |
| `lib/server/functions/admin.ts`::checkOnboardingState | server-fn |
| `lib/server/functions/admin.ts`::fetchIntegrationCatalog | server-fn |
| `lib/server/functions/admin.ts`::getPublicAuthConfig | server-fn |
| `lib/server/functions/auth.ts`::lookupAuthMethodsFn | server-fn |
| `lib/server/functions/bootstrap.ts`::getBootstrapData | server-fn |
| `lib/server/functions/changelog-categories.ts`::listChangelogCategoriesFn | server-fn |
| `lib/server/functions/changelog.ts`::getPublicChangelogFn | server-fn |
| `lib/server/functions/changelog.ts`::listPublicChangelogsFn | server-fn |
| `lib/server/functions/comments.ts`::canPinCommentFn | server-fn |
| `lib/server/functions/comments.ts`::getCommentPermissionsFn | server-fn |
| `lib/server/functions/conversation.ts`::getConversationPresenceFn | server-fn |
| `lib/server/functions/conversation.ts`::getMessengerUnreadFn | server-fn |
| `lib/server/functions/conversation.ts`::getMyConversationFn | server-fn |
| `lib/server/functions/conversation.ts`::getMyConversationsFn | server-fn |
| `lib/server/functions/conversation.ts`::getWidgetTeamAvatarsFn | server-fn |
| `lib/server/functions/copilot-events.ts`::recordCopilotEventFn | server-fn |
| `lib/server/functions/csat-email.ts`::getCsatEmailStateFn | server-fn |
| `lib/server/functions/csat-email.ts`::recordCsatViaTokenFn | server-fn |
| `lib/server/functions/embeds.ts`::getEmbedPreviewFn | server-fn |
| `lib/server/functions/entitlement-status.ts`::hasEntitlementFn | server-fn |
| `lib/server/functions/entitlement-status.ts`::hasTierFeatureFn | server-fn |
| `lib/server/functions/entitlement-status.ts`::listEntitlementsFn | server-fn |
| `lib/server/functions/help-center-redirect-rules.ts`::resolveHelpCenterRedirectFn | server-fn |
| `lib/server/functions/help-center.ts`::getPublicArticleBySlugFn | server-fn |
| `lib/server/functions/help-center.ts`::getPublicArticlePageFn | server-fn |
| `lib/server/functions/help-center.ts`::getPublicCategoryBySlugFn | server-fn |
| `lib/server/functions/help-center.ts`::getPublicCategoryPageFn | server-fn |
| `lib/server/functions/help-center.ts`::getPublicCollectionPageFn | server-fn |
| `lib/server/functions/help-center.ts`::getRelatedPublicArticlesFn | server-fn |
| `lib/server/functions/help-center.ts`::listPopularPublicArticlesFn | server-fn |
| `lib/server/functions/help-center.ts`::listPublicArticlesFn | server-fn |
| `lib/server/functions/help-center.ts`::listPublicArticlesForCategoryFn | server-fn |
| `lib/server/functions/help-center.ts`::listPublicCategoriesFn | server-fn |
| `lib/server/functions/help-center.ts`::recordArticleFeedbackFn | server-fn |
| `lib/server/functions/help-center.ts`::recordPublicArticleViewFn | server-fn |
| `lib/server/functions/help-center.ts`::resolvePublicArticleRefFn | server-fn |
| `lib/server/functions/help-center.ts`::searchPublicArticlesFn | server-fn |
| `lib/server/functions/help-center.ts`::submitArticleFeedbackReasonFn | server-fn |
| `lib/server/functions/instant-sso.ts`::resolveInstantSsoRedirectFn | server-fn |
| `lib/server/functions/invitations.ts`::acceptInvitationFn | server-fn |
| `lib/server/functions/invitations.ts`::getInvitationDetailsFn | server-fn |
| `lib/server/functions/invitations.ts`::getInviteBrandingFn | server-fn |
| `lib/server/functions/invitations.ts`::setPasswordFn | server-fn |
| `lib/server/functions/locale.ts`::getPortalLocaleFn | server-fn |
| `lib/server/functions/locale.ts`::getWidgetLocaleFn | server-fn |
| `lib/server/functions/onboarding.ts`::ensureOnboardingHomeReadyFn | server-fn |
| `lib/server/functions/onboarding.ts`::getWorkspaceClaimFn | server-fn |
| `lib/server/functions/onboarding.ts`::saveUserNameFn | server-fn |
| `lib/server/functions/onboarding.ts`::saveWorkspaceAndGoalFn | server-fn |
| `lib/server/functions/portal-access.ts`::evaluateMyPortalAccessFn | server-fn |
| `lib/server/functions/portal-access.ts`::recordPortalAccessDeniedFn | server-fn |
| `lib/server/functions/portal-invites.ts`::acceptPortalInviteFn | server-fn |
| `lib/server/functions/portal-permissions.ts`::getMyPortalPermissionsFn | server-fn |
| `lib/server/functions/portal.ts`::fetchAvatars | server-fn |
| `lib/server/functions/portal.ts`::fetchBoardCapabilitiesFn | server-fn |
| `lib/server/functions/portal.ts`::fetchPortalData | server-fn |
| `lib/server/functions/portal.ts`::fetchPublicBoardBySlug | server-fn |
| `lib/server/functions/portal.ts`::fetchPublicBoards | server-fn |
| `lib/server/functions/portal.ts`::fetchPublicPostDetail | server-fn |
| `lib/server/functions/portal.ts`::fetchPublicPosts | server-fn |
| `lib/server/functions/portal.ts`::fetchPublicRoadmapColumns | server-fn |
| `lib/server/functions/portal.ts`::fetchPublicRoadmapDateBuckets | server-fn |
| `lib/server/functions/portal.ts`::fetchPublicRoadmapPosts | server-fn |
| `lib/server/functions/portal.ts`::fetchPublicRoadmaps | server-fn |
| `lib/server/functions/portal.ts`::fetchPublicStatuses | server-fn |
| `lib/server/functions/portal.ts`::fetchPublicTags | server-fn |
| `lib/server/functions/portal.ts`::fetchUserAvatar | server-fn |
| `lib/server/functions/portal.ts`::getCommentsSectionDataFn | server-fn |
| `lib/server/functions/post-attachments.ts`::getCommentAttachmentLinksFn | server-fn |
| `lib/server/functions/post-attachments.ts`::getPostAttachmentLinksFn | server-fn |
| `lib/server/functions/post-merge.ts`::getPostMergeInfoFn | server-fn |
| `lib/server/functions/post-translations.ts`::requestPostBodyTranslationFn | server-fn |
| `lib/server/functions/post-translations.ts`::requestPostTranslationsFn | server-fn |
| `lib/server/functions/post-translations.ts`::widgetRequestPostBodyTranslationFn | server-fn |
| `lib/server/functions/post-translations.ts`::widgetRequestPostTranslationsFn | server-fn |
| `lib/server/functions/powered-by.ts`::getShowPoweredByFn | server-fn |
| `lib/server/functions/public-cache.ts`::setPublicDocumentCacheHeaders | server-fn |
| `lib/server/functions/public-posts.ts`::findSimilarPostsFn | server-fn |
| `lib/server/functions/public-posts.ts`::getPostPermissionsFn | server-fn |
| `lib/server/functions/public-posts.ts`::getPublicRoadmapPostsFn | server-fn |
| `lib/server/functions/public-posts.ts`::getRoadmapPostsByStatusFn | server-fn |
| `lib/server/functions/public-posts.ts`::getVotedPostsFn | server-fn |
| `lib/server/functions/public-posts.ts`::getVoteSidebarDataFn | server-fn |
| `lib/server/functions/public-posts.ts`::listPublicPostsFn | server-fn |
| `lib/server/functions/public-posts.ts`::listPublicRoadmapsFn | server-fn |
| `lib/server/functions/public-profile.ts`::getPublicUserProfileFn | server-fn |
| `lib/server/functions/read-batch.ts`::readTogetherFn | server-fn |
| `lib/server/functions/recovery-codes-consume.ts`::consumeRecoveryCodeFn | server-fn |
| `lib/server/functions/settings-utils.ts`::fetchSettingsHeaderLogoData | server-fn |
| `lib/server/functions/settings-utils.ts`::fetchSettingsLogoData | server-fn |
| `lib/server/functions/settings.ts`::fetchBrandingConfig | server-fn |
| `lib/server/functions/settings.ts`::fetchCustomCssFn | server-fn |
| `lib/server/functions/settings.ts`::fetchPublicAuthConfig | server-fn |
| `lib/server/functions/settings.ts`::fetchPublicPortalConfig | server-fn |
| `lib/server/functions/settings.ts`::fetchUserProfile | server-fn |
| `lib/server/functions/status-subscriptions.ts`::confirmStatusSubscriptionFn | server-fn |
| `lib/server/functions/status-subscriptions.ts`::previewStatusSubscriptionConfirmFn | server-fn |
| `lib/server/functions/status-subscriptions.ts`::requestStatusEmailSubscriptionFn | server-fn |
| `lib/server/functions/status.ts`::getStatusIncidentPublicFn | server-fn |
| `lib/server/functions/status.ts`::getStatusPageFn | server-fn |
| `lib/server/functions/status.ts`::getStatusUptimeFn | server-fn |
| `lib/server/functions/status.ts`::listStatusFeedFn | server-fn |
| `lib/server/functions/status.ts`::listStatusHistoryFn | server-fn |
| `lib/server/functions/subscriptions.ts`::previewUnsubscribeTokenFn | server-fn |
| `lib/server/functions/subscriptions.ts`::processUnsubscribeTokenFn | server-fn |
| `lib/server/functions/uploads.ts`::checkS3ConfiguredFn | server-fn |
| `lib/server/functions/uploads.ts`::getWidgetImageUploadUrlFn | server-fn |
| `lib/server/functions/user.ts`::getNotificationPreferencesFn | server-fn |
| `lib/server/functions/user.ts`::getProfileFn | server-fn |
| `lib/server/functions/user.ts`::getUserRoleFn | server-fn |
| `lib/server/functions/user.ts`::getUserStatsFn | server-fn |
| `lib/server/functions/user.ts`::removeAvatarFn | server-fn |
| `lib/server/functions/user.ts`::saveAvatarKeyFn | server-fn |
| `lib/server/functions/user.ts`::updateProfileNameFn | server-fn |
| `lib/server/functions/version.ts`::getLatestVersion | server-fn |
| `lib/server/functions/widget-capabilities.ts`::getWidgetCapabilitiesFn | server-fn |
| `lib/server/functions/widget/changelog.ts`::widgetGetPublicChangelogFn | server-fn |
| `lib/server/functions/widget/changelog.ts`::widgetListChangelogCategoriesFn | server-fn |
| `lib/server/functions/widget/changelog.ts`::widgetListPublicChangelogsFn | server-fn |
| `lib/server/functions/widget/comments.ts`::widgetGetCommentAttachmentLinksFn | server-fn |
| `lib/server/functions/widget/conversation.ts`::widgetGetConversationPresenceFn | server-fn |
| `lib/server/functions/widget/conversation.ts`::widgetGetMessengerUnreadFn | server-fn |
| `lib/server/functions/widget/conversation.ts`::widgetGetMyConversationFn | server-fn |
| `lib/server/functions/widget/conversation.ts`::widgetGetMyConversationsFn | server-fn |
| `lib/server/functions/widget/conversation.ts`::widgetGetReplyPreviewFn | server-fn |
| `lib/server/functions/widget/conversation.ts`::widgetGetTeamAvatarsFn | server-fn |
| `lib/server/functions/widget/help.ts`::widgetListPublicArticlesFn | server-fn |
| `lib/server/functions/widget/help.ts`::widgetListPublicArticlesForCategoryFn | server-fn |
| `lib/server/functions/widget/help.ts`::widgetListPublicCategoriesFn | server-fn |
| `lib/server/functions/widget/help.ts`::widgetRecordArticleFeedbackFn | server-fn |
| `lib/server/functions/widget/help.ts`::widgetRecordArticleViewFn | server-fn |
| `lib/server/functions/widget/help.ts`::widgetResolvePublicArticleRefFn | server-fn |
| `lib/server/functions/widget/portal-origin.ts`::getWidgetPortalOriginFn | server-fn |
| `lib/server/functions/widget/portal-session.ts`::widgetPortalSessionReusedFn | server-fn |
| `lib/server/functions/widget/posts.ts`::widgetFetchBoardCapabilitiesFn | server-fn |
| `lib/server/functions/widget/posts.ts`::widgetFetchPublicPostDetailFn | server-fn |
| `lib/server/functions/widget/posts.ts`::widgetGetPostAttachmentLinksFn | server-fn |
| `lib/server/functions/widget/posts.ts`::widgetGetVotedPostsFn | server-fn |
| `lib/server/functions/widget/posts.ts`::widgetListPublicPostsFn | server-fn |
| `lib/server/functions/widget/status.ts`::widgetGetStatusBannerFn | server-fn |
| `lib/server/functions/workspace-utils.ts`::requireWorkspaceRole | server-fn |
| `routes/_portal.tsx`::setPortalFrameHeaders | server-fn |
| `routes/[.]well-known.oauth-authorization-server.api.auth.ts`::GET | route |
| `routes/[.]well-known.oauth-authorization-server.ts`::GET | route |
| `routes/[.]well-known.oauth-protected-resource.api.mcp.ts`::GET | route |
| `routes/[.]well-known.oauth-protected-resource.ts`::GET | route |
| `routes/[.]well-known.openid-configuration.api.auth.ts`::GET | route |
| `routes/[.]well-known.openid-configuration.ts`::GET | route |
| `routes/[.]well-known.security[.]txt.ts`::GET | route |
| `routes/api/admin/assistant/copilot.ts`::POST | route |
| `routes/api/admin/assistant/transform.ts`::POST | route |
| `routes/api/auth/$.ts`::GET | route |
| `routes/api/auth/$.ts`::POST | route |
| `routes/api/auth/invitation.$invitationId.ts`::GET | route |
| `routes/api/auth/portal-signin.ts`::POST | route |
| `routes/api/chat/email/events.ts`::POST | route |
| `routes/api/chat/email/inbound.ts`::POST | route |
| `routes/api/chat/stream.ts`::GET | route |
| `routes/api/cli.ts`::GET | route |
| `routes/api/cli.ts`::POST | route |
| `routes/api/devices.ts`::DELETE | route |
| `routes/api/devices.ts`::POST | route |
| `routes/api/e2e/integrations.connect.ts`::POST | route |
| `routes/api/e2e/presence.ts`::GET | route |
| `routes/api/e2e/prober.ts`::POST | route |
| `routes/api/e2e/sweep.ts`::POST | route |
| `routes/api/export.conversations.ts`::GET | route |
| `routes/api/export/runs.$runId.download.ts`::GET | route |
| `routes/api/export/runs.$runId.ts`::GET | route |
| `routes/api/export/runs.ts`::GET | route |
| `routes/api/export/workspace.ts`::POST | route |
| `routes/api/files/comment.$commentId.$fileId.ts`::GET | route |
| `routes/api/files/opened.ts`::POST | route |
| `routes/api/files/post.$postId.$fileId.ts`::GET | route |
| `routes/api/health.host.ts`::GET | route |
| `routes/api/health.live.ts`::GET | route |
| `routes/api/health.ready.ts`::GET | route |
| `routes/api/health.ts`::GET | route |
| `routes/api/import/index.ts`::POST | route |
| `routes/api/import/runs.$runId.ts`::GET | route |
| `routes/api/import/runs.ts`::GET | route |
| `routes/api/integrations/$type/hooks/$kind.ts`::POST | route |
| `routes/api/integrations/$type/identify.ts`::POST | route |
| `routes/api/integrations/$type/webhook.ts`::HEAD | route |
| `routes/api/integrations/$type/webhook.ts`::POST | route |
| `routes/api/internal/billing-projection.ts`::POST | route |
| `routes/api/internal/identity-projection.ts`::POST | route |
| `routes/api/internal/job-wake.ts`::POST | route |
| `routes/api/internal/prober.$method.ts`::POST | route |
| `routes/api/mcp.ts`::DELETE | route |
| `routes/api/mcp.ts`::GET | route |
| `routes/api/mcp.ts`::POST | route |
| `routes/api/portal/files.ts`::POST | route |
| `routes/api/portal/upload.ts`::POST | route |
| `routes/api/storage/$.ts`::GET | route |
| `routes/api/storage/$.ts`::OPTIONS | route |
| `routes/api/storage/$.ts`::PUT | route |
| `routes/api/track.ts`::OPTIONS | route |
| `routes/api/track.ts`::POST | route |
| `routes/api/upload/file.ts`::POST | route |
| `routes/api/upload/image.ts`::POST | route |
| `routes/api/user/avatar.$userId.ts`::GET | route |
| `routes/api/user/profile.ts`::DELETE | route |
| `routes/api/user/profile.ts`::GET | route |
| `routes/api/user/profile.ts`::PATCH | route |
| `routes/api/v1/admin/usage.ts`::GET | route |
| `routes/api/v1/apps/boards.ts`::OPTIONS | route |
| `routes/api/v1/apps/link.ts`::OPTIONS | route |
| `routes/api/v1/apps/linked.ts`::OPTIONS | route |
| `routes/api/v1/apps/posts.ts`::OPTIONS | route |
| `routes/api/v1/apps/search.ts`::OPTIONS | route |
| `routes/api/v1/apps/suggest.ts`::OPTIONS | route |
| `routes/api/v1/apps/unlink.ts`::OPTIONS | route |
| `routes/api/v1/docs.ts`::GET | route |
| `routes/api/v1/mentions/suggest.ts`::GET | route |
| `routes/api/v1/openapi.json.ts`::GET | route |
| `routes/api/v1/setup.ts`::POST | route |
| `routes/api/v1/status/badge[.]svg.ts`::GET | route |
| `routes/api/v1/status/components/$componentId.ts`::GET | route |
| `routes/api/v1/status/components/$componentId.ts`::PATCH | route |
| `routes/api/v1/status/components/index.ts`::GET | route |
| `routes/api/v1/status/components/index.ts`::POST | route |
| `routes/api/v1/status/downtimes/$downtimeId.dismiss.ts`::DELETE | route |
| `routes/api/v1/status/downtimes/$downtimeId.dismiss.ts`::POST | route |
| `routes/api/v1/status/downtimes/$downtimeId.past-incident.ts`::POST | route |
| `routes/api/v1/status/downtimes/$downtimeId.post.ts`::POST | route |
| `routes/api/v1/status/downtimes/$downtimeId.snooze.ts`::POST | route |
| `routes/api/v1/status/heartbeat/$token.ts`::GET | route |
| `routes/api/v1/status/heartbeat/$token.ts`::HEAD | route |
| `routes/api/v1/status/heartbeat/$token.ts`::POST | route |
| `routes/api/v1/status/inbound/$token.ts`::POST | route |
| `routes/api/v1/status/maintenance-windows/$windowId.ts`::DELETE | route |
| `routes/api/v1/status/maintenance-windows/$windowId.ts`::GET | route |
| `routes/api/v1/status/maintenance-windows/$windowId.ts`::PATCH | route |
| `routes/api/v1/status/maintenance-windows/index.ts`::GET | route |
| `routes/api/v1/status/maintenance-windows/index.ts`::POST | route |
| `routes/api/v1/status/monitor-ips.ts`::GET | route |
| `routes/api/v1/status/monitors/$monitorId.downtimes.ts`::GET | route |
| `routes/api/v1/status/monitors/$monitorId.ping-url.ts`::POST | route |
| `routes/api/v1/status/monitors/$monitorId.ts`::DELETE | route |
| `routes/api/v1/status/monitors/$monitorId.ts`::GET | route |
| `routes/api/v1/status/monitors/$monitorId.ts`::PATCH | route |
| `routes/api/v1/status/monitors/$monitorId.webhook-url.ts`::POST | route |
| `routes/api/v1/status/monitors/import.ts`::POST | route |
| `routes/api/v1/status/monitors/index.ts`::GET | route |
| `routes/api/v1/status/monitors/index.ts`::POST | route |
| `routes/api/v1/status/services/$serviceId.ts`::GET | route |
| `routes/api/v1/status/services/$serviceId.ts`::PATCH | route |
| `routes/api/v1/status/services/index.ts`::GET | route |
| `routes/api/v1/status/services/index.ts`::POST | route |
| `routes/api/v1/status/summary[.]json.ts`::GET | route |
| `routes/api/v1/users/$principalId.card.ts`::GET | route |
| `routes/api/widget-sso.ts`::GET | route |
| `routes/api/widget/config[.]json.ts`::GET | route |
| `routes/api/widget/device.ts`::POST | route |
| `routes/api/widget/files.ts`::POST | route |
| `routes/api/widget/identify.ts`::POST | route |
| `routes/api/widget/install-context.ts`::POST | route |
| `routes/api/widget/kb-ask.ts`::GET | route |
| `routes/api/widget/kb-ask.ts`::POST | route |
| `routes/api/widget/kb-search.ts`::GET | route |
| `routes/api/widget/sdk[.]js.ts`::GET | route |
| `routes/api/widget/search.ts`::GET | route |
| `routes/api/widget/session.ts`::GET | route |
| `routes/api/widget/upload.ts`::POST | route |
| `routes/apps.tsx`::setIframeHeaders | server-fn |
| `routes/auth.provider-link.ts`::GET | route |
| `routes/auth.section-handoff.ts`::GET | route |
| `routes/auth.section-sign-in.ts`::GET | route |
| `routes/auth.widget-handoff.tsx`::consumeWidgetHandoffFn | server-fn |
| `routes/changelog/feed.ts`::GET | route |
| `routes/changelog/rss.ts`::GET | route |
| `routes/changelog/rss[.]xml.ts`::GET | route |
| `routes/e2e.widget.ts`::GET | route |
| `routes/hc/sitemap[.]xml.ts`::GET | route |
| `routes/oauth/$integration/callback.ts`::GET | route |
| `routes/oauth/$integration/callback.ts`::POST | route |
| `routes/oauth/$integration/connect.ts`::GET | route |
| `routes/oauth/connector.callback.ts`::GET | route |
| `routes/oauth/connector.client-metadata[.]json.ts`::GET | route |
| `routes/oauth/consent_.start.ts`::GET | route |
| `routes/robots[.]txt.ts`::GET | route |
| `routes/sitemap[.]xml.ts`::GET | route |
| `routes/status/feed.ts`::GET | route |
| `routes/unsubscribe.tsx`::POST | route |
| `routes/widget.tsx`::getPortalSessionToken | server-fn |
| `routes/widget.tsx`::setIframeHeaders | server-fn |
