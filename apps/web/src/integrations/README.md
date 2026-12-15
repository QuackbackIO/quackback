# Integrations

Each provider owns its protocol and presentation metadata in `src/integrations/<id>/`:

```
server/index.ts    # IntegrationDefinition and capability adapters
server/catalog.ts # gallery name, description, and settings path
server/           # OAuth, provider API calls, signature verification, tests
ui/               # connection actions and any provider-specific configuration
```

The shared framework in `lib/server/integrations/` owns authentication, encrypted
storage, durable operations, delivery classification, authorization, and recovery.
Shared settings components own connection health, destination selection, status
mapping, customer context controls, and sync history.

## Capability boundaries

| Capability                 | Provider responsibility                                                             | Shared behavior                                                                                   |
| -------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `hook`                     | Convert an event to a notification or created item; return a `DeliveryOutcome`      | Current-source loading, destination fencing, delivery evidence, retries and history               |
| `linkedItems`              | Declare that created items need lifecycle links                                     | Require remote identity, persist links, propose content/status/archive reviews                    |
| `destination`              | Declare account scope keys, safe label, and any required ownership check            | Hash scope and target, reject stale destinations, filter public labels                            |
| `destinations`             | List selectable containers using the supplied credentials                           | Authenticated picker and dependent selections                                                     |
| `inbound`                  | Verify requests, parse all relevant status changes, declare `automatic` or `review` | Persist authenticated receipts before parsing, worker enrichment, atomic fan-out to current links |
| `issues` / `externalLinks` | Parse, inspect, create, or search where supported                                   | Source authorization and verified link-existing recovery                                          |
| `context`                  | Read a customer by email and return a normalized card                               | On-demand lookup, shared authentication, failure isolation; no event mappings or write queue      |
| `readCustomerPage`         | Read one customer page and return the supported fields and next cursor              | Opt-in imports, local identity matching, attribute writes, page checkpoints and counts            |
| `userSync`                 | Normalize inbound attributes and outbound membership changes                        | Durable identify and membership operations                                                        |
| `appHooks`                 | Verify/acknowledge interactive requests and execute their queued work               | Shared ledger, with optional provider queue scheduling                                            |
| `oauth` / `refreshToken`   | Authorization protocol and token endpoint                                           | State/session checks, encrypted persistence, serialized refresh, cache invalidation               |

Providers implement only the capabilities they support. A context lookup does not
need a destination or hook. A notification does not need `linkedItems`. Catalog
capability badges derive from these declarations. Catalog descriptions and settings
copy must describe actual behavior too.

## Add a provider

1. Copy `_template/` into a provider folder. Rename its stable ID, catalog, and
   exported definition. IDs are persisted and used in webhook paths; use
   `snake_case` (`azure-devops` is the folder for ID `azure_devops`).
2. Keep only the needed capabilities and replace the fictional endpoints with
   the provider's documented API. The template is an executable example of
   linked-item creation, destinations, manual inbound review, and context. For a
   notification-only adapter, remove `linkedItems` and return a receipt identity
   if the API supplies one. For context-only adapters, retain just `context` and
   connection configuration.
3. Register the definition in `lib/server/integrations/index.ts` and the settings
   entry in `components/admin/settings/integrations/integration-settings-registry.tsx`.
   These are intentionally separate server and client boundaries. Do not import
   the server registry into client code or provider-reachable shared helpers.
4. Reuse `DestinationPicker`, `NotificationChannelRouter`, `StatusSyncConfig`, and
   `CustomerContextConfig`. Provider UI supplies options and connection forms;
   common history and recovery stay shared. Sync history is the current
   installation's list, shown only while that provider has an active destination.
5. Exercise the provider through the worker, not only its API wrapper. Extend
   `sync/__tests__/provider-contracts.db.test.ts` or use the same transactional
   fixture with mocked HTTP. Verify current content, account changes, remote
   identity, retry boundaries, and useful authorized history. Add protocol tests
   for signature verification, OAuth exchange, and refresh where applicable.
6. Run the integration, framework, and shared settings tests, typecheck, and a web
   build. Review affected settings at narrow and wide widths.

The template is excluded from the live registry (`available: false`). Its tests
register it only inside the test process and exercise delivery, link creation,
manual inbound review, scope fencing, and recovery without editing the worker or
history renderer. Folder, capability, and UI registry conformance tests catch
missing registration and incompatible capability combinations.

## Authentication and reads

Use `getIntegrationAuth(id)` when both credentials and account configuration are
needed, so they come from the same locked snapshot. `getValidAccessToken(id)` is
convenient for token-only callers. Providers must not persist refreshed tokens.
Platform credential reads reuse the refresh transaction's connection, including
on a one-connection pool; concurrent refreshes serialize on the installation.

