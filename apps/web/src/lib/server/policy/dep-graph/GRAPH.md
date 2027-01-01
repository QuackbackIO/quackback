# Dependency graph (generated, do not edit by hand)

Regenerate with `bunx vitest run apps/web/src/lib/server/policy/dep-graph -u`.
A diff here means a dependency edge or cycle was added or removed. Review it as an architecture change, then commit the regenerated file.

Edges come from static analysis of import / export-from / string-literal dynamic-import specifiers. Type-only imports count. Self-edges are omitted.

## 1. Workspace packages

Nodes (7): apps/web, packages/cli, packages/db, packages/email, packages/ids, packages/logger, packages/widget

| From | To | Evidence |
| --- | --- | --- |
| apps/web | packages/db | declared + imported |
| apps/web | packages/email | declared + imported |
| apps/web | packages/ids | declared + imported |
| apps/web | packages/logger | declared + imported |
| packages/db | packages/ids | declared + imported |
| packages/db | packages/logger | declared + imported |
| packages/email | packages/logger | declared + imported |

Hard rule (test-enforced, not just snapshotted): no package imports app code.

## 2. apps/web/src buckets

Top-level directories of src, with lib split one level deeper; root-level files form `(root)`. The components -> lib/server edge is the TanStack Start server-function pattern, recorded as reality.

Nodes (12): (root), components, integrations, lib/build, lib/client, lib/server, lib/shared, locales, routes, styles, test, types
Edges (31):

- (root) -> components
- (root) -> lib/client
- (root) -> lib/server
- (root) -> lib/shared
- components -> integrations
- components -> lib/client
- components -> lib/server
- components -> lib/shared
- components -> routes
- integrations -> components
- integrations -> lib/client
- integrations -> lib/server
- integrations -> lib/shared
- lib/client -> lib/server
- lib/client -> lib/shared
- lib/server -> integrations
- lib/server -> lib/client
- lib/server -> lib/shared
- lib/shared -> integrations
- lib/shared -> lib/server
- lib/shared -> locales
- lib/shared -> styles
- locales -> lib/shared
- routes -> (root)
- routes -> components
- routes -> integrations
- routes -> lib/client
- routes -> lib/server
- routes -> lib/shared
- routes -> styles
- test -> lib/client

## 3. Server domains (lib/server/domains)

Nodes (57): activity, admin-overview, ai, analytics, api, api-keys, assistant, attribute-definitions, billing, boards, brand-import, changelog, channel-accounts, channels, comments, companies, company-attributes, conversation, conversation-attributes, conversation-views, domain-proof, embeddings, export, files, help-center, import, inbox, macros, merge-suggestions, moderation, notifications, office-hours, onboarding, plan-limits, platform-credentials, post-tags, post-views, posts, principals, push-devices, roadmaps, roles, segments, sentiment, settings, settings-registry, sla, status, statuses, subscriptions, summary, teams, tickets, user-attributes, users, webhooks, workflows
Edges (277):

