# Local CLI workspace tests

Run the packaged `quackback` executable against a production build of the API. Each scenario gets a new PostgreSQL database, its own server on loopback, generated keys, a temporary home and synthetic data. The `profiles` scenario starts a second workspace at the same time.

## Browser approval and hosting

The login exercise uses Linux `script`, `secret-tool`, a disposable D-Bus session, the installed package, a built workspace application and Playwright browsers. It needs an **isolated loopback Mailpit** with SMTP and HTTP ports above 1024, no forwarding, and the test database configuration below. Set `QB_CLI_SMTP_PORT` and `QB_CLI_MAILPIT_PORT` to those dedicated ports. Do not point the exercise at a shared mailbox.

```sh
bun --no-env-file run cli:pack
node apps/web/scripts/cli-qa/login.mjs --engine chromium --journey wizard --lifecycle --reassign --width 320 --report /tmp/qb-wizard.json
node apps/web/scripts/cli-qa/login.mjs --engine firefox --journey direct --lifecycle --stalePolicy --report /tmp/qb-policy.json
node apps/web/scripts/cli-qa/login.mjs --engine webkit --journey new --mode cloud --launcher --report /tmp/qb-create.json
node apps/web/scripts/cli-qa/login.mjs --engine chromium --journey direct --locale ar --width 320 --report /tmp/qb-locale.json
node apps/web/scripts/cli-qa/profile-hosting.mjs --report /tmp/qb-profiles.json
```

Use fresh private paths for each report. The default mode runs both a self-hosted fixture and a Cloud-mode fixture with a local subscription projection. The wizard uses a signed-out browser and the real email dialog. The direct journey uses the local email sign-in API before browser approval. The new-workspace journey checks the printed Cloud creation link and provides a newly seeded local workspace. No customer workspace, external dashboard or provider is contacted.

Use `--locale` with the direct journey and a supported catalogue name such as `fr`, `ar` or `pt-br`. This verifies the translated code label, warning, approval and confirmation, checks that the code reads left to right and exercises a real scoped approval on the local fixture. Run lifecycle scenarios separately.

The default journey asks the CLI to print its browser links with `--manual`. Add `--launcher` to check the automatic path. The test records only fixed labels for browser launches, verifies the destination and launch settings, and uses Playwright for workspace pages. It never starts a desktop browser or provisions a live Cloud account.

The lifecycle option checks key revocation, declining a request, Ctrl+C, expiry, concurrent collection, effective personal-key policy and signing out before collection. By default it changes the policy through the packed CLI. With `--stalePolicy`, it deliberately leaves the old policy in the settings cache of the temporary database. The CLI preload accepts only the selected loopback origin and writes fixed request labels. Browser traffic to other origins is blocked and fails the check. No key, sign-in code or URL is included in a successful report. Remove the disposable mailbox after the run.

With `--lifecycle --reassign`, the exercise removes the approving teammate from the team before collection. In Cloud mode, it also removes billing permission after a separate approval. Both changes happen in the temporary workspace and are reversed in the test. No personal key should be issued in either case. Use `--width` to check that the browser approval controls fit a narrow or wide viewport.

The separate profile exercise uses the same isolated Secret Service for two live local workspaces. It checks token input, the saved workspace labels, explicit profile selection, environment precedence, local inspection, switching, and logout. It requires no browser or mailbox. The request log limits each invocation to its expected workspace and verifies that local commands made no requests.

## Start here

Run these from the repository root. Listing scenarios and reading help require no database.

```sh
bun run cli:test:workspaces --list
bun run cli:test:workspaces --help
```

Install the workspace dependencies, then build the widget and web app. The test runner uses `apps/web/.output/server/index.mjs` by default. Set `CLI_QA_SERVER` to an absolute path to use a build in a separate checkout. Rebuild the server after changes to the API.

```sh
bun install --frozen-lockfile
bun run --filter @quackback/widget build
SKIP_ENV_VALIDATION=true bun --no-env-file run build
```

Use Node 22.13 or newer, npm, the repository's Bun version and a disposable local PostgreSQL installation with the Quackback extensions. The account needs permission to create databases and install the required extensions. With `TEST_DATABASE_URL` already set, run any of the following.

```sh
bun --no-env-file run cli:test:workspaces blank mixed
bun --no-env-file run cli:test:workspaces --packed filters tickets resume
bun --no-env-file run cli:test:workspaces --report /tmp/cli-workspaces.json
```

The default builds and verifies the CLI tarball, checks its SHA-256 and installs it offline with scripts disabled. `--packed` reuses the existing verified tarball in `packages/cli/out`. Use a fresh report filename each time. Omit the scenario names to run the full matrix. Allow several minutes.

## Check the package without a workspace

Run these from the repository root after installing dependencies. No database, remote content or credentials are needed. The runners use a temporary home, verify the package digest, install it offline and remove the installation and generated data after the run. Omit `--report` to keep only the terminal summary.

```sh
qa=apps/web/scripts/cli-qa
results="$(mktemp -d)"
bun --no-env-file run cli:pack
python3 "$qa/first-run.py" --report "$results/first-run.json"
node "$qa/parity.mjs" --report "$results/parity.json"
python3 "$qa/tabular.py" --report "$results/formats.json"
```

- `first-run.py` rehearses the packaged README in a fresh Linux home and npm prefix. It installs and uninstalls the command, checks help and inspection at 40, 80 and 120 columns, runs the shell pipeline and checks errors and file permissions. It needs Python 3.11+, npm, Bash, jq, coreutils and util-linux `script`. Repeat `--node /absolute/path/to/node` to test multiple installations in one run.
- `parity.mjs` compares the installed CLI with the source entry point running under Bun. Its 249 cases check standard output, errors, exit codes, reports and mapping files. They use the packaged examples, 89 guides, the 23 export folders, ZIPs, a Unicode working directory and five time zones. The `archives` workspace scenario handles the remaining local reader with a real Quackback export.
- `tabular.py` uses the Python 3.11+ standard library to generate 54 variations and 307,989 input records. The writer varies quoting, line endings, delimiters, the byte order mark and JSON framing. It checks expected row counts, visibility decisions and historical vote totals, including 100,000 records each in JSON, JSON Lines and NDJSON.
- To exercise `parity.mjs` and `tabular.py` with a second runtime on the same host, add `--client /absolute/path/to/node-wrapper` and use new report names. The wrapper contract is described below. The file writers and Bun comparison stay on the host. Unix permission checks apply to Unix clients.

