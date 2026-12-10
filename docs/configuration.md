# Runtime configuration

Quackback validates required runtime configuration before it starts workers or accepts traffic.

| Variable       | Required | Description                                                                                                        |
| -------------- | -------: | ------------------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL` |      Yes | PostgreSQL connection URL.                                                                                         |
| `SECRET_KEY`   |      Yes | At least 32 characters; generate with `openssl rand -base64 32`. Permanent: see [below](#secret_key-is-permanent). |
| `BASE_URL`     |      Yes | Absolute public `http` or `https` URL for auth, links, and callbacks.                                              |

Production Compose supplies `DATABASE_URL` from its bundled service. You must set `BASE_URL` and `SECRET_KEY` in `.env`.

### SECRET_KEY is permanent

Choose `SECRET_KEY` once and keep it for the life of the install. Everything Quackback seals in the database is sealed under this key, and there is no key rotation. Store the key somewhere safe and back it up together with the database: a database backup without its key cannot be fully restored.

If the key changes, or you restore a database under a different key, these stop working:

- Sign-in sessions. Everyone is signed out.
- The token signing key, so access tokens issued to API and MCP clients no longer verify and new ones cannot be issued.
- Stored integration tokens and the OAuth app credentials saved under Settings. Each integration must be connected again.
- Outgoing webhook signing secrets and AI connector secrets.
- Sending-domain signing keys and the secrets stored for uptime checks.
- Links signed with the key that are already out, such as the rating links in emails.

Nothing is lost while the original key still exists: set `SECRET_KEY` back to the original value and restart, and all of it works again. Without the original key the sealed values cannot be recovered, and each has to be entered or connected again.

To restore a backup, or move to a new host, bring the same `SECRET_KEY` with the database.

At start-up Quackback tries the key against data the database already holds. If the key does not open it, the log shows one error that begins `SECRET_KEY does not open data this database already holds`. The server keeps running so you can read the log and fix the key. An install with nothing sealed yet logs nothing.

| Operational variable       |                Default | Description                                                                                                     |
| -------------------------- | ---------------------: | --------------------------------------------------------------------------------------------------------------- |
| `QUACKBACK_ROLE`           |                  `all` | `web`, `worker`, `prober`, or `all`; split roles when scaling replicas.                                         |
| `DB_POOL_MAX`              | `10` web / `20` worker | Maximum PostgreSQL connections per process. Keep the replica total below the server budget.                     |
| `DB_IDLE_TIMEOUT`          |                   `20` | Seconds before an idle database connection is closed.                                                           |
| `TRUSTED_PROXY_HOPS`       |                    `0` | Proxy hops permitted to supply client-IP headers. Keep `0` when directly exposed.                               |
| `TRUSTED_CLIENT_IP_HEADER` |                  unset | Header your proxy sets to the client IP, e.g. `X-Real-IP`. Wins over `TRUSTED_PROXY_HOPS`.                      |
| `CHAT_TRANSPORT_MODE`      |                 `live` | Set `poll` only behind proxies that buffer SSE.                                                                 |
| `SETUP_OWNER_EMAIL`        |                  unset | Hands an unfinished setup to this address. See [Recovering setup](#recovering-setup).                           |
| `SETUP_TOKEN`              |                  unset | Lets you create the first admin over HTTP. See [Setting up without a browser](#setting-up-without-a-browser).   |
| `QUACKBACK_DISABLED_JOBS`  |                  unset | Comma list of job names to pause, such as `spam-retention,file-retention`. See [Pausing a job](#pausing-a-job). |

With `TRUSTED_PROXY_HOPS=0` (the default), rate limiting and IP-based checks never trust client-supplied headers; they use the actual TCP peer address instead, so distinct clients still get distinct buckets even directly exposed. That resolution depends on the platform reporting the socket peer, which the production build (`bun run start`) always has; a dev runtime that doesn't expose it falls back to a single shared bucket rather than trusting a spoofable header. When you do run behind reverse proxies, set this to the number of hops so client IP is read from the correct `X-Forwarded-For` position instead.

If your proxy sets one authoritative client-IP header, such as nginx with `proxy_set_header X-Real-IP $remote_addr;` or Cloudflare's `CF-Connecting-IP`, you can set `TRUSTED_CLIENT_IP_HEADER` to that header's name instead of counting hops. This is the better choice when requests pass through several proxies whose number you don't control. The header is used only when it holds exactly one valid IP address; otherwise the app falls back to `TRUSTED_PROXY_HOPS` and logs a warning at most once a minute. Only set it when your proxy always sets or overwrites the header and the app port is not reachable directly, otherwise any client can spoof its IP. `X-Forwarded-For` is refused here; use `TRUSTED_PROXY_HOPS` for it.

### Pausing a job

`QUACKBACK_DISABLED_JOBS` pauses background jobs by name, for example while you look into a job that misbehaves. A paused scheduled job writes nothing, and a paused job's queued work stays queued: it does not fail, and it runs once you take the name off the list and restart. Each start logs one `job paused` line per paused job and a warning for a name that matches no job. The job names are listed in `apps/web/src/lib/server/jobs/JOBS.md`.

Use `/api/health/live` for process liveness and `/api/health/ready` for traffic readiness. Readiness checks PostgreSQL, the exact bundled migration ledger, and whether a worker-role process is actually running the job worker.

### Browser reader

Import your brand (Portal > Customise) reads a website's HTML and CSS. To match a brand more closely, run the optional browser reader sidecar, which renders the page in a headless browser and measures its colours, buttons, corners, fonts and logo. Without it, Import uses the HTML and CSS reader and says what it could not read.

| Variable                  | Default | Description                                                                             |
| ------------------------- | ------: | --------------------------------------------------------------------------------------- |
| `QUACKBACK_BROWSER_URL`   |   unset | The sidecar's base URL, such as `http://browser:3200`.                                  |
| `QUACKBACK_BROWSER_TOKEN` |   unset | A shared token of 16 characters or more. Set the same value on the app and the sidecar. |

