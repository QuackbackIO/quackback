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

Build the widget and web application, pack the CLI, and use a disposable local PostgreSQL server. Set `TEST_DATABASE_URL` to the local test database before running an exercise.