`withIntegrationReadAuth(id, read)` retries a read once after an explicit 401 and
successful refresh. Never wrap a remote write with it. Refresh adapters may return
rotated refresh tokens, an expiry, and updated configuration. Omit expiry when the
provider uses session policy rather than a published lifetime. Trello declares a
fragment callback: a small same-origin browser handoff clears the fragment and
posts the token through the existing state, cookie, and session checks.

## Customer fields

Use `context` for an on-demand profile lookup. Add `readCustomerPage` when an
administrator can also opt into a scheduled import. A connection with no
enabled mappings makes no import requests. Existing lookups keep working.

1. Declare the allowed sources and their default destinations in
   [customer-fields.ts](../lib/shared/customer-fields.ts). Bind the provider
   and saved `config.fieldSync` to `CustomerContextConfig`. A mapping can use
   an existing attribute or create its preset definition with the external key
   `<provider>.<field>`. Only compatible sources can update built-in company
   columns.
2. Return `{ records, next }` from the adapter. Each record carries the
   customer's email, an optional company identifier, and field values keyed
   by source. Use [the shared GET transport](../lib/server/integrations/customer-page.ts)
   with a fixed or validated provider origin. Treat cursors as data and
   reconstruct the next URL on that origin.
3. Test the adapter and [its worker path](../lib/server/integrations/sync/__tests__/customer-fields.db.test.ts).
   Verify authorization, pagination, unsupported fields, skipped matches and
   recovery after a settings change.

| Provider   | Company ID source                                | Example mapping                             |
| ---------- | ------------------------------------------------ | ------------------------------------------- |
| Stripe     | Customer `metadata.company_id`                   | `metadata.mrr_cents` → company MRR in cents |
| HubSpot    | Contact `associatedcompanyid`                    | `jobtitle` → user `hubspot_job_title`       |
| Salesforce | Contact `AccountId`                              | `Account.Industry` → company industry       |
| Intercom   | Single associated company's `company_id` or `id` | `custom_attributes.plan` → company plan     |
| Zendesk    | End user's `organization_id`                     | `tags` → user `zendesk_tags`                |
| Freshdesk  | Contact `company_id`                             | `job_title` → user `freshdesk_job_title`    |

Stripe reads the metadata supplied by the connected account. It does not
calculate recurring revenue from invoices. Empty and invalid values leave
existing attributes unchanged.

Email matching requires one identified local person and uses the email
domain to find a company. Company ID matching compares the provider's ID
with the local company's `externalId`. A person must also match by email and
already belong to that company. A billing record without an email can update
a uniquely identified company only. Anonymous, ambiguous and conflicting
matches are skipped. Values are written locally with their provider recorded
in `_fieldSources`.

Saving, manually running and recovering an import require integration
management together with permission to manage people, view and manage user
attributes, and view and manage companies. The first enabled save and each
reconnect with enabled mappings start an import. The scheduler runs it daily.
Manual runs are limited to one start every five minutes. Changing mappings
during that interval invalidates outstanding pages and defers the next start
until the interval ends.

Each page commits its local changes and continuation together. The ledger
encrypts the cursor and run identifier. Sync history reports counts of
matched and skipped records per page. Customer field values stay out of
history and logs.

## Durable writes and inbound receipts

Producers enqueue a connection reference and encrypted intent through `sync/`.
The ordinary event queue no longer executes integration hooks. The worker loads
current credentials, configuration, and source eligibility before dispatch.
Operation identity includes source, installation, and provider-defined destination
scope. Atomic claims, leases, dispatch markers, and attempt evidence prevent a
failed local write or pruned job from authorizing duplicate remote creation.

Hooks return `succeeded`, `failed`, `auth_required`, `retry_wait`, or `uncertain`.
Use shared response/error classifiers and bounded `integrationFetch`. Retry only
confirmed rejections. `retryAfterMs` schedules work without blocking a worker.
`withSyncTransport` preserves partial-write and timeout evidence across requests;
SDK adapters must report intermediate writes with `recordDeliveryOutcome`.

Signed inbound bodies are encrypted and persisted before parsing or provider
lookups. Optional handshake handlers only acknowledge challenges; they never accept
events or save secrets. Registration adapters may return a signing secret issued
by the authenticated provider API (Asana), replacing the generated secret. Parsers return one result, a batch, or null for irrelevant events, and
throw on read failures so the worker can retry. Receipt completion, raw-body removal, and status
fan-out commit together. Review-mode events resolve current links and show the
source, remote item, and received status. Missing verified destination data may
support a review of an existing current link; it never authorizes automatic local
updates. Automatic updates additionally require destination and revision evidence.
An optional `parseAssigneeChange` reads the same receipt for an item's assignee
added or removed: in destinations that switch `assigneeSync` on, `sync/assignees.ts`
resolves the account through the connection's teammate matches
(`integration_user_mappings`) and queues one `assignee` operation per linked
ticket, which assigns as the integration's principal and is superseded by a newer
change to the same ticket.