## Reproduce a seeded stress run

The runners in `stress/` generate all input locally. You can repeat a failure with the same scenario, start seed and one round. A seed fixes the data and requested steps. Concurrent outcomes, database IDs and timing can vary.

Run the generators directly against the source tree with no workspace. `formats` compares import selections with the generated records, including invalid variants. `commands` exercises the parser, request builder and omitted inputs without sending requests. `markdown` checks the stored document against the editor schema before exporting it.

```sh
qa=apps/web/scripts/cli-qa
results="$(mktemp -d)"
bun --no-env-file "$qa/stress/commands.mjs" --start 101 --rounds 48 --report "$results/commands.json"
# Optional. Pack once, then compare the same inputs with a new installed process per call.
bun --no-env-file run cli:pack
bun --no-env-file "$qa/stress/commands.mjs" --packed --start 4141 --rounds 3 --report "$results/installed.json"
bun --no-env-file "$qa/stress/formats.mjs" --rounds 5000 --report "$results/formats.json"
bun --no-env-file "$qa/stress/markdown.mjs" --start 1001 --rounds 12000 --report "$results/markdown.json"
```

To repeat the short CI check, run `bun --no-env-file apps/web/scripts/cli-qa/stress/formats.mjs --rounds 26`. It checks seven table formats with valid and invalid rows, both in plain files and in ZIP archives. It needs no workspace.

With `--packed`, the command generator installs the verified archive offline, then uses the Node executable on `PATH` to run the same arguments in a new process with no configured workspace. It compares the full JSON results of dry runs and the error code, message and exit of rejected input. The report records an argument digest after replacing the random temporary directory. Use a separate output file per runtime. One round launches more than a thousand processes.

For the end-to-end workflows, build the application and run `bun --no-env-file run cli:pack` first. Point `TEST_DATABASE_URL` at a disposable local database as described below. Every workflow uses the installed tarball and a fresh workspace. `profiles` uses four workspaces and a temporary Linux keyring. Email, storage, billing, model and provider fixtures stay local. No subscription is purchased. Each workspace releases its temporary home after its scenario. The packed installation, shared HTTP counters and root directory last until the runner exits. Set `TMPDIR` to a local directory with enough space and free inodes for the largest individual fixture. Check `df -h` and `df -i` if a run reports `ENOSPC`.

```sh
node "$qa/stress/run.mjs" --list
node "$qa/stress/run.mjs" --start 11 --rounds 1 draft
node "$qa/stress/run.mjs" --rounds 24 --observe-routes --report "$results/workflows.json"
node "$qa/stress/run.mjs" --rounds 18 overlap drafteditions --observe-routes --report "$results/concurrent.json"
node "$qa/stress/run.mjs" --rounds 12 profiles --report "$results/switches.json"
node "$qa/stress/run.mjs" --rounds 12 paired --observe-routes --report "$results/paired.json"
node "$qa/stress/run.mjs" --rounds 3 --observe-routes --report "$results/lifecycle.json" \
  aliases customers columns moderation statusaliases apps webhookedit ratings locales releasecopy \
  monitorfiles monitorlinks mailprefs upload documents webhooks outage history planlimits boardcap page maildomains
node "$qa/stress/run.mjs" --rounds 4 --observe-routes --report "$results/models.json" \
  attributes greetings articleai releaseai provider section catalog consent
```

The default runs batch imports, draft imports, editor round trips, feedback, support, settings, releases, incidents and billing. Each `steps` entry records the scenario, seed, counters and elapsed milliseconds. A failure includes the last phase and source location when available. The app and the test database have to come from the same revision as the CLI contracts. Use new report paths for each run.

### Rehearse overlapping documentation collections

```sh
node "$qa/stress/run.mjs" --rounds 6 collections --report "$results/collections.json"
```

Each fresh workspace gets two private parent categories with two sections each. All four sections reuse the same page titles and paths. The six runs use 2, 13, 46, 100, 251 and 500 pages per section. The test creates synthetic HTML and sitemaps on disk and feeds them through the static Docusaurus exporter. It checks preview, inspect, plan, apply, verify and a reverse-order replay through the other file reader. It then compares draft IDs, parents, visibility, tables, code, media links and every rewritten anchor against storage. The renderer is a fixture. The separate `--compiled` suite covers real vendor builds.

### Vote and comment on one post from several processes

```sh
node "$qa/stress/run.mjs" --rounds 18 voting --observe-routes --report "$results/voting.json"
```

Run the installed CLI from two to ten processes at a time. Each pair of seeds uses the same group size. The first holds a database row lock briefly to line up the writers. The second lets them run freely. With an odd number of voters, the test addresses the same thread through both a merged post and its destination. It starts a toggle group with a vote and another without one. Every successful toggle must take effect, and each returned count must agree with the corresponding vote state. Repeated votes on behalf of the same user must change the count only once.

The final group edits separate post fields, deletes public and internal comments and removes selected votes at the same time. The test checks the surviving IDs and counters against PostgreSQL, restarts the application and checks again. Groups wait for the next rate limit window where necessary. Use `--start 3 --rounds 1` to exercise a merged pair quickly.

### Restart between migration steps

```sh
node "$qa/stress/run.mjs" --rounds 7 restarts --report "$results/restarts.json"
```

Each workspace uses an isolated application process. This test stages post and draft plans, replaces the server process on the same origin, and applies both plans concurrently. It links a conversation to feedback with an explicit summary and restarts again. It checks the original receipts, retries both applies, compares the destination IDs and verifies that the private note stays in the conversation. Input sizes cover 2 to 500 records of each kind per run. These are application restarts between steps. The separate rollback scenarios simulate an interrupted write.

### Trace replies and team notifications

```sh
node "$qa/stress/run.mjs" --rounds 6 delivery --observe-routes --report "$results/delivery.json"
node "$qa/stress/run.mjs" --rounds 8 alerts --observe-routes --report "$results/alerts.json"
node "$qa/stress/run.mjs" --rounds 6 lostreceipt --observe-routes --report "$results/lost-receipts.json"
node "$qa/stress/run.mjs" --rounds 6 alertretry --observe-routes --report "$results/team-retry.json"
node "$qa/stress/run.mjs" --rounds 6 acknowledgements --observe-routes --report "$results/acknowledgements.json"
```

