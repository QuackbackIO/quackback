# Integration settings

Open **Settings → Integrations**. Search for an app or an area such as **Status**. The directory lists installed apps first. Returning from an app keeps the search, category, position and keyboard focus.

[![Integrations directory](screens/directory-1440.webp)](screens/directory-1440.webp)

## Choose where updates go

Open a connected app and expand the relevant section. **Destination** sets the account, team, repository or channels when the provider has a choice. **Connection settings** contains the controls to pause or disconnect the app. Opening a section leaves its values alone.

For example, in Slack choose a product channel for new feedback and a separate support channel for inbox messages. Keep the board filter on the product channel. In **Status**, choose which public incident updates and internal monitor alerts to send. A team alert can contain information that visitors to the status page cannot see.

## Connect a post or ticket to work

From the feedback post or ticket, choose **Create or link**. For GitHub, Linear, Jira and Azure DevOps you can select a connected tracker, then create an item or search for an existing one. Check the destination before confirming. An existing reference can be removed without deleting the remote item. The Undo action is available for five seconds.

For example, link a request for downloadable invoices and the corresponding support ticket to the same GitHub issue. Each shows the remote reference and the details the provider has supplied.

## Decide which status changes apply

In the tracker's **Feedback** section, enable status sync and add a rule. For example, map **Closed** on GitHub to **Complete** on the **Bug Reports** board. Choose whether to notify voters. Other boards can have their own rules. Check the order when a specific board overlaps **Any board**.

Outbound changes go to **Sync history** for review. New rules start with voter notifications off. Existing inbound mappings retain their previous notification behaviour until edited. Ticket mappings are separate under **Support** when supported.

[![Board-specific status rule](screens/rules-1440.webp)](screens/rules-1440.webp)

## Bring customer context into the inbox

Under **Users**, choose a matching method and enable the fields to copy. Check the local destination of each field before saving. Saving enabled mappings starts a sync. Later imports run daily, on reconnect or via **Sync now** after the cooldown. Check **Sync history** for skipped or ambiguous matches.

| App        | Example                                                           | Desktop                              | Mobile                             |
| ---------- | ----------------------------------------------------------------- | ------------------------------------ | ---------------------------------- |
| Stripe     | Customer metadata for plan and monthly recurring revenue in cents | [1440](screens/stripe-1440.webp)     | [390](screens/stripe-390.webp)     |
| HubSpot    | Job title and industry                                            | [1440](screens/hubspot-1440.webp)    | [390](screens/hubspot-390.webp)    |
| Salesforce | Contact and account industry                                      | [1440](screens/salesforce-1440.webp) | [390](screens/salesforce-390.webp) |
| Intercom   | Contact and associated company plan                               | [1440](screens/intercom-1440.webp)   | [390](screens/intercom-390.webp)   |
| Zendesk    | End user tags and organisation ID                                 | [1440](screens/zendesk-1440.webp)    | [390](screens/zendesk-390.webp)    |
| Freshdesk  | Job title and company ID                                          | [1440](screens/freshdesk-1440.webp)  | [390](screens/freshdesk-390.webp)  |

Imports are read-only on the provider. Company ID matching expects the selected app's ID in the company's external ID. A person must also match by email and belong to that company. See the [provider guide](../../apps/web/src/integrations/README.md) for field names and matching details.

## Start feedback from a labelled issue

In **Linear** or **Jira**, choose the team or project first. In **Feedback**, switch on **Create posts from labelled issues**. Set the label, choose a board and save. Anyone who can add that label to an issue in the connected destination can cause its title and an excerpt to be shared with the board's audience. Choose a private board for private work.

For example, label an issue **Quackback** to send it to **Feature Requests**. When a creation or update arrives, the connection verifies the current issue and label. The integration authors a linked post. Retries use the same issue identity. Removing the label leaves the post and link intact. Disabling imports keeps independently enabled status sync running.

## More screen examples

These screenshots use a local demo workspace with sample data.

| Screen               | Desktop                             | Mobile                            |
| -------------------- | ----------------------------------- | --------------------------------- |
| Directory            | [1440](screens/directory-1440.webp) | [390](screens/directory-390.webp) |
| Status notifications | [1440](screens/areas-1440.webp)     | [390](screens/areas-390.webp)     |
| Status rule          | [1440](screens/rules-1440.webp)     | [390](screens/rules-390.webp)     |
| Linked GitHub issue  | [1440](screens/links-1440.webp)     | [390](screens/links-390.webp)     |
| Linear import        | [1440](screens/linear-1440.webp)    | [390](screens/linear-390.webp)    |