- activity -> principals
- admin-overview -> changelog
- ai -> settings
- analytics -> api
- analytics -> assistant
- analytics -> principals
- analytics -> settings
- analytics -> sla
- analytics -> workflows
- api -> activity
- api -> analytics
- api -> api-keys
- api -> assistant
- api -> attribute-definitions
- api -> boards
- api -> changelog
- api -> channel-accounts
- api -> comments
- api -> companies
- api -> company-attributes
- api -> conversation
- api -> conversation-attributes
- api -> conversation-views
- api -> domain-proof
- api -> export
- api -> help-center
- api -> inbox
- api -> notifications
- api -> onboarding
- api -> plan-limits
- api -> platform-credentials
- api -> post-views
- api -> posts
- api -> principals
- api -> roadmaps
- api -> roles
- api -> segments
- api -> settings
- api -> sla
- api -> status
- api -> subscriptions
- api -> teams
- api -> tickets
- api -> user-attributes
- api -> users
- api -> webhooks
- api -> workflows
- api-keys -> api
- api-keys -> plan-limits
- api-keys -> principals
- api-keys -> roles
- api-keys -> settings
- assistant -> ai
- assistant -> api
- assistant -> api-keys
- assistant -> boards
- assistant -> changelog
- assistant -> conversation
- assistant -> conversation-attributes
- assistant -> embeddings
- assistant -> files
- assistant -> help-center
- assistant -> plan-limits
- assistant -> post-tags
- assistant -> posts
- assistant -> principals
- assistant -> settings
- assistant -> status
- assistant -> statuses
- assistant -> tickets
- assistant -> workflows
- billing -> ai
- billing -> api
- billing -> channel-accounts
- billing -> plan-limits
- billing -> principals
- billing -> settings
- billing -> status
- boards -> plan-limits
- boards -> posts
- boards -> segments
- boards -> settings
- brand-import -> settings
- changelog -> ai
- changelog -> api
- changelog -> embeddings
- changelog -> files
- changelog -> plan-limits
- changelog -> settings
- channel-accounts -> conversation
- channel-accounts -> domain-proof
- channel-accounts -> notifications
- channel-accounts -> plan-limits
- channel-accounts -> settings
- channel-accounts -> subscriptions
- channels -> conversation
- comments -> activity
- comments -> files
- comments -> plan-limits
- comments -> posts
- comments -> principals
- comments -> settings
- comments -> subscriptions
- companies -> principals
- companies -> segments
- company-attributes -> attribute-definitions
- conversation -> ai
- conversation -> assistant
- conversation -> changelog
- conversation -> channel-accounts
- conversation -> channels
- conversation -> comments
- conversation -> conversation-attributes
- conversation -> files
- conversation -> notifications
- conversation -> onboarding
- conversation -> posts
- conversation -> principals
- conversation -> settings
- conversation -> sla
- conversation -> subscriptions
- conversation -> teams
- conversation -> tickets
- conversation -> workflows
- conversation-attributes -> ai
- conversation-attributes -> assistant
- conversation-attributes -> conversation
- conversation-attributes -> settings
- conversation-attributes -> tickets
- conversation-attributes -> workflows
- conversation-views -> workflows
- domain-proof -> channel-accounts
- domain-proof -> plan-limits
- domain-proof -> settings
- embeddings -> ai
- embeddings -> merge-suggestions
- export -> companies
- export -> conversation
- export -> users
- files -> api
- files -> posts
- files -> principals
- files -> settings
- help-center -> ai
- help-center -> api
- help-center -> changelog
- help-center -> files
- help-center -> plan-limits
- help-center -> principals
- help-center -> settings
- import -> api
- import -> brand-import
- import -> plan-limits
- import -> posts
- import -> principals
- import -> settings
- inbox -> conversation
- inbox -> tickets
- macros -> conversation
- macros -> settings
- macros -> workflows
- merge-suggestions -> ai
- merge-suggestions -> posts
- merge-suggestions -> settings
- moderation -> comments
- moderation -> posts
- notifications -> changelog
- onboarding -> api
- onboarding -> api-keys
- onboarding -> assistant
- onboarding -> channel-accounts
- onboarding -> conversation
- onboarding -> help-center
- onboarding -> posts
- onboarding -> principals
- onboarding -> settings
- onboarding -> status
- onboarding -> statuses
- onboarding -> users
- plan-limits -> ai
- plan-limits -> billing
- plan-limits -> channel-accounts
- plan-limits -> platform-credentials
- plan-limits -> principals
- plan-limits -> settings
- posts -> activity
- posts -> ai
- posts -> assistant
- posts -> changelog
- posts -> comments
- posts -> embeddings
- posts -> files
- posts -> merge-suggestions
- posts -> onboarding
- posts -> plan-limits
- posts -> principals
- posts -> settings
- posts -> subscriptions
- principals -> onboarding
- principals -> plan-limits
- principals -> posts
- principals -> roles
- principals -> segments
- principals -> settings
- principals -> teams
- principals -> users
- roadmaps -> posts
- roles -> plan-limits
- roles -> settings
- segments -> boards
- sentiment -> ai
- sentiment -> settings
- settings -> ai
- settings -> channel-accounts
- settings -> domain-proof
- settings -> help-center
- settings -> plan-limits
- settings -> platform-credentials
- settings -> posts
- settings -> roles
- settings -> sla
- settings-registry -> api
- settings-registry -> assistant
- settings-registry -> settings
- sla -> conversation
- sla -> office-hours
- sla -> settings
- sla -> workflows
- status -> api
- status -> channel-accounts
- status -> conversation
- status -> plan-limits
- status -> principals
- status -> segments
- status -> settings
- subscriptions -> changelog
- subscriptions -> posts
- subscriptions -> status
- summary -> ai
- summary -> settings
- tickets -> api-keys
- tickets -> conversation
- tickets -> conversation-attributes
- tickets -> files
- tickets -> notifications
- tickets -> plan-limits
- tickets -> posts
- tickets -> principals
- tickets -> settings
- tickets -> sla
- tickets -> subscriptions
- tickets -> teams
- tickets -> workflows
- user-attributes -> attribute-definitions
- users -> posts
- users -> principals
- users -> roles
- users -> segments
- webhooks -> plan-limits
- webhooks -> settings
- workflows -> ai
- workflows -> assistant
- workflows -> channel-accounts
- workflows -> conversation
- workflows -> conversation-attributes
- workflows -> inbox
- workflows -> notifications
- workflows -> office-hours
- workflows -> plan-limits
- workflows -> principals
- workflows -> segments
- workflows -> settings
- workflows -> sla
- workflows -> status
- workflows -> subscriptions
- workflows -> tickets
- workflows -> users
- workflows -> webhooks

### Cycles

Strongly connected components with more than one domain. A new entry here is a new cycle and needs an explicit decision.

- activity <-> ai <-> analytics <-> api <-> api-keys <-> assistant <-> billing <-> boards <-> changelog <-> channel-accounts <-> channels <-> comments <-> companies <-> conversation <-> conversation-attributes <-> conversation-views <-> domain-proof <-> embeddings <-> export <-> files <-> help-center <-> inbox <-> merge-suggestions <-> notifications <-> onboarding <-> plan-limits <-> posts <-> principals <-> roadmaps <-> roles <-> segments <-> settings <-> sla <-> status <-> subscriptions <-> tickets <-> users <-> webhooks <-> workflows