These exercises use a local SMTP server that listens on a random loopback port and discards the message body as it streams in. It cannot relay messages. Only the envelope, message length and digest of the Message-ID remain in memory until teardown. No SMTP account is needed.

The delivery exercise sends two notes and five replies per workspace over email or chat. The sink refuses one, two and then three consecutive attempts **before** accepting message data. The first two replies recover on retry. The third exhausts the retry budget. The next reply must succeed. The runner compares the persisted conversation, default CLI timeline, outbound log, template, purpose and SMTP envelopes. A failed transport attempt should never create another copy of the reply in the conversation. This tests explicit temporary refusals. A timeout after acceptance has a different delivery risk.

The lost receipt exercise closes the connection after accepting the first message and before acknowledging it. It checks the resulting retry at the SMTP server, in the delivery log and in conversation history. Both copies of the first message should carry the same Message-ID. Each transmission can still reach a mailbox. SMTP clients and mail servers decide how to display duplicate IDs.

The acknowledgements exercise tests automatic replies to incoming mail. It drops one greeting, allows a second email from the same sender, checks the hourly cap and suppresses an automated sender. It then drops a final acknowledgement after receiving a different reply. A later sender must still receive a response. Four envelopes should arrive, with three confirmed sends, one accepted email without confirmation, and one retry before transmission. The test compares the captured envelopes with the CLI email log.

The alerts exercise calls the visitor notification service directly for 1 to 10 concurrent messages with 1 to 64 offline teammates. It compares the recipient counts on the wire and in PostgreSQL. It also checks that `quackback email log` returns the newest 50 results or the full log when shorter, with the expected summary fields. The reported peak counts open SMTP sockets on this fixture. A second counter checks the maximum number of simultaneous mail transfers from the sender command through acceptance. This workload measures notification delivery separately from visitor intake and browser activity.

The alert retry exercise uses teams of 1, 4, 8, 15, 16 and 24. For each team it suppresses the first greeting and drops one acknowledgement after acceptance. The first condition must cause one retry. The second leaves an unconfirmed attempt in the ledger. Every intended recipient should still receive exactly two messages. This exercise waits for the real SMTP greeting timeout before retrying.

### Inspect HTTP coverage

Pass `--observe-routes` to either runner. The observer records only operation templates and status counts from Node CLI requests to the temporary API. The direct API control calls, saved keyring profiles and bare parser tests are outside this count. Non-manifest discovery replies are reported separately. A successful response confirms that a route was reached. It does not cover all arguments, permissions or domain branches.

```sh
for suite in operations authority platforms rollback recipes upgrade; do
  node "$qa/run.mjs" --packed --observe-routes "--$suite" --report "$results/$suite.json" || exit 1
done
node "$qa/run.mjs" --packed --observe-routes --report "$results/standard.json"
node --test "$qa/stress/verify.test.mjs"
node "$qa/stress/verify.mjs" --all-routes --report "$results/routes.json" \
  "$results"/{operations,authority,platforms,rollback,recipes,upgrade,standard}.json \
  "$results"/{workflows,concurrent,lifecycle,models}.json
```

Use Bash for the brace expansion. Supply only completed reports with route observations. Omit `--all-routes` for a smaller selection and inspect `missing`. The verifier checks the current package digest, individual checks, skipped cases, seeds, call counts, workspace totals and exact counts of expected 5xx responses. The failure simulations cover an unavailable storage destination, lost billing receipt and rolled-back import. Keep each run's underlying reports for diagnosis.

### Walk every paginated collection

The pagination suite inserts identifiable rows independently in PostgreSQL, including ties at both millisecond and microsecond precision. It compares a full API read through the CLI, a one-page stop followed by a resume, and the named command with a different page size where supported. The two message timelines return their most recent page first and keep chronological order within each page.

```sh
node "$qa/stress/run.mjs" --rounds 8 --observe-routes --report "$results/cursors.json" \
  pagepeople pagecontent pagesupport pagestatus pagetools pagesync
node "$qa/stress/verify.mjs" --all-cursors "$results/cursors.json"
```

`--all-cursors` checks the set of operations for each seed against the manifest and the HTTP counts for the full, resumed and named requests. The support runner waits for the next request window when the expected page count would exceed its budget. The paired scenario separately mixes new replies and notes through both sides of a linked ticket and conversation. It checks default, explicit public and staff views against SQL, including the 337 pre-existing messages. The measurements assume a stable collection. Edits during an active read can change page membership.

### Measure inspection and incident queries

```sh
python3 "$qa/stress/inspect-load.py" --rounds 5 --report "$results/inspect.json"
node "$qa/stress/run.mjs" --rounds 6 incidentreads --report "$results/incidents.json"
```

The offline Linux test uses an installed executable for every sample, including process startup. CSV and JSON Lines reach 100,000 rows. Markdown ZIPs reach 10,000 pages and 20,000 internal links. Each format also has a file one record over its limit. The runner checks the exit code and payload before reporting wall time, CPU time and per-process peak resident memory.

The incident test checks service and update ordering with 1, 20 and 100 results. For SQL counts, start the disposable PostgreSQL server with `-c shared_preload_libraries=pg_stat_statements`. The runner enables the extension only in its new test workspace. It reads aggregate SELECT counts for the incident tables in that database, leaving the server's counters intact. Without the extension, the timing and content checks still run and `perRead` is null.

### Check how SQL work scales with page size

Run this set only with `pg_stat_statements` already preloaded on an isolated database server. Each case creates its own workspace. The active counters must remain available for the run.

```sh
node "$qa/stress/run.mjs" --rounds 3 --report "$results/costs.json" \
  costpeople costcontent costsupport coststatus costtools costsync costdistinct costmixed
```

These probes compare result identities, order and top-level SELECT and WITH statement counts for three repetitions per page after a warm-up. They count all reads including API setup in the synthetic database, unlike the table-specific incident measurement above. SQL text stays out of reports. A 20- or 100-row page has a budget of four reads above the median for one row. The two fixed page sizes have a budget of 14 reads. The sync checks cover repeated tickets, 60 distinct tickets over several pages and a mixture of ticket, post, comment, conversation and message records. The incident check has a separate budget of four incident-table queries regardless of page size.

### Measure read performance