Both must be set for Import to use the sidecar. With production Compose, set `QUACKBACK_BROWSER_TOKEN` in `.env` and start it with `docker compose -f docker-compose.prod.yml --profile browser up -d`; Compose sets the URL and pulls the published image, `ghcr.io/quackbackio/quackback-browser`, at the same tag as the app (`QUACKBACK_TAG`). To build it yourself instead, run `docker compose -f docker-compose.prod.yml --profile browser build browser`, or `docker build -f docker/browser/Dockerfile -t quackback-browser .` from the repository root. Compose runs it on a network of its own that only the app joins, so it cannot reach the database or storage, as a non-root user with Chromium's sandbox on. The sandbox needs the seccomp profile in `docker/browser/seccomp-chromium.json` (Docker's default profile plus `clone` and `unshare`); with `docker run`, pass `--security-opt seccomp=docker/browser/seccomp-chromium.json`. Every request a page makes is checked against the same private-address rules as the app's own fetches. It reads one page at a time, keeps no cookies or storage between reads, and identifies itself as `QuackbackBrandReader`, which sites can name in robots.txt. The app checks robots.txt before asking it.

### Portal logos and fonts

Portal > Customise uploads a wide logo (SVG, PNG or WebP) and font files (WOFF2, WOFF, TTF or OTF) to the configured file storage, so both need S3-compatible storage. An SVG logo is rebuilt from an allowlist on upload, and only the rebuilt file is stored. Wide logos and fonts are always served through the app's own `/api/storage` route rather than by a redirect to the bucket, so the bucket needs no CORS rules for them. An upload waits in the editor's draft until Publish; the `staged-upload-sweep` job deletes uploads that were never published a day later, and never a file the settings still name.

### Uptime checks

Uptime checks fetch a URL that a workspace admin enters, so the app refuses any address it should not reach. Loopback, link-local, instance metadata addresses and the server's own addresses are always refused. Other private ranges are refused unless you list them.

