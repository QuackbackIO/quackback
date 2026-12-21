# Quackback CLI

Review feedback and documentation exports on your own computer. This is a **private preview** for Node.js 22.13 or newer. The executable is `quackback`. It has no telemetry or automatic update step.

## Try it without an account

From a Quackback checkout with Bun dependencies installed, run these commands at the repository root.

```sh
bun run cli commands --search "move my docs"
bun run cli guide import mintlify
bun run cli import inspect packages/cli/examples/feedback --human
bun run cli import inspect packages/cli/examples/docs --json
```

The first example export has two posts with 34 historical votes. The documentation example has two linked articles in `docs.json` order. Inspection reads local files and does not call Quackback or any provider.

## Inspect your export

Run `bun run cli import sources` for the full list. Each source distinguishes a local reader, a container or an export guide. Use `--from` to specify a format when detection is ambiguous. The report includes row or article counts, proposed field mappings, examples of issues, excluded data and readiness. A readable export can still need mapping or contain unsupported data.

For example, `bun run cli import inspect ./export --write-map ./mapping.json` creates a new mapping file. Edit it and repeat inspection with `--map ./mapping.json`. Keep mapping and report files private. Piped output defaults to JSON. Use `--human` to request readable text.

In this checkout, use `bun run cli` wherever these examples use `quackback`.

## Choose Cloud or self-hosting

The same open-source package works with both. Interactive login offers Cloud first and waits for you to choose. It never selects a workspace from a hostname, an email address or a missing configuration.

```sh
quackback auth login --profile team
quackback auth login --cloud --new-workspace --profile launch
quackback auth login --url https://feedback.example.org --browser --profile support
```

Choose one of these paths.

- **Existing Cloud workspace.** Choose Cloud, open your workspace in the dashboard and paste its URL at the terminal. If you already know the URL, enter it directly. Use `--cloud` to start at the Cloud workspace chooser.
- **New Cloud workspace.** Use `--cloud --new-workspace` to open the creation screen. Complete setup and paste the new workspace address. The dashboard handles your Cloud account. The terminal asks the selected workspace for a personal key.
- **Self-hosted workspace.** Choose self-hosted in the prompt, or use `--url` directly. With `--browser`, the terminal opens the personal API key page on this installation. Without it, the terminal prompts for your existing key. No Cloud account, sign-in service or network request to Cloud is needed.

For browser login, check the origin and hosting mode, then confirm. Sign in on the workspace, enter the code from your own terminal, choose scopes and expiry, and approve. The code expires after five minutes. The CLI checks the resulting personal key against the workspace ID and saves it in Linux Secret Service. Use `--manual` to copy links to another browser. For a direct URL, combine it with `--browser`. The code stays out of the URL.

Before collection, Ctrl+C stops polling. The server only issues a key when the terminal collects approval. If the connection fails during collection or saving, check your personal API keys and revoke any unused key before trying again. Logging out of the CLI removes the local profile. Revoke a key in the workspace to disable it everywhere.

Browser approval requires this workspace server revision and a working credential store. Use the process credential pair below for headless environments, agents or machines without Linux Secret Service. A workspace may disable personal key creation. The browser flow uses the personal API key policy and never uses an MCP grant.

### Starting from an export

```sh
quackback import inspect ./posts.csv --destinations
quackback import inspect ./docs --destinations --no-input --json
```

The suggestions are optional commands. Local inspection can run before login. It sends no files, selects no profile and opens no browser. A separate transfer plan may upload selected material. Website discovery requires its own network access. In scripts, read `meta.destinations` and `meta.uploaded` when you request suggestions.

## Connect to one workspace

Use a personal key from `/settings/api-keys` if enabled. An administrator can create a scoped workspace key under `/admin/settings/developers` for CI. Use the smallest grants needed for the job.