```sh
node "$qa/stress/run.mjs" --start 11 --rounds 6 read100 read10000 read100000 \
  --report "$results/reads.json"
```

Keep the route observer off during measurement. Each size uses synthetic posts with tied scores and microsecond timestamps. An independent ordering check covers votes, search, date range and deep cursor queries. Each workspace warms up, interleaves 32 CLI and direct HTTP pairs, then runs four concurrent reads per client. CLI elapsed time includes a fresh Node process. Direct HTTP uses a long-lived process. Use the raw `samples` to pool individual serial requests by size and shape, separately from concurrent reads. Record the machine load, software versions, database settings and sample count alongside any percentile. These results characterize a local development setup.

## Disposable PostgreSQL with Docker

The shell example below creates a dedicated PostgreSQL 18 container using the repository image recipe. Run it after building the app. The database and credentials disappear when the subshell finishes. The JSON report is written outside the checkout.

```sh
(
  set -eu
  docker build --tag quackback-cli-test-postgres docker/postgres
  export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
  container="$(docker run --detach --rm --publish 127.0.0.1::5432 \
    --tmpfs /var/lib/postgresql:rw,size=4g \
    --env POSTGRES_PASSWORD --env POSTGRES_DB=quackback_test \
    quackback-cli-test-postgres)"
  trap 'docker stop "$container" >/dev/null' EXIT
  for attempt in $(seq 1 60); do
    if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres -d quackback_test >/dev/null; then break; fi
    sleep 1
  done
  docker exec "$container" pg_isready -h 127.0.0.1 -U postgres -d quackback_test
  address="$(docker port "$container" 5432/tcp)"
  export TEST_DATABASE_URL="postgres://postgres:$POSTGRES_PASSWORD@$address/quackback_test"
  report="$(mktemp -d)/results.json"
  printf 'Report at %s\n' "$report"
  bun --no-env-file run cli:test:workspaces --report "$report"
)
```

## Rehearse the CLI examples

Linux hosts with the profile-test prerequisites below can run all 34 examples from the installed `quackback commands --json` output. This uses the existing tarball, server and local test database.

```sh
node "$qa/command-examples.mjs" --report "$results/examples.json"
```

The runner supplies a temporary keyring, substitutes the loopback workspace origin and fills the ID placeholders from earlier results. It copies the packaged examples, provides a release note and reviews the mapping for the synthetic board. The login, settings apply, settings undo and import apply examples use a terminal. Other commands use pipes. This extra workspace is separate from the standard matrix. The saved results contain the original examples and their effects, with no keys or workspace-specific IDs.

## Check the imported records in the application