| Variable                           |                      Default | Description                                                                                                                                            |
| ---------------------------------- | ---------------------------: | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `QUACKBACK_MONITOR_PRIVATE_CIDRS`  | RFC 1918 and `fc00::/7` (\*) | Comma list of private ranges checks may reach, such as `10.20.0.0/16`. Set it empty to allow none.                                                     |
| `QUACKBACK_MONITOR_EGRESS_IPS`     |                        unset | Comma list of the addresses checks leave from. Published at `GET /api/v1/status/monitor-ips` so the sites you check can allow them through a firewall. |
| `QUACKBACK_MONITOR_ABUSE_CONTACT`  |                   `BASE_URL` | Contact named in the checks' User-Agent, such as `mailto:abuse@example.com`.                                                                           |
| `QUACKBACK_MONITOR_MAX_IN_FLIGHT`  |                        `100` | Most checks one process runs at once.                                                                                                                  |
| `QUACKBACK_MONITOR_MAX_PER_TARGET` |                          `2` | Most checks one process runs at once against one host name or one address.                                                                             |
| `QUACKBACK_MONITOR_MAX_LOOKUPS`    |                          `2` | Most host name lookups one process runs at once.                                                                                                       |

(\*) With `QUACKBACK_TENANCY=pooled` the default is none. The default lets anyone who manages the status page check hosts on your private networks; set it to `none` if they should not.

One process runs the checks at a time. While there is at least one checked monitor, it holds a lease in the database, renews it every 10 seconds and stops checking if it cannot renew, so two processes never check the same monitor. When it stops, it gives the lease up and another process takes over within about 10 seconds; if it crashes, within about 30 seconds.

| Variable                                                                           | Default   | Description                                                                                                                                                                                          |
| ---------------------------------------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `QUACKBACK_PROBER`                                                                 | `auto`    | Which processes run checks. `auto`: `QUACKBACK_ROLE=prober` and `all`. `on`: a `worker` as well; set it on a worker when you run web and worker and no `prober`. `off`: none. `web` never runs them. |
| `QUACKBACK_PROBER_SOURCE`                                                          | `builtin` | The check location this process checks from, a row in `status_monitor_sources`.                                                                                                                      |
| `QUACKBACK_PROBER_API_URL`                                                         | none      | On a `prober` in another location: the app's URL. It then checks over HTTP with `QUACKBACK_PROBER_KEY` and needs no database.                                                                        |
| `QUACKBACK_PROBER_KEY`                                                             | none      | That prober's key; the source row keeps its SHA-256 in `key_hash`.                                                                                                                                   |
| `QUACKBACK_PROBER_TLS_CERT`, `QUACKBACK_PROBER_TLS_KEY`, `QUACKBACK_PROBER_TLS_CA` | none      | A client certificate (file paths) for an app endpoint behind mutual TLS.                                                                                                                             |

When many sites fail at once, the likelier cause is the network the checks leave from, so a circuit breaker stops confirming new outages until it recovers. It opens when more than 30% of the sites checked in the last minute, and at least 20, start failing within that minute, or when most canaries fail. Checks go on while it is open and recoveries are still recorded; when it closes, every monitor it held back is checked once more and only those still failing are marked Down. Installs with fewer than 20 monitored sites rely on canaries: a few URLs on unrelated providers that should always be up.

| Variable                            | Default | Description                                                                                                                    |
| ----------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `QUACKBACK_MONITOR_CANARY_URLS`     | none    | At least 3 http(s) URLs, separated by commas or spaces. Leave unset (or `off`) on an install with no outbound internet access. |
| `QUACKBACK_MONITOR_CANARY_INTERVAL` | `30`    | Seconds between canary checks, at least 10.                                                                                    |

Heartbeat monitors are pinged at `BASE_URL/api/v1/status/heartbeat/<token>`, so the `web` (or `all`) service must be reachable at `BASE_URL` from wherever the pinging job runs. A missed heartbeat is only marked Down when the server was accepting pings for the whole window; after an outage or a slow deploy, the window starts again.