- **Process credentials** work without a keychain. Supply `QUACKBACK_URL` and `QUACKBACK_API_KEY` together through your environment or secret manager. The URL is the workspace origin, for example `https://feedback.example.com`. Omit `/api/v1`. The only HTTP exceptions are `localhost`, `127.0.0.1` and `[::1]` for development.
- **Named profiles** use Linux Secret Service via `/usr/bin/secret-tool`. A direct key prompt hides your input. For scripted login, pass `--with-token` and pipe exactly one key on stdin. Keys are never accepted as flags. If the credential store is unavailable, use the process pair. There is no plaintext fallback.
- **Selection** uses `--profile`, then `QUACKBACK_PROFILE`, then the active profile. Unset both process credentials before using a profile. The client rejects a partial pair, conflicting sources, redirects and profile retargeting. For another host, log into a new profile.
- **Local state** lives in `$XDG_CONFIG_HOME/quackback` or `~/.config/quackback`. Profile metadata and undo references are private files. `auth list` uses the name and hosting mode saved at login. A legacy profile may show unknown hosting. Run `auth status` for the current workspace. Logout removes local access. Revoke the actual key in Quackback if needed.

```sh
quackback doctor --url https://feedback.example.com
quackback auth login --url https://feedback.example.com --profile work
quackback auth status --profile work
quackback auth list
quackback auth switch work
quackback doctor --json
```

`doctor --url` checks only the public API, with no key or profile selected. `auth status` checks the selected credential. A compatible server supplies a workspace ID, the effective actor, key kind, scopes and capabilities at `GET /api/v1/me`. Older servers can return HTTP 404 or 406 for this endpoint. In that case, `doctor` and `auth status` report `configured` with `meta.verified: false`. Use process credentials for compatible reads. Profiles and changes require verified identity. A saved profile checks its workspace ID before each read command, including when an existing host starts serving a different workspace.

Use `doctor` with a profile or process credential pair to see browser policy, available imports, workspace export authority, billing access and unavailable plan features. A public `doctor --url` check reads the API specification and login compatibility without authenticating. Older installations may support a scoped key but lack browser approval. If a credential is rejected, use the workspace's API key settings to check whether it was revoked or expired.

### Setting up a self-hosted workspace

For an unclaimed **self-hosted** installation, inspect the proposed first administrator offline with the following command.

```sh
quackback workspace setup --url https://feedback.example.org \
  --workspace-name Acme --admin-name "Parker Lee" --admin-email parker@example.org \
  --out owner.key --dry-run
```

Removing `--dry-run` starts setup with the operator token. A public discovery request checks whether this origin offers operator setup before sending the token. A legacy 404 or 406 on discovery falls back to the selected server’s setup endpoint. The server enforces the one-time claim. Cloud setup stays in the dashboard. The CLI asks for it privately or reads it from stdin with `--with-token`. Setup can promote an existing verified account and sign out its sessions. Protect the owner workspace key in `owner.key`, replace it with a narrowly scoped key and revoke the setup key after provisioning.

## Find and read records

```sh
quackback commands --search "top feature requests" --json
quackback boards list
quackback posts list --sort votes --limit 3 --fields id,title,voteCount --json
quackback posts list --search "single sign-on" --from 2025-01-01 --all --max-pages 5
quackback posts get "$POST_ID" --fields title,content
quackback tickets list --limit 10 --all --max-pages 5
quackback tickets messages "$TICKET_ID" --all --max-pages 5
quackback articles list --search "getting started"
quackback articles get "$ARTICLE_ID" --locale fr --fields title,locale,requestedLocale,fallback
quackback changelog list --published true
quackback api list --search tickets
quackback api describe POST /posts
quackback api get /roadmaps --dry-run
```

`commands <group> <action> --json` describes the arguments, flags, scope, permissions, fields and effects offline. Use full prefixed IDs as returned by the API. `--fields` selects record fields only. Human lists adapt to terminal width and may shorten long text with an ellipsis. Use `--json` for exact values. `api list` and `api describe` inspect the reviewed API catalogue offline. Generic `api get`, `post`, `patch`, `put` and `delete` calls use only listed methods and paths. Pass a resource path without `/api/v1`. Their `--dry-run` validates the request locally. Dedicated operations such as billing changes require the named command and its review flow.

## Review a setting or publish a release

```sh
quackback settings list
quackback settings get messenger
quackback settings describe messenger
quackback settings plan messenger --file welcome.json --out change.json
quackback settings apply change.json
quackback settings undo "$RECEIPT_ID"
```

For this example, put `{"welcomeMessage":"How can we help?"}` in `welcome.json`. Use `settings describe <area>` offline to inspect the patch schema and access requirements for `branding`, `portal`, `messenger`, `modules`, `office_hours`, `routing`, `email_ack`, `auto_close`, `close_spam`, `default_sla`, `status`, `changelog`, `help_center` or `languages`. The server previews the patch. The private file contains the old and new text and revision. Apply repeats the preview and uses the reviewed revision. If the value changed, make a fresh plan. A no-op makes no write. An undoable receipt can be reversed with its saved local reference while the server still allows it.