Use the [product test setup](../../e2e/tests/product/README.md#run-it-locally) with a dedicated, seeded local E2E database, the production server build and local mail and storage services. It uses `E2E_SUPPORT_DATABASE_URL`. Unlike the CLI workspace runner, Playwright retains the product test database for the next run. Use a fresh copy of the seed for each browser when comparing results. Run one browser at a time because the stand-ins share ports. Use synthetic data only.

```sh
bun --no-env-file run cli:pack
cd apps/web
bunx playwright install chromium firefox webkit
CLI_QA_BROWSER=chromium bunx playwright test -c playwright.cli.config.ts
CLI_QA_BROWSER=firefox bunx playwright test -c playwright.cli.config.ts
CLI_QA_BROWSER=webkit bunx playwright test -c playwright.cli.config.ts
```

The [browser configuration](../../playwright.cli.config.ts) selects 26 transfer cases including a CSV download before scripts load, three CLI workflows and one setup step, with one worker and zero retries. Add `--project cli-ui` to run just setup and the three [packaged CLI checks](cli-product.pw.ts). Each installs the tarball offline and records its digest and the live browser version.

- The team can open a private post with its Unicode body and historical author. The post and both draft articles return 404 to a visitor and a signed-in customer. Admins see the API runs and creation counts in Settings.
- The editor shows a draft's bold text, code block and rewritten link to the other draft. Saving a new title causes `import verify` to report one changed record and a new plan to refuse the overwrite.
- On one board, import one post through the CLI and a second through the web importer. Dry-run both records together through both tools. Each recognizes its own post and proposes the other as new. Stop before a second write and count the stored rows. See the [migration guide](../../../../docs/cli-migrations.md) before switching import tools.

## Rehearse the example workflow

With the local test database and a packed CLI, run the two Bash steps from the [read-only CI example](../../../../packages/cli/examples/ci/read-feedback.yml). The runner executes code from the checkout, so use a trusted copy. It needs Bash, jq, npm and `sha256sum`.

```sh
node "$qa/ci-example.mjs" --report "$results/ci.json"
```

The rehearsal checks the packed example against the checkout. It rejects absent, malformed and incorrect digests before installation, then tries the correct digest. It verifies a successful read and a denied read in one disposable workspace. The second response must replace the first, the private output must omit the key, and the workspace audit log must show no API writes. This is separate from the standard matrix.

## What to check

| Scenarios                                                   | Coverage                                                                                                                |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `discovery`, `blank`, `mixed`                               | Offline help, guides, command schemas, live OpenAPI, empty results, field selection and settings areas                  |
| `filters`, `volume`, `library`, `tickets`, `resume`, `rest` | Date boundaries, tied rows, search, page budgets, stale continuations and direct HTTP validation                        |
| `roles`, `publicdocs`, `disabled`, `german`, `languages`    | Key scope, role permissions, visibility, feature flags, translations and fallback                                       |
| `profiles`, `settings`, `releases`                          | Keyring, terminal input, two workspace identities, confirmation, revision checks, undo and concurrent publishing        |
| `imports`, `feedback`, `related`, `docs`, `audience`        | Mappings, Unicode, explicit exclusions, linked drafts and board audiences                                               |
| `feedbacksources`, `docsources`, `inventories`, `archives`  | Every local reader, documented transfer boundaries and a real generated archive spanning multiple export pages          |
| `bulk`, `changes`, `expiry`, `recovery`                     | Plan size, overlaps, target edits, expiration, lost replies after commit, safe reconciliation and interrupted reads     |
| `integration`                                               | Three existing HTTP suites with a personal admin key, a separate member key, a populated board and mandatory assertions |

Each scenario starts by checking the identity of the fixture. Watch for the first failing check, since later checks may depend on its setup. The runner returns a nonzero exit status on failure, marks unsupported optional scenarios as skipped, and refuses to replace an existing report. The report contains check names, pass counts, durations, command counts, the tarball digest and runtime versions. The integration scenario reports its nested Vitest count separately. `apiCalls` counts the runner's direct checks only. Timings include process startup and depend on local load.

The `imports`, `releases` and website checks query PostgreSQL for the audit trail. They verify the route, method, status and applicable role, and require the metadata to omit source URLs and content. Run `--platforms limits archives` for visibility flags, ambiguous JSON, size limits and a native archive inspection with a refused restore.

## Prove a migration

Choose a new private directory and keep using the same packed CLI through the run. These examples use only public examples and generated data. Do not point the runner, project builder or dependency installer at an export from a customer.

```sh
umask 077
qa=apps/web/scripts/cli-qa
results="$(mktemp -d)"
bun --no-env-file run cli:pack
version="$(node -p "require('./packages/cli/package.json').version")"
archive="packages/cli/out/quackback-cli-$version.tgz"
node "$qa/run.mjs" --packed --report "$results/standard.json"
node "$qa/run.mjs" --packed --upgrade --report "$results/upgrade.json"
node "$qa/run.mjs" --packed --platforms --report "$results/platforms.json"
```

The `--upgrade` run repeats the standard workflows on existing workspaces. It builds a disposable database from the repository journal through migration 0366, seeds each copy and runs the current migrator twice before starting the server. It compares the database ledger and the contents of seven existing tables after each start. For older changelog entries it checks both the original fields and that the new delivery preference stays unset. The `docs` scenario also verifies earlier CSV import history after the new draft transfer. The report keeps counts only. Run `--upgrade docs mixed` for a short rehearsal.

Use `--platforms --list` to print all names or add a subset such as `--platforms sourcecanny editor siteasset` for an isolated rerun. Full reports include the following checks.

| Selection                                      | Evidence                                                                                                                                                                                                                 |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `source…`                                      | Compare the raw files and a compressed ZIP, validate the initial mapping, stage the eligible subset, apply and verify it, then replay and check the stored rows. Check refusal for inventory-only formats.               |
| `gitbookproject`, `mkdocsproject`              | Check the configured content root, navigation and exclusions. Replay a ZIP against the same drafts, reject ambiguous configurations and refuse changed content under a previously imported path.                         |
| `readmetree`                                   | Check ReadMe categories, implicit index pages, nested order, cross-category links and the ZIP replay. Refuse missing categories before workspace access.                                                                 |
| `archives` and `catalog`                       | Generate a real Quackback export across pagination boundaries. Check every guide for an explanation and a refusal to treat it as an importer.                                                                            |
| `site…`                                        | The server worker reads local HTML through fixture responses. Verify discovery, redirects, the absence of a second crawl on apply, draft paths and incomplete plans. Include a robots refusal, media and the page limit. |
| `editor`                                       | Check fenced code with tabs and CRLF, headings deeper than H3, duplicate heading slugs and links against stored editor JSON and API Markdown.                                                                            |
| `bulk…`, `limits` and `throttle`               | Inspect large multi-file inventories, validate references and reject oversize selections. Exhaust an isolated key's read budget and resume after a 429.                                                                  |
| `legacy`, `legacyvalidation` and `legacypages` | Run the separate Bun REST importer, including thread visibility, duplicate matching, voter profiles, deleted targets and incremental imports.                                                                            |

The six documentation project readers also replay a nested archive with unrelated Markdown and a CI workflow outside the project. Only the two original draft IDs should match. Run `--platforms gitbookproject mkdocsproject readmetree` for the separate configuration checks.

### Import issues using reviewed mappings

Two guide entries have worked examples. Use `--from csv` for Linear or `--from json` for a flattened GitHub Issues export. Neither guide connects to a provider. Try the two synthetic selections against fresh private boards.

```sh
node "$qa/run.mjs" --packed --recipes --report "$results/recipes.json"
```

The runner checks both source refusals, missing authors, archived issues and nested JSON. It also tests inspection, plan, apply, status, verification, a ZIP replay with the same IDs and stored field values.

- The [Linear sample](recipes/linear.csv) uses all 29 columns listed in [Linear’s issue export guide](https://linear.app/docs/exporting-data). The values are synthetic. Its [CSV mapping](recipes/linear.map.json) imports one team’s issue IDs, titles, descriptions, creators, creation dates, labels and reviewed states. The sample board has a `Priority` tag. These issue creators represent the original submitters. The assignees, project details and estimates stay out. Review team privacy, creator attribution and tag names before using a real selection. A nonempty archived date still stops the plan.
- The [GitHub sample](recipes/github.json) contains two open issues from a [synthetic four-issue response](recipes/github.raw.json). The [filter](recipes/github.jq) keeps only open issues with non-bot submitters, removes nested objects and uses the submitter login as the historical display name. The [JSON mapping](recipes/github.map.json) uses the issue node ID. Keep the repository, number and URL alongside the original export for traceability. Neither comments nor reactions become posts or votes.

To reproduce the conversion on the sample, use `jq`. [GitHub CLI](https://cli.github.com/manual/gh_issue_list) also accepts the filter via `--jq`. Its default limit can truncate results. Check the total and paging before splitting a reviewed export into files of at most 500 records.

```sh
jq -f "$qa/recipes/github.jq" "$qa/recipes/github.raw.json" > "$results/selected.json"
quackback import inspect "$qa/recipes/linear.csv" --from csv --map "$qa/recipes/linear.map.json" --json
quackback import inspect "$results/selected.json" --from json --map "$qa/recipes/github.map.json" --json
```

The downloadable maps leave `targetBoardId` empty and `source` at a placeholder, so both offline checks report `needs_review` and ask for a stable source first. Copy the appropriate map. Set the ID from `quackback boards list` and a unique source such as `json:example-project`. Keep that source across batches. Check that attribution is appropriate, that the destination is private and that `meta.planning.status` is `ready` before planning. Planning sends the selected data to that workspace.

To independently verify the fixtures on Linux, download the public guide and [Octokit’s GitHub GraphQL schema](https://github.com/octokit/graphql-schema). The validator checks the pinned schema digest, reads the published CSV column list and runs the installed `gh issue list` twice against a local GraphQL endpoint. The unfiltered and filtered calls both follow the cursor across two pages. The subprocess has a temporary home and no account credentials. This requires `gh` in `/usr/bin` or `/bin`, OpenSSL, `ip` and permission to run a user and network namespace.

```sh
curl -fsSL https://linear.app/docs/exporting-data -o "$results/linear.html"
curl -fsSL https://registry.npmjs.org/@octokit/graphql-schema/-/graphql-schema-16.0.0.tgz -o "$results/octokit.tgz"
tar -xOzf "$results/octokit.tgz" package/schema.graphql > "$results/schema.graphql"
uv venv "$results/venv"
uv pip install --python "$results/venv/bin/python" graphql-core==3.2.7 beautifulsoup4==4.15.0
unshare --map-root-user --net -- sh -ec 'ip link set dev lo up; exec "$@"' isolated \
  "$results/venv/bin/python" "$qa/recipes.py" "$results/linear.html" "$results/schema.graphql" \
  > "$results/tracker-proof.json"
```

### Test rollback after the last insert fails

```sh
node "$qa/run.mjs" --packed --rollback --report "$results/rollback.json"
```

This optional suite places a test trigger in two newly cloned databases. It only runs in databases matching the runner’s generated rollback names. It forces the receipt insert to fail after all 500 destination rows and mappings are present in the transaction. PostgreSQL sequence increments survive a rollback, so the test can check the number of write attempts even when the tables are empty. Expect the CLI to return exit 12 and a run ID, leave the seven checked tables at their earlier counts and make no automatic retry. The runner removes the trigger and retries the original plan from three clients at once. A single complete receipt must match all stored posts or drafts. The test runner exits successfully only when all those assertions pass.

### Replay the generated inputs offline

With the Python dependencies already cached and a reviewed evidence file from an earlier independent check, you can verify the synthetic input set without contacting vendors. Pass either the reviewed `provenance.json` from a run with `--expanded` or a report bundle containing it under `proof`. The evidence needs both `fixtureDigests` and `expanded`. The output compares fixture digests, independently parsed records, navigation and links. It does not refresh vendor schemas or render any live sites.

```sh
node "$qa/generate-inputs.mjs" "$results/replay-inputs"
uv run --offline --script "$qa/upstream.py" "$results/replay-check" \
  --expanded "$results/replay-inputs" --offline-replay "$reviewed_evidence"
```

### Independent input checks

`generate-inputs.mjs` recreates the exact inputs for the full mixed run. `upstream.py` uses independent Python parsers, current vendor documentation, checked project revisions and published schemas where available. It requires Python 3.11 or newer and `uv`. The public comparison suite is optional. The ordinary synthetic workspace suite runs without this data.

For the full comparison, set `reference_cache` to an absolute path outside the repository. Start with the three reviewed sample archives below. The script checks their byte digests against `LOCAL_ARCHIVES` before it downloads any missing supplier schemas, starter projects and reference pages. Keep the completed cache to reproduce the run offline. Each archive must be a public example from the indicated revision. Never put a workspace export in the cache.

| Filename             | Source revision                            | Sample directory                |
| -------------------- | ------------------------------------------ | ------------------------------- |
| `notion.zip`         | `ac5b7965d4c67d4e17cbf494b4f22c8e97cd20d9` | `tests/fixtures/sample_export/` |
| `notion-exports.zip` | `fa9444a188459f227b07ec121ad03d26bd6b301a` | `tests/notion/`                 |
| `confluence.zip`     | `e59e26b69f37eca2ac0025aade5d5313bc877681` | `test/assets/page1/`            |

Check source updates before changing `upstream-lock.json`. Keep raw pages, source archives and generated evidence in the run directory or private cache.

```sh
node "$qa/generate-inputs.mjs" "$results/generated"
uv run --script "$qa/upstream.py" "$results/reference" \
  --cache "${reference_cache:?Set a private comparison cache}" --expanded "$results/generated"
node "$qa/run.mjs" --packed --published "$results/reference/projects" --report "$results/public.json"
node "$qa/run.mjs" --packed --scale 200 --mix --report "$results/scale.json"
```

- The independent pass checks all 223 input digests and derives identities for all 10,000 articles across the mixed batches. It rejects conflicting bodies under the same import identity before a large run. It validates the generated GitBook site configuration against the published schema and builds the custom MkDocs project in strict mode, checking which pages are included.
- The public suite reads the locked projects and six saved public HTML responses. It exercises both accepted selections and expected refusals. A successful refusal proves the boundary and does not count as transferred content. Guide-only sources never contact a provider.
- A label match proves a field appears in a reference. It cannot prove a tenant's export will have that column or the same order. Canny Ideas needs explicit IDs and submitters in this test. Featurebase's Requests guide describes several columns by meaning. Its requester count is separate from historical votes. Confluence HTML needs conversion. Crisp and Help Scout examples include local joins of detail records. The supplier references and exceptions are recorded in `provenance.json`.
- `--scale 200 --mix` rotates all eight post and nine draft readers. After 200 post selections and 20 article selections, three overlapping selections exercise replay. The test compares all stored drafts with the expected Markdown, editor text, bold text and full link destinations. It checks that historical authors have no login or contact email. After replay, it fetches two receipt targets per format, reads every post in three sort orders and probes concurrent clients. A separate Python pass derives the historical votes, anonymous author profiles and first-week filter count from the source files. The 61-second pauses preserve the normal API rate limit. Allow at least an hour. `--scale 8 --mix` gives a shorter rehearsal. A `.partial` checkpoint is never evidence of completion.

### Replay CSV files through a spreadsheet

This additional test needs LibreOffice Calc (`soffice` on PATH). Use the fixed synthetic tables in this checkout. There is no need to open external workbooks. Below, `$results` is the temporary directory from the start of this rehearsal.

```sh
python3 "$qa/spreadsheets.py" "$results/sheets"
node "$qa/run.mjs" --packed --sheets "$results/sheets" --report "$results/sheets.json"
```

The generator reverses the columns, imports each as text and disables formula evaluation with [Calc’s CSV options](https://help.libreoffice.org/latest/en-US/text/shared/guide/csv_params.html). It saves ten tables in XLSX and ODS, exports them as UTF-8 text with semicolon or tab separators and compares all 346 cells per format using Python’s CSV parser. One variant has a byte order mark. The original worksheets and the temporary user profile are removed. A separate control with automatic number recognition must lose the leading zeroes in two numeric-looking IDs.

The seven workspaces cover mapped CSV, the intermediate export, Canny Classic and Ideas, Featurebase, UserVoice and Productboard. The CLI reads the original files, then reuses the same mapping on the re-exported files. Both replays must return the same two IDs, and every stored post is rechecked. The CLI accepts the delimited text after conversion. It cannot reconstruct digits or timestamps lost in a spreadsheet.

### Opt in to live public examples

The published suite uses saved HTML and local responses for robots rules and sitemaps. To test HTTPS discovery as well, run the following separately. This command contacts the six public documentation pages listed in [public-pages.json](public-pages.json) and reads their robots rules and sitemaps. Leave it out of offline CI.

```sh
node "$qa/run.mjs" --packed --live-public "$results/reference/rendered" --report "$results/live.json"
```

The directory supplies the earlier public sample for comparison. Only the checked-in list supplies the URLs. Each case uses a fresh local workspace. For an accepted page, the test checks title, code blocks, unpublished state, CLI retrieval and replay. A refusal must create no plan or import. An upstream change, unavailable site or changed robots rule can affect this optional run. Its reference hash identifies the saved HTML, not the live response.

### Build real synthetic sites

Use only the output just generated. The following commands install pinned direct dependencies with install hooks disabled. Use a disposable directory and run the build commands without network access after installation. The project generator writes a known test configuration and sample pages. Never build an untrusted site to inspect an export.

```sh
node "$qa/vendor-projects.mjs" "$results/generated" "$results/vendor"
for source in mint site; do
  (cd "$results/vendor/$source" && npm install --ignore-scripts --no-audit --no-fund)
done
for project in tiny mintlify-202 mintlify-211; do
  (cd "$results/vendor/mint/$project" && ../node_modules/.bin/mint validate && ../node_modules/.bin/mint broken-links)
done
for project in tiny formatted docusaurus-201 docusaurus-210 docusaurus-219; do
  (cd "$results/vendor/site/$project" && ../node_modules/.bin/docusaurus build --no-minify)
done
node "$qa/run.mjs" --packed --compiled "$results/vendor/site" --report "$results/compiled.json"
```

The five Docusaurus builds include 1,534 pages. `read-build.ts` sends those compiled files to the [static Docusaurus exporter](../docusaurus-export/README.md) over an offline transport. The test pipes the site URL to the exporter over stdin. A preview must create no files, return only aggregate counts and flag pages that need review. The explicit export must match those counts and create private files. The installed CLI imports the output with `--from markdown`, then replays it with `--from docusaurus`. The test compares the original code samples, tables, links, headings, media references and replayed IDs. The Mintlify projects are checked with the Mint CLI. The mixed suite exercises their original Markdown and configuration.

### Validate generated ReadMe and Fern projects

Install the vendor tools in a separate temporary directory. Run the validator with networking disabled and no credentials after installation. It needs Git and the generated sources and proof from the independent checks.

```sh
tools="$results/vendor-tools"
mkdir "$tools"
npm install --prefix "$tools" --ignore-scripts --no-fund --no-audit --save-exact @readme/cli@0.6.1 fern-api@5.252.0
node "$qa/validate-docs.mjs" "$results/generated" "$results/reference/provenance.json" "$tools" "$results/vendor.json"
```

The validator checks source digests before copying the files. It runs `readme lint` against 1,008 pages in four disposable version branches, including the nested category tree from `readmetree`. The temporary repositories have no remotes. It runs `fern check --warnings` against 1,002 pages with broken links set to errors. These local projects declare no deployment instances, so published redirects remain outside this check. Two deliberate failures verify that the validators detect a missing ReadMe title and a broken link on the last page of a 500-page Fern project.

### Prepare two additional clients on Linux

To reproduce the emulated client tests, prepare trusted local copies of the official Node and Bun binaries. The test used Node 24.19.0, Bun 1.4.0 and the npm CLI from Node 24.19.0. It ran the Windows x64 programs under Wine 11.23 and the Linux ARM64 programs with QEMU 11.1.3 and an ARM64 system root containing glibc, libgcc and libstdc++. Both hosts need Bash and Python 3.11+. The ARM64 rehearsal also uses jq on the host.

Set `WINDOWS_NODE` and `WINDOWS_BUN` to the Windows executables, `ARM_NODE` and `ARM_BUN` to the ARM64 binaries, and `ARM_ROOT` to the ARM64 system root. Set `NPM_CLI` to the JavaScript file `npm/bin/npm-cli.js`. Run the commands below after packing the CLI. Use two new, private output directories.

```sh
python3 "$qa/guest-client.py" --wine --node "$WINDOWS_NODE" --bun "$WINDOWS_BUN" \
  --npm-cli "$NPM_CLI" --report "$results/win-install.json" "$results/windows"
python3 "$qa/guest-client.py" --sysroot "$ARM_ROOT" --node "$ARM_NODE" --bun "$ARM_BUN" \
  --npm-cli "$NPM_CLI" --report "$results/arm-install.json" "$results/arm"
```

The helper creates two small launchers per client. It uses `wine` or `qemu-aarch64-static` on PATH. It verifies both guest runtimes, installs the package without network access to npm, checks the generated command and a pipeline inside the guest shell or the host shell, and uninstalls the package. A private Wine prefix stays in the directory for later runs. Wine maps host paths through drive Z and uses temporary files to avoid differences between Unix and Windows pipes. None of these tests runs a native Windows desktop, macOS host or ARM server.

Use the same generated inputs and one test database server to run the suites. Set `CLI_QA_LEGACY_BUN` for the separate Bun importer. Allow several hours, especially under emulation.

```sh
for guest in windows arm; do
  target="$results/$guest"
  client="$target/node"
  node "$qa/parity.mjs" --client "$client" --report "$target/parity.json"
  python3 "$qa/tabular.py" --client "$client" --report "$target/formats.json"
  CLI_QA_LEGACY_BUN="$target/bun" node "$qa/run.mjs" --packed --client "$client" \
    --platforms --report "$target/platforms.json"
  node "$qa/run.mjs" --packed --client "$client" --published "$results/reference/projects" --report "$target/public.json"
  node "$qa/run.mjs" --packed --client "$client" --compiled "$results/vendor/site" --report "$target/compiled.json"
  node "$qa/run.mjs" --packed --client "$client" --sheets "$results/sheets" --report "$target/sheets.json"
  node "$qa/run.mjs" --packed --client "$client" --recipes --report "$target/recipes.json"
  node "$qa/run.mjs" --packed --client "$client" --rollback --report "$target/rollback.json"
  node "$qa/run.mjs" --packed --client "$client" --scale 200 --mix --report "$target/scale.json"
done
```

### Hand a plan to another client

Keep all three clients available and reuse the guest wrappers from the previous step. This test also needs a disposable local database and the production build.

```sh
node "$qa/handoff.mjs" --windows "$results/windows/node" --arm "$results/arm/node" --report "$results/handoff.json"
```

The runner starts three workspaces at the same time. Each gets the same 500 posts and 500 drafts. For each selection it rotates the clients that stage, apply and verify the plan. The handoff uses the original workspace and issuing key throughout. A different workspace, an unconfirmed apply and a different key must all stop before a write. The other workspace must also refuse a receipt lookup.

The runner stages three independent plans for the same 500 rows. Two use the admin key and one uses a scoped key. It holds the import lock in the disposable database until PostgreSQL shows all three requests waiting. The first request in the queue should commit. Both competing plans must return `stale_plan` and leave no receipt. All three clients then replay the successful plan simultaneously and must receive the same run ID. A fresh plan must report all 500 records unchanged. The runner checks the stored fields and 3,000 distinct targets. These 108 CLI calls are separate from the individual workspace suites.

When finished with the guest clients, stop the private Wine session with `WINEPREFIX="$results/windows/prefix" wineserver -k`. Remove the temporary directories once you have checked the reports.

### Compare results

```sh
node "$qa/verify-reports.mjs" "$results/reference/provenance.json" "$archive" \
  "$results/standard.json" "$results/upgrade.json" "$results/platforms.json" "$results/public.json" \
  "$results/scale.json" "$results/compiled.json" "$results/sheets.json" "$results/recipes.json" "$results/rollback.json"
```

For the complete three-client matrix in Bash, use the original reports from the same package. Add `"$results/live.json"` if you also ran the optional live suite.

```bash
node "$qa/verify-reports.mjs" --complete "$results/reference/provenance.json" "$archive" \
  "$results"/{standard,upgrade}.json \
  "$results"/{platforms,public,compiled,sheets,recipes,rollback,scale}.json \
  "$results"/{windows,arm}/{platforms,public,compiled,sheets,recipes,rollback,scale}.json
```

The verifier checks complete suites only. It checks the package and input digests, the 223 folder and ZIP selections, selected counts, independent references, transfer and refusal results, sweeps, skips and test totals. It rejects partial, duplicate, failed and mixed-package runs. Add `"$results/live.json"` to include the optional network run. It cannot attest how or where a supplied report was produced.

For another client runtime on the same machine, add `--client /absolute/path/to/node-wrapper` to each of `--platforms`, `--published`, `--compiled`, `--sheets`, `--recipes`, `--rollback` and `--scale 200 --mix`. The wrapper must forward arguments, stdin, stdout, stderr, the working directory and exit status, and translate host paths if necessary. Set `CLI_QA_LEGACY_BUN` to an equivalent Bun wrapper for the three legacy scenarios. The Windows guest uses a locally bundled copy of that script because Wine can fail to resolve Bun packages on mapped filesystem paths. The database, site builders, API and harness still run on the host.

Pass `--complete` with all 23 required workspace reports. Supply the standard and upgrade runs on native Linux x64 and all seven import suites on Linux x64, Linux ARM64 and Windows x64. The verifier checks guest Node and legacy Bun identities. It compares scale results across clients, allowing for timing differences and database-specific sort order when keys tie. The optional live run adds a 24th report. In `--bundle` mode a complete version 2 evidence file also includes the parity and file-format results, spreadsheet exports, issue tracker examples, vendor validation, browser results, cross-client handoffs, runtime tests, installation checks, command examples, reference links and CI checks. The verifier checks these separately from the workspace totals. To recheck the saved [coverage evidence](../../../../reports/cli-coverage/index.html) against the corresponding tarball, run the commands below.

```sh
node "$qa/verify-reports.mjs" --complete --bundle reports/cli-coverage/evidence.json "$archive"
node "$qa/check-verifier.mjs" reports/cli-coverage/evidence.json "$archive"
```

The second command verifies the unmodified evidence, then changes one field at a time in temporary copies. It checks that each inconsistent result fails for the intended reason. Both commands run offline with just Node.js 22.13 or newer. From the root of the extracted review kit, set `qa=apps/web/scripts/cli-qa` and point `archive` at the supplied `.tgz` in `packages/cli/out`. The kit's `START-HERE.txt` includes the exact command for that build. Keep the original folder structure and line endings so that the fixture checksums match.

## Isolation and limits

- Supply a loopback `postgres://` or `postgresql://` URL with a database name containing a separate `test` component, such as `quackback_test`. Query parameters and remote hosts are rejected. The parent uses that database only to administer fresh databases. It ignores `DATABASE_URL` and any configured CLI credentials.
- The runner migrates a fresh template, clones one database per workspace and drops only databases it created. Names begin with `qb_cli_test_` and a random run identifier. A normal interrupt initiates cleanup. A hard kill can leave test databases on a persistent server. The disposable container avoids leftovers.
- `profiles` needs Linux and `/usr/bin/script`, `dbus-run-session`, `gnome-keyring-daemon` and `secret-tool`. It creates a separate session bus and keyring. An explicit `profiles` run fails if prerequisites are missing. A full run lists the scenario as skipped on unsupported systems.
- The local server runs with the web role, delivery workers off and global fetch restricted to loopback. The optional `--live-public` suite uses the production HTTPS website reader. Release tests check database state and send no notifications. The native ZIP test checks export contents and inspection. It does not restore a backup.
- The dedicated API tests for website plan, apply and verification use local fixture responses in `apps/web/src/lib/server/domains/api/__tests__/cli-workspace.db.test.ts`. That suite runs separately against a migrated test database. None of these tests requires a provider account.
- Run `bun run cli:test` for parser, transport and offline edge cases, and `bun run cli:contract` for the reviewed API manifest. The [CLI usage guide](../../../../packages/cli/README.md) documents commands, approval rules, exit codes and older server behavior.