Check counts and response times are kept in memory and written to the database every `QUACKBACK_MONITOR_FLUSH_MINUTES` minutes (default 15, between 10 and 60), and when the checking process stops. A process that crashes loses at most that interval of counts; outages are recorded as they happen, not at a flush. Hourly counts are kept for 90 days, then as daily counts for a year.

For optional email, storage, AI, authentication, and integration settings, see [`.env.example`](../.env.example).

### Fleets (pooled hosting only)

A single install needs none of these. They apply only with `QUACKBACK_TENANCY=pooled`, where one deployment serves many workspaces from a shared registry, and are ignored otherwise. See `apps/web/src/lib/server/workspaces/TENANCY.md` for the full model.

| Variable                    | Default | Description                                                                                                                                                                                                                                                                           |
| --------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `QUACKBACK_FLEET_ID`        | unset   | The fleet this process belongs to. It serves only registry rows whose `pg_cluster_id` equals this value, from an in-memory directory refreshed every 30 seconds. Unset: every row, read per lookup, as before.                                                                        |
| `QUACKBACK_FLEET_LABEL`     | unset   | Display text for this fleet, added to every log line as `fleet` (the fleet id is used when unset). Nothing else reads it.                                                                                                                                                             |
| `QUACKBACK_FLEET_PG_HOSTS`  | unset   | Comma list of database hostnames this fleet may connect to. With it set, a workspace whose pooled or direct database URL names any other host is refused before a connection is opened. Write an IPv6 address in brackets, as in a URL (`[2001:db8::1]`). Needs `QUACKBACK_FLEET_ID`. |
| `QUACKBACK_FLEET_BOOTSTRAP` | unset   | Set to `1` for a new fleet that has no workspaces yet, so readiness passes on an empty directory. Remove it once the fleet serves a workspace.                                                                                                                                        |

Without `QUACKBACK_FLEET_ID`, a pooled process stops serving fleet-wide work and refuses to become ready once the active, valid registry rows name more than one non-empty `pg_cluster_id` (checked on every listing, and at least every 30 seconds by readiness): set the id on every fleet before a second one gets rows. Before any process runs with `QUACKBACK_FLEET_ID`, apply the registry migrations that add `cp_monitor_fleet_prober_shards`, `cp_monitor_fleet_breakers` and `cp_status_fleet_ingest_liveness`; a prober with a fleet id does not start without the first two, and heartbeat misses are held until the third exists.

## Setting up without a browser

On a new install you can skip the setup wizard. Set `SETUP_TOKEN` to a secret of at least 32 characters, or leave it unset and read the one-time token the server prints to its log on first boot (a line starting `First-run setup token`). Then send it as a bearer token:

```bash
curl -X POST https://feedback.example.com/api/v1/setup \
  -H "Authorization: Bearer $SETUP_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"workspaceName":"Acme","adminEmail":"you@example.com","adminName":"You"}'
```

The response creates the workspace and its first admin, and includes the workspace's first API key. It is shown once, so store it. It is a workspace key with the Owner role and every scope, recorded as made by the admin, so replies sent with it count as automated, never as the admin's own, and do not meet response targets. Because it is a workspace key, it keeps working after the first admin leaves: once setup is done, rotate it or revoke it under Settings → Developers → Keys. The admin has no password; they can sign in later with an emailed link or code once email is configured. The endpoint exists only while the install has no admin. After that it answers `404` and the token opens nothing, so you can remove `SETUP_TOKEN`. If `adminEmail` already has an account, it is promoted only when its address is verified (otherwise `409`), and its sessions are ended. It is rate limited, every attempt is logged, and setup and refused attempts are written to the audit log.

### First boot on the public internet

Until the first admin exists, an install is waiting to be claimed. If it is reachable from the internet during that time, prefer `SETUP_TOKEN` to `SETUP_OWNER_EMAIL`. The token is a secret only you hold, so only you can create the first admin. `SETUP_OWNER_EMAIL` names an address, and until the account at that address exists, whoever signs up with it first gets it. Use `SETUP_OWNER_EMAIL` to recover a setup that went to the wrong account, and create the account straight away when you do.

## Signing in headless clients