If a settings write exits 12, run `quackback settings get messenger` in the same workspace and compare the value with the reviewed change. A lost response can leave the change in place without a local undo reference.

```sh
quackback changelog publish --key acme/product@v2.0.0 \
  --title "Product 2.0" --file notes.md
```

**This publishes immediately after confirmation and may notify subscribers.** Use static Markdown without images, up to 200,000 characters within a 1 MiB request. Each workspace reserves the release key. The exact same title and file bytes recover the original receipt. A changed payload conflicts. Keep the key and original inputs when resolving an uncertain response.

## Edit a workflow or change one inbox address

Use `workflows get` to review the current version. Copy the `updatedAt` and `status` fields together when you save, pause or restore a workflow. The example uses jq to keep those fields from the same read. Set WORKFLOW_ID to an ID from `workflows list`.

```sh
revision=$(quackback workflows get "$WORKFLOW_ID" --json | jq -ce '.data | {updatedAt, status} | select(.updatedAt and .status)') &&
  quackback workflows update "$WORKFLOW_ID" --name "Mail triage" --revision "$revision" --dry-run
```

Review the preview before removing `--dry-run`. The same `--revision` works on `workflows status` and `workflows restore`. To use `--data @restore.json`, put both fields inside a `revision` object. If the server reports a conflict, read the latest version before deciding whether to proceed. A restore keeps the current lifecycle status. Omitting the revision skips this check.

List the inbox addresses before editing one. These examples are independent previews.

```sh
quackback email configuration --json | jq '.data.forwardingAddresses'
quackback email set-forwarding --target sales@example.test --add true --dry-run
quackback email set-forwarding --target help@example.test --previous support@example.test --dry-run
quackback email clear-forwarding --address sales@example.test --dry-run
```

The first address remains the default. Removing it promotes the next one. Omitting `--address` from `clear-forwarding` removes the first address. Omitting both `--add` and `--previous` replaces the first address or creates it if the list is empty. These older forms can change a different address if the list changes. The CLI checks the chosen server and key for `workflowRevisions` or `inboundAddresses` before sending a change that uses these new fields.

## Review a Cloud subscription change

This workflow requires a compatible Quackback Cloud server and a personal key created by a teammate with `billing.manage`. Explicitly grant `read:billing` to inspect plans and usage. Grant `write:billing` only when charging a payment method or changing a subscription is intended. It includes billing reads. Legacy full-access keys, workspace keys, OAuth and MCP sessions cannot make this change.

```sh
quackback billing status
quackback billing plans
quackback billing usage
quackback billing invoices
quackback billing upgrade business --period monthly --out review.json
```

The last command saves a private review for ten minutes. `--dry-run` also creates a server review. Neither applies the change. Check the workspace, price, billing cycle, add-ons and effective date. The payment provider calculates final charges, taxes, credits and proration. A plan change in an interactive terminal without `--out` or `--dry-run` can proceed directly to confirmation.

**Applying an approved change can charge the saved payment method.** Keep the same workspace and key. In non-interactive jobs, use `billing apply review.json --yes` only after separate approval.

```sh
quackback billing apply review.json
quackback billing review "$REVIEW_ID"
quackback billing status
```

Use the review ID from the first response. If checkout or a billing portal is required, open the private file named in `data.linkFile` and delete it when finished. `--show-url` exposes the sensitive link in the output. A replay does not reissue it. If a request is interrupted, inspect the review and the current subscription before taking any further action. Reviews and outcomes are available for one day.

## Export a workspace

```sh
quackback access explain exports workspace
quackback exports workspace --out workspace.zip
quackback import inspect workspace.zip --from quackback
```

A full export requires an explicit personal export grant and the underlying data permissions. The archive may contain private data. Keep it out of shared logs, source control and public directories. Local inspection checks the manifest counts and, when the columns are present, looks for missing posts, parent comments and original changelog entries. A deletion or a change during export can leave a link unresolved. Review the flagged rows in the original files. Warnings preserve the counts and exit successfully. Inspection cannot restore a workspace.
