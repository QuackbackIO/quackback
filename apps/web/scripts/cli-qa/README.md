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

The [browser configuration](../../playwright.cli.config.ts) selects 25 transfer cases including a CSV download before scripts load, three CLI workflows and one setup step, with one worker and zero retries. Add `--project cli-ui` to run just setup and the three [packaged CLI checks](cli-product.pw.ts). Each installs the tarball offline and records its digest and the live browser version.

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

## Check permissions across the API

Run `bun run cli:test:workspaces --authority` against the local build. Each workspace uses synthetic roles and keys.

Use `bun run cli:test:workspaces --operations` to exercise workspace administration, roles, subscriptions and integrations with local services.