Remote content, outbound status changes, and selected archive requests become
manual reviews. A provider must supply a verified conditional-write contract
before automatic remote edits can be enabled. Reading and then writing
unconditionally is insufficient. GitHub and Linear currently support read-only
`issues.inspect` for verified link-existing recovery.

One opt-in exception extends that rule deliberately. A provider may declare
`issues.update` with `writeContract: 'guarded'`: it reads the issue, writes
nothing when the issue changed on the platform since the baseline the link
records (`remote_state`, `remote_state_at`), and otherwise writes only what
differs. This is compare-then-write, not an atomic conditional write: a change
landing between the read and the write is not detected. So it runs only in a
destination that switches `applyAutomatically` on (off by default; see
`sync/issue-updates.ts`). The issue-update resolver routes
`ticket.status_changed`, `ticket.priority_changed`, `ticket.assigned` and
`ticket.updated` (a new title) to each active link; one `remote-update`
operation per event and link (`issue-status`, `-priority`, `-assignees`,
`-title`) reads the ticket when it runs and is superseded by a newer one for
the same issue. The destination's `pushStatusMappings` give each ticket status
an issue state, close reason and label (defaults from the status's category
and stage, `lib/shared/issue-push.ts`); only those status labels and
`priority:*` are ever removed. A refused write becomes the usual review in
Sync history, settling it re-baselines the link, and a successful one records
the issue's state and version on the link. With the option off, or on a
switched-off or receive-only destination, `sync/status.ts` keeps making status
review proposals. Changes the integration's own principal made, anything
applied by integration sync, and tickets paired with an inbox conversation are
never sent. GitHub implements it in `integrations/github/server/issue-update.ts`.

A provider with `linkedItems` and `issues.create` can also create an issue for a
ticket on its own: a destination's `ticket.created` / `ticket.assigned` mappings
(with `ticketTeamIds` / `ticketTypeIds` filters, see `ticket-issues.ts`) queue the
same create identity a teammate's "Create issue" uses, so a destination gets one
issue per ticket. Nothing is queued for a change the integration's own principal
made or a ticket opened before the opt-in, and the worker rechecks the current
ticket before sending. `issues.formatTicketIssue` renders the issue (GitHub adds
attachments, a footer, labels and a marker); without it the narrative is sent.

A provider with `issues.comments` mirrors a linked ticket's public replies onto
its issues, in destinations that switch `postRepliesAsComments` on (see
`sync/comments.ts`). The ticket-comment resolver routes `ticket.replied`,
`ticket.reply_updated`, `ticket.reply_deleted` and `ticket.attachment_added` /
`_removed` to each active ticket link; one `comment` operation per reply and link
posts the comment, with a hidden marker, and `message_external_links` records it.
Those comments are Quackback-authored, not remote content: the reply's edits and
file changes rewrite the comment, and deleting the reply deletes it, without a
review, as the inbox channel already does for its own comments. A comment already
deleted on the platform counts as deleted: a rewrite that finds it gone records
that, and the reply stays. Remote-authored
comments are never edited, and replies the integration's own principal wrote are
never sent back.

The other way, a destination's `commentVisibility` (`off` by default, `note` or
`reply`) brings comments on a linked issue into its tickets (see
`sync/inbound-comments.ts`). `inbound.parseCommentChange` reads the comment from
the signed receipt, and the receipt's worker queues one `comment-import`
(`-update`, `-delete`) operation per linked ticket, which writes, edits or removes
an internal note or a public reply as the integration's service principal. The
connection's own comments and any body carrying a `<!-- quackback:` marker are
skipped (a marker naming one of our replies only restores its record), tickets
paired with the provider's inbox conversation are left to the channel, and
`message_external_links` (`inbound`) keeps a redelivery from bringing a comment in
twice. A ticket's "Sync" action (`ticket-sync.ts`) queues the same operations for
replies and comments live sync missed since the link was made: there is no bulk
backfill, since the ledger only moves forward. One of our own comments deleted on
the platform marks its record deleted (the reply stays, and stops following it).

An issue that names a ticket as its own (`inbound.parseTicketReference`: the
ticket-issue marker for this connection, or a link to the ticket in Quackback) but
is linked to no ticket in its destination is never linked on the delivery's
say-so. It becomes one `relink` item in Sync history (see
`sync/ticket-recovery.ts`), offering the verified **Link existing** recovery and
**Cancel**, once per ticket, issue and destination however busy the issue is.

Integration-only resync visits every active link without re-emitting `post.created`
to unrelated sinks. Canonical rich text is converted with `contentJsonToMarkdown`;
`buildIntegrationPostContent` keeps absolute media URLs and complete attachments
around truncation. A provider may supply `formatReviewContent` for its Markdown
conventions.

Read delivery health with `readSyncHealth`; the ledger owns delivery identity and
external-link tables own associations. There is no legacy replay path or second
binding table. See [Integration sync safety](../../../../docs/integration-sync-safety.md)
for retention, the forward-only start boundary, and offline replacement/rollback.