MCP and command-line clients that have no browser can sign in with the OAuth device authorization grant (RFC 8628). The authorization server metadata at `/.well-known/oauth-authorization-server/api/auth` lists `device_authorization_endpoint` and the `urn:ietf:params:oauth:grant-type:device_code` grant. The client registers (`/api/auth/oauth2/register`, with that grant in `grant_types`), asks the device endpoint for a code, and shows the person a short code and the link `/device`. The person opens the link on any device, signs in, checks the client's name and the code, and approves. They can narrow what is granted but never widen it past what the client asked for. The client polls `/api/auth/oauth2/token` until it receives its tokens. Codes expire after ten minutes and work once.

## Recovering setup

The first account created on a new install owns its setup until setup is finished, and nobody else can create an account before then. If that account belongs to someone else, such as a smoke test or a stray visitor, or you can't sign in to it and have no mail configured to reset its password, set `SETUP_OWNER_EMAIL` to the address that should set the install up and restart. Setup then belongs to the account at that address, and that address can create its account if it has none. Every other address still can't create one until setup is finished. Until that account exists, whoever signs up with the address gets it, as on a brand-new install, so create it right away. The variable has no effect once setup is finished.

## Database sizing and audit indexes

Budget connections across every replica: `web replicas × web DB_POOL_MAX + worker replicas × worker DB_POOL_MAX` must remain below PostgreSQL's connection limit with headroom for migrations and operators. Split-role defaults are intentionally smaller than the combined-role default.

Migrations create large search indexes with `CREATE INDEX CONCURRENTLY` after the transactional Drizzle ledger completes. This includes cosine HNSW indexes for every production embedding column, trigram inbox search indexes, and the partial page-view principal index. If a concurrent build is interrupted, rerun `bun run db:migrate`; every statement is idempotent. To roll one back without blocking writes, use `DROP INDEX CONCURRENTLY <index_name>` and rerun migrations when ready to rebuild it.

Validate representative workspaces with `EXPLAIN (ANALYZE, BUFFERS)`: nearest-neighbour queries should order by the bare cosine-distance operator ascending and select an HNSW index scan. Tune session-local `hnsw.ef_search` only after measuring recall against an exact scan; increasing it improves recall at the cost of latency.

## Integration gateway and Slack assistant

Cloud fleets can set `INTEGRATION_OAUTH_GATEWAY_URL=https://app.quackback.io` to use a single OAuth callback origin for shared integration apps. Leave it unset for self-hosted installations. `INTEGRATION_GATEWAY_FORWARD_SECRET` authenticates app-level hooks forwarded by the control plane and is required for these hooks in pooled tenancy. Configure it on both fleet web and worker processes.

On Cloud, set `QUACKBACK_JOB_WORKER_URL` on the **web** service to the worker's private origin (for example `http://${{worker.RAILWAY_PRIVATE_DOMAIN}}:3000`) so Slack and other on-demand jobs start by id instead of waiting for the worker poll. The publisher also requires `QUACKBACK_FLEET_INTERNAL_TOKEN` on web; without both it stays idle and the poll is the floor. Point the URL at the worker, not a web replica: a process that is not running workers returns 503 so the publisher retries. Leave the URL unset to keep poll-only behaviour. Self-host `QUACKBACK_ROLE=all` does not need the URL: after-commit claims in-process.

For single-tenancy deployments with `PLATFORM_CREDENTIALS_SOURCE=env`, complete credentials for an individual provider are managed from environment variables; other providers fall back to database credentials. Slack uses `INTEGRATION_SLACK_CLIENT_ID`, `INTEGRATION_SLACK_CLIENT_SECRET`, and `INTEGRATION_SLACK_SIGNING_SECRET`. Existing tenant-registered resource webhooks retain their current routes and secrets.

See [Slack setup](./integrations/slack-app.md) and [Cloud rollout gates](./integrations/integration-gateway-rollout.md).

Cloud application settings (AI, email, shared OAuth apps) are ordinary Railway environment variables on the CP and fleet services. Self-hosted instances use `.env` / `PLATFORM_CREDENTIALS_SOURCE` as before.
