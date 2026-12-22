# Self-Hosted Deployment

Deploy Quackback on your own infrastructure with full control over your data.

## Table of Contents

- [Quick Start](#quick-start)
- [Docker Images](#docker-images)
- [Environment Variables](#environment-variables)
- [Database Setup](#database-setup)
- [Building from Source](#building-from-source)
- [Reverse Proxy](#reverse-proxy)
- [Scaling Out](#scaling-out)
- [Upgrading](#upgrading)
  - [Check pending jobs before upgrading](#check-pending-jobs-on-workers-with-a-concurrency-limit)
  - [Upgrading from 0.13](#upgrading-from-013)
- [Troubleshooting](#troubleshooting)
- [One-Click Deployments](#one-click-deployments)

---

## Quick Start

### Using Docker Compose (Recommended)

```bash
# Clone the repository
git clone https://github.com/quackbackio/quackback.git
cd quackback

# Copy and configure environment
cp .env.prod.example .env
# Edit .env: fill in every value (generate secrets with: openssl rand -base64 32)

# Start the application (app + Postgres + Silo object storage)
docker compose -f docker-compose.prod.yml up -d

# View logs
docker compose -f docker-compose.prod.yml logs -f
```

Open http://localhost:3000 to access Quackback.

> The root `docker-compose.yml` is **development infrastructure only** (no app service, insecure defaults, world-readable bucket). Always use `docker-compose.prod.yml` for self-hosting.

### Using Docker Run

Bring your own PostgreSQL (see [Database Setup](#database-setup) for the requirements):

```bash
docker run -d \
  --name quackback \
  -p 3000:3000 \
  -e DATABASE_URL="postgresql://user:pass@host:5432/quackback" \
  -e SECRET_KEY="your-secret-key-at-least-32-chars" \
  -e BASE_URL="https://your-domain.com" \
  ghcr.io/quackbackio/quackback:latest
```

---

## Docker Images

Images are published to GitHub Container Registry as `ghcr.io/quackbackio/quackback`, for `linux/amd64` and `linux/arm64`:

| Tag      | Description                                                       |
| -------- | ----------------------------------------------------------------- |
| `latest` | Latest stable release                                             |
| `X.Y.Z`  | A specific release, for example `0.14.0` (no `v` prefix)          |
| `main`   | Latest build of the `main` branch; unreleased, not for production |

```bash
# Pull the latest release
docker pull ghcr.io/quackbackio/quackback:latest

# Pull a specific release (recommended for production)
docker pull ghcr.io/quackbackio/quackback:0.14.0
```

With `docker-compose.prod.yml`, pin the release with `QUACKBACK_TAG` in `.env`.

---

## Environment Variables

### Required

| Variable       | Description                                                                              | Example                                           |
| -------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `DATABASE_URL` | PostgreSQL connection string                                                             | `postgresql://user:pass@localhost:5432/quackback` |
| `SECRET_KEY`   | Encryption key (32+ chars). Permanent: never change it, and back it up with the database | `your-very-long-random-secret-key`                |
| `BASE_URL`     | Public URL of your instance                                                              | `https://feedback.yourcompany.com`                |

### Optional

| Variable                           | Description                                                                                                                                                                                                                                                                                             | Default      |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `PORT`                             | Server port                                                                                                                                                                                                                                                                                             | `3000`       |
| `NODE_ENV`                         | Environment                                                                                                                                                                                                                                                                                             | `production` |
| `QUACKBACK_ROLE`                   | Process role: `all`, `web`, `worker`, or `prober` (see [Scaling Out](#scaling-out))                                                                                                                                                                                                                     | `all`        |
| `QUACKBACK_PROBER`                 | Which processes run uptime checks: `auto` (the `prober` and `all` roles), `on` (a `worker` too) or `off` (none). See [Uptime checks](#uptime-checks)                                                                                                                                                    | `auto`       |
| `QUACKBACK_MONITOR_CANARY_URLS`    | 3 or more URLs on unrelated providers; when most fail, uptime checks stop marking monitors Down. See [Uptime checks](#uptime-checks)                                                                                                                                                                    | none         |
| `SKIP_MIGRATIONS`                  | Skip the startup migration step (run migrations out-of-band instead). A `prober` with `QUACKBACK_PROBER_API_URL` always skips it                                                                                                                                                                        | `false`      |
| `QUACKBACK_DISABLED_JOBS`          | Comma list of job names to pause, such as `spam-retention,file-retention`. A paused job writes and runs nothing and its queued jobs wait; each start logs one `job paused` line per name. Remove the name and restart to resume                                                                         | unset        |
| `SETUP_OWNER_EMAIL`                | Hands an unfinished setup to this address. Use it when the first account created is not yours or you can't sign in to it, then restart; that address can create its account and finish setup. No effect once setup is finished                                                                          | -            |
| `EMAIL_SMTP_HOST`                  | SMTP server for outbound email; with `EMAIL_SMTP_PORT`, `EMAIL_SMTP_USER`, `EMAIL_SMTP_PASS`                                                                                                                                                                                                            | -            |
| `EMAIL_RESEND_API_KEY`             | Resend API key for outbound email (`RESEND_API_KEY` also works). Also fetches inbound mail bodies when receiving through Resend                                                                                                                                                                         | -            |
| `EMAIL_SES_ACCESS_KEY_ID`          | Amazon SES sending key id; needs `EMAIL_SES_SECRET_ACCESS_KEY` and `EMAIL_SES_REGION` too                                                                                                                                                                                                               | -            |
| `EMAIL_SES_MAX_SEND_RATE`          | Most SES sends per second from each app process; sends beyond it wait their turn. The quota is per AWS account, so with N processes sending set roughly the account quota (`aws ses get-send-quota`) divided by N                                                                                       | `10`         |
| `EMAIL_SES_IDENTITY_ACCESS_KEY_ID` | Separate SES key id used only to verify a customer-owned sending domain; needs `EMAIL_SES_IDENTITY_SECRET_ACCESS_KEY`. Grant `ses:CreateEmailIdentity`, `ses:GetEmailIdentity`, `ses:PutEmailIdentityMailFromAttributes`, `ses:PutEmailIdentityDkimSigningAttributes` and NOT `ses:DeleteEmailIdentity` | -            |
| `EMAIL_RETURN_PATH_DOMAIN`         | Optional domain you serve bounce records under, with a wildcard MX `10 feedback-smtp.<region>.amazonses.com` and a wildcard TXT `v=spf1 include:amazonses.com ~all`. Set, a new sending domain's return path is one CNAME to `<workspace label>.<this domain>` instead of an MX and a TXT               | -            |
| `EMAIL_SES_TENANTS`                | Optional, `true` to send each workspace's mail under an SES tenant of its own, so SES tracks bounces and complaints per workspace and pauses only the one at fault. Needs `EMAIL_SES_CONFIGURATION_SET` and the identity key; see [Amazon SES IAM](#amazon-ses-iam)                                     | `false`      |
| `EMAIL_FROM`                       | From address for emails. Configure exactly one sending provider (SMTP, Amazon SES or Resend): with more than one set, the app refuses to start and names the variables. A Resend key kept only for inbound mail beside SMTP or SES needs `EMAIL_INBOUND_PROVIDER=resend`                                | -            |

#### Amazon SES IAM

The sending key (`EMAIL_SES_ACCESS_KEY_ID`) needs `ses:SendEmail` on the sending identities, and on `configuration-set/<name>` when `EMAIL_SES_CONFIGURATION_SET` is set. Sending under a tenant uses the same action; scope it with the `ses:TenantName` condition key if you want to.

The identity key (`EMAIL_SES_IDENTITY_ACCESS_KEY_ID`) needs `ses:CreateEmailIdentity`, `ses:GetEmailIdentity`, `ses:PutEmailIdentityMailFromAttributes` and `ses:PutEmailIdentityDkimSigningAttributes`. With `EMAIL_SES_TENANTS` it also needs `ses:CreateTenant`, `ses:GetTenant` and `ses:GetReputationEntity` on `tenant/*`, and `ses:CreateTenantResourceAssociation` and `ses:DeleteTenantResourceAssociation` on `tenant/*`, `identity/*` and `configuration-set/<name>`. Never grant `ses:DeleteEmailIdentity`. An identity associated with a tenant cannot be deleted in SES until it is released; the app releases a domain's identity when its last sending domain row is removed.

### Sign-in Providers and Integrations

Sign-in providers (GitHub, Google, Microsoft, custom OIDC) and integrations (Slack, Linear, Jira and others) are configured in the admin UI under Settings, and their credentials are stored encrypted in the database. No environment variables are needed.

To supply integration OAuth app credentials from the environment instead, set `PLATFORM_CREDENTIALS_SOURCE=env` and the `INTEGRATION_<TYPE>_<FIELD>` variables, for example `INTEGRATION_SLACK_CLIENT_ID` and `INTEGRATION_SLACK_CLIENT_SECRET`. Sign-in provider credentials are always configured in the admin UI.

---

## Database Setup

Quackback requires:

- **PostgreSQL 14** or newer
- **pgvector 0.5.0** or newer (the `vector` extension)
- The **`pg_trgm`** extension (part of the PostgreSQL contrib package)

`docker-compose.prod.yml` builds a PostgreSQL image that meets all three. For your own server, the `pgvector/pgvector` Docker image works, or install pgvector and contrib from your distribution. The app creates both extensions on startup if its database user is allowed to; otherwise, have a superuser run `CREATE EXTENSION vector; CREATE EXTENSION pg_trgm;` in the Quackback database first. Startup checks these requirements before running migrations and exits with a message naming anything missing.

`DATABASE_URL` must be a direct or session-mode connection. Transaction-mode poolers are not supported, because realtime features use `LISTEN`/`NOTIFY`.

### Create Database

```bash
# Using psql
createdb quackback

# Or via SQL
psql -c "CREATE DATABASE quackback;"
```

### Run Migrations

Migrations run automatically on startup. To run manually:

```bash
# If building from source
bun run db:migrate

# Using Docker
docker exec quackback bun /app/migrate.mjs
```

### Database Backups

```bash
# Backup
pg_dump -Fc quackback > quackback_backup.dump

# Restore
pg_restore -d quackback quackback_backup.dump
```

Keep a copy of `SECRET_KEY` with every backup. Stored secrets are sealed under it, so a restore needs the same key the backup was made with. See [SECRET_KEY is permanent](../../docs/configuration.md#secret_key-is-permanent).

---

## Building from Source

### Prerequisites

- **Bun** 1.4.0+
- **PostgreSQL** 14+ with pgvector 0.5.0+ and `pg_trgm` (see [Database Setup](#database-setup))
- **Docker**, for the development database and object storage started by `bun run setup`

### Build Steps

```bash
# Clone repository
git clone https://github.com/quackbackio/quackback.git
cd quackback

# Install dependencies
bun install

# Configure environment
cp .env.example .env
# Edit .env with your settings

# Run database migrations
bun run db:migrate

# Build the application
bun run build

# Start the server
bun run --filter @quackback/web start
```

### Development Mode

```bash
# One-time setup
bun run setup

# Start development server
bun run dev

# Open http://localhost:3000
```

---

## Reverse Proxy

`docker-compose.prod.yml` publishes the app's plain-http port on every host interface, and Docker publishes ports past host firewalls such as ufw. Close it to everything but your proxy:

- **Proxy on the same host** (the Nginx and Caddy examples below): set `APP_BIND=127.0.0.1` in `.env` and restart. The app then answers only on `localhost:3000`.
- **Proxy in another container**: `127.0.0.1` on the host is not reachable from a container, so do not rely on `APP_BIND`. Put the proxy on the app's Compose network, point it at `app:3000`, and remove the `ports:` entry from the `app` service so nothing is published.
- **Proxy on another machine**: keep the default and restrict the port with your network's own firewall or security group.

### Nginx

```nginx
server {
    listen 80;
    server_name feedback.yourcompany.com;
    return 301 https://$server_name$request_uri;
}

server {
    listen 443 ssl http2;
    server_name feedback.yourcompany.com;

    ssl_certificate /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;

    # Feedback videos may be up to 100 MB. Leave room for multipart overhead.
    client_max_body_size 110m;

    location / {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
    }
}
```

This config sets `X-Real-IP` to the address nginx saw and overwrites any copy the client sent, so you can tell Quackback to read the client IP from it instead of counting hops:

```bash
TRUSTED_CLIENT_IP_HEADER=x-real-ip
```

Use `TRUSTED_CLIENT_IP_HEADER` when your proxy sets one authoritative client-IP header (`X-Real-IP` as above, `CF-Connecting-IP` behind Cloudflare), especially when requests pass through more proxies than you can count. Use `TRUSTED_PROXY_HOPS` when you know the exact number of proxies that append to `X-Forwarded-For`. Only name a header your proxy always sets or overwrites, and keep the app port unreachable except through the proxy; a header passed through from clients lets them spoof their IP.

Quackback accepts MP4 and WebM feedback videos up to 100 MB. If another proxy,
load balancer, or hosting platform sits in front of Quackback, set its request
body limit above 100 MB as well. Image uploads remain limited to 5 MB.

### Caddy

```
feedback.yourcompany.com {
    reverse_proxy localhost:3000
}
```

### Traefik

```yaml
# docker-compose.yml with Traefik labels
services:
  quackback:
    image: ghcr.io/quackbackio/quackback:latest
    labels:
      - 'traefik.enable=true'
      - 'traefik.http.routers.quackback.rule=Host(`feedback.yourcompany.com`)'
      - 'traefik.http.routers.quackback.tls.certresolver=letsencrypt'
```

### Caching the status page

Your status page matters most when Quackback itself is down. For anonymous visitors, the status page (`/status`), its incident pages (`/status/<id>`) and its RSS feed (`/status/feed`) send:

```
Cache-Control: public, s-maxage=60, stale-while-revalidate=600, stale-if-error=86400
```

Put a caching CDN or proxy in front and turn caching on for these paths. It then serves the last good copy for up to a day while the app is unreachable or returning errors. Requests with a `Cookie` or `Authorization` header get no shared-cache header; if your CDN ignores `Vary: Cookie`, set it to bypass the cache for requests that carry either header.

If you can, serve the status page from its own domain (for example `status.yourcompany.com`, added under Settings > Domains) and keep that domain's DNS and CDN separate from the infrastructure the app runs on, so an outage of the app does not also take down the page that reports it.

---

## Scaling Out

For deployments with higher load or stricter uptime requirements, run multiple instances:

| Role     | Purpose                                                                    | Replicas | Notes                                    |
| -------- | -------------------------------------------------------------------------- | -------- | ---------------------------------------- |
| `all`    | HTTP, background workers, sweepers and uptime checks                       | 1        | Default; suitable for single-node setups |
| `web`    | HTTP only, enqueues but does not consume                                   | 1+       | Safe to scale horizontally               |
| `worker` | Background workers, sweepers, and uptime checks with `QUACKBACK_PROBER=on` | 1+       | Required for background jobs to run      |
| `prober` | Uptime checks only                                                         | 0+       | See [Uptime checks](#uptime-checks)      |

All replicas must share the same PostgreSQL and S3-compatible storage.

Sticky sessions are not required. Realtime features use PostgreSQL `LISTEN`/`NOTIFY`.

Run at least one `worker` replica (or use `all`) at all times, or background jobs like email polling, workflow timers, and analytics refresh will not execute. Multiple worker replicas are safe; jobs are processed exactly once via the shared queue tables in PostgreSQL.

Give every replica a health check on `/api/health/ready`, as in the example below. A process starts its background work and uptime checks on its first request, and a `worker` or `prober` gets no other traffic, so without a health check it never starts them.

With Amazon SES, each replica paces its own sends (`EMAIL_SES_MAX_SEND_RATE`, default 10 per second), but the sending quota belongs to the AWS account. With several replicas sending, set `EMAIL_SES_MAX_SEND_RATE` on each to roughly the account quota divided by the number of replicas.

### Docker Compose Example

The datastores (Postgres, Silo) are the same as in `docker-compose.prod.yml`. The app splits into a scaled `web` service and a `worker` service running the same image. Web replicas cannot each publish port 3000 on the host, so run a reverse proxy or load balancer (see [Reverse Proxy](#reverse-proxy)) in front of the `web` service and let Compose's internal DNS balance across replicas.

```yaml
services:
  # postgres, minio, minio-init: same as docker-compose.prod.yml (minio runs Silo)

  web:
    image: ghcr.io/quackbackio/quackback:latest
    environment:
      QUACKBACK_ROLE: web
      SKIP_MIGRATIONS: 'true'
      DATABASE_URL: postgresql://postgres:password@postgres:5432/quackback
      SECRET_KEY: ${SECRET_KEY}
      BASE_URL: ${BASE_URL}
      # plus your S3_* and email settings, same as docker-compose.prod.yml
    restart: unless-stopped
    depends_on:
      - postgres
      - minio
    healthcheck:
      # Also starts the process's background work: it starts on the first request.
      test:
        [
          'CMD',
          'bun',
          '-e',
          "fetch('http://localhost:3000/api/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))",
        ]
      interval: 15s
      timeout: 5s
      retries: 5
      start_period: 40s
    deploy:
      replicas: 3

  worker:
    image: ghcr.io/quackbackio/quackback:latest
    environment:
      QUACKBACK_ROLE: worker
      # Runs uptime checks. Leave it out if you run a `prober` replica.
      QUACKBACK_PROBER: 'on'
      SKIP_MIGRATIONS: 'true'
      DATABASE_URL: postgresql://postgres:password@postgres:5432/quackback
      SECRET_KEY: ${SECRET_KEY}
      BASE_URL: ${BASE_URL}
      # plus your S3_* and email settings, same as docker-compose.prod.yml
    restart: unless-stopped
    depends_on:
      - postgres
      - minio
    healthcheck:
      # Also starts the process's background work: it starts on the first request.
      test:
        [
          'CMD',
          'bun',
          '-e',
          "fetch('http://localhost:3000/api/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))",
        ]
      interval: 15s
      timeout: 5s
      retries: 5
      start_period: 40s
    deploy:
      replicas: 1

# volumes: same as docker-compose.prod.yml
```

### Uptime checks

Uptime checks for status page monitors run in one process at a time. While there is at least one checked monitor, that process holds a lease in the database and renews it every 10 seconds; if it cannot renew, it stops checking before any other process could take over, so two processes never check the same monitor. On shutdown it gives the lease up first, and another process takes over within about 10 seconds. If it crashes, the lease lapses and another process takes over within about 30 seconds.

Which processes run checks:

- `QUACKBACK_ROLE=all` runs them, so a single container needs nothing more.
- `QUACKBACK_ROLE=prober` runs only checks: no background workers or sweepers. A check that finds an outage still sends its alerts through a `worker` (or `all`) replica, so keep one running.
- `QUACKBACK_ROLE=worker` does not run them unless you set `QUACKBACK_PROBER=on`. Use that when you run web and worker replicas and no separate prober, as in the example above. Without it, and with no `prober` replica, nothing checks your monitors: they stay Pending, and a worker on `auto` logs a warning about every hour while that lasts (once its health check has started it).
- `QUACKBACK_ROLE=web` never runs them.
- `QUACKBACK_PROBER=off` stops checks in every process.

If many sites fail at once, Quackback suspects its own network rather than every site: a circuit breaker stops marking monitors Down until most of them pass again (recoveries are still recorded), then checks each held monitor once more. It needs at least 20 monitored sites to trip on its own. To cover a smaller install, set `QUACKBACK_MONITOR_CANARY_URLS` to 3 or more URLs on unrelated providers that should always be up; when most of them fail, the breaker opens. Leave it unset if the server has no outbound internet access. When the breaker opens, the process logs an error.

Running checks in more than one process is safe: the others wait and take over if the one holding the lease stops. A busy process makes healthy sites look slow, so checks that ran while the process was stalled are discarded rather than counted. If your workers are often busy, a small `prober` replica keeps checks accurate.

With a separate `prober` replica, set `QUACKBACK_JOB_WORKER_URL` to the worker's private origin on the prober, and the same `QUACKBACK_FLEET_INTERNAL_TOKEN` on the prober and the worker, so the alerts for an outage it finds start at once. Without them the worker picks them up on its next poll.

To check from more than one place, run a `prober` in each with `QUACKBACK_PROBER_API_URL` and its own key: it needs no database access, and each monitor can then be Down when X of Y locations fail. See [Adding a location](UPTIME-MONITORING.md#adding-a-location).

For egress addresses, private targets, canaries, every monitoring environment variable and pooled deployments, see [Uptime monitoring](UPTIME-MONITORING.md).

Heartbeat monitors work the other way round: your job calls the monitor's ping URL (`BASE_URL/api/v1/status/heartbeat/<token>`, GET, POST or HEAD), so the `web` (or `all`) service must be reachable from wherever the job runs, at the same address as `BASE_URL`. A job on a private network that cannot reach that address will look Down. While the `web` and `all` processes are up they record that they are accepting pings; if none of them is up for a while (an outage or a slow deploy), a heartbeat that misses its window in that time is not marked Down, and gets a full period from when pings could reach the server again. The `worker` (or `all`) process checks for missed heartbeats once a minute.

### Database Migrations at Scale

With a single replica, migrations run automatically on startup. With multiple replicas, set `SKIP_MIGRATIONS=true` on every container (as above) so replicas do not race each other, and run migrations as a separate step before rolling out a new version:

```bash
# Run migrations as a one-off container on the same network
docker run --rm \
  --network <your-compose-network> \
  -e DATABASE_URL="postgresql://postgres:password@postgres:5432/quackback" \
  --entrypoint bun \
  ghcr.io/quackbackio/quackback:latest \
  /app/migrate.mjs

# Then roll out the new image to web and worker replicas
```

---

## Upgrading

### Review older workflow timer claims

If your last worker included [timer recovery](https://github.com/QuackbackIO/quackback/pull/2015)
but not [atomic Pause](https://github.com/QuackbackIO/quackback/pull/2107),
a crash during Pause could leave a plan that looks authorised. Workers from
before timer recovery have no plan to replay. Workers with the Pause fix
already record the decision. Neither needs this hold procedure.

1. Drain requests, stop **all** old web and worker processes and take a
   database backup. Record the UTC cutover time before migrations and
   before starting any new worker. From a separate checkout of the new
   source with dependencies installed, point
   `DATABASE_URL` at one workspace. Repeat for each workspace.
2. Unheld timers can retry immediately on restart. Run
   `bun --no-env-file apps/web/scripts/review-workflow-timers.ts list`.
   This reads the outstanding claims. Check the conversation and the
   workflow against your incident record. If a claim overlaps a possible
   Pause and you cannot establish permission, wait for the old lease to
   expire and run the script with `hold <claim-token> <cutover-UTC>`. Use
   an ISO timestamp ending in `Z`. A timestamp alone cannot identify a
   worker version. Never move the cutoff forward on a later deploy.
3. Run `list` again and record the held job IDs. Continue with the upgrade below.
   A held job keeps its run active, so it can block a new customer-facing
   workflow in that chat. Resolve holds promptly.
4. With writers stopped, run `list` and check each held conversation again.
   Use `stop <job-ID>` if the timer was refused, the chat changed or the
   evidence is inconclusive. Stop the held job even if a reply has
   already interrupted its run. The job fails without sending and the stale
   run sweep settles any abandoned claim. Only use `release <job-ID>` if
   you verified the original permission and the action is still wanted.
   It makes that saved plan eligible to run again. Restart workers and
   check the conversation and run history.

### Check pending jobs on workers with a concurrency limit

If you set `JOB_MAX_CONCURRENCY`, check each affected workspace database
before upgrading. Earlier workers could leave jobs pending while idle when
the limit was below the sum of all queue capacities. Workers using the
default limit already had room to poll every queue.

The updated poller shares available slots among queues with runnable work.
Previously stranded jobs can start as soon as the new worker starts. This
read-only query shows due work and running jobs, including expired leases
that a worker may reclaim.

```sql
SELECT queue,
       count(*) FILTER (WHERE status = 'pending') AS due,
       min(run_at) FILTER (WHERE status = 'pending') AS oldest_due,
       count(*) FILTER (WHERE status = 'running') AS running,
       count(*) FILTER (WHERE status = 'running' AND locked_until < now()) AS expired
FROM job_queue
WHERE (status = 'pending' AND run_at <= now() AND attempts < max_attempts)
   OR status = 'running'
GROUP BY queue
ORDER BY oldest_due;
```

List up to 50 overdue jobs, starting with the earliest `run_at`. The
`overdue` column measures time since the scheduled attempt. A retry can
make an old job look recent, so check `queued_at` too. Both queries omit
pending jobs scheduled for the future. To list future jobs separately,
change `run_at <= now()` to `run_at > now()` in the second query and
replace `now() - run_at AS overdue` with `run_at`. Narrow the list by queue
as needed. Fields that don't apply to a job are blank.

```sql
SELECT job_id, queue, created_at AS queued_at, now() - run_at AS overdue, attempts,
       payload->>'hookType' AS hook,
       payload->>'runId' AS run_id,
       COALESCE(payload #>> '{event,type}',
                (SELECT e.type FROM events e WHERE e.event_id = j.payload->>'eventId')) AS event_type,
       COALESCE(payload->>'eventId', payload #>> '{event,id}') AS event_id,
       payload #>> '{config,webhookId}' AS webhook_id
FROM job_queue j
WHERE status = 'pending' AND run_at <= now() AND attempts < max_attempts
ORDER BY run_at, id
LIMIT 50;
```

Use the job ID to check worker logs and the run ID to trace a workflow
timer. An `event-dispatch` job carries only an event ID. The query looks up
the type in `events` if that row still exists.

Old email and webhook jobs can still send. For outgoing webhooks, compare
the event ID with receiver receipts and review the subscription by webhook
ID. An earlier attempt may have reached the receiver even if the job is pending.

Review overdue work, especially customer notifications, workflow steps and
outgoing webhooks. Stop workers gracefully and allow in-flight jobs to finish.
Look for `job.worker_stopped` in the logs and repeat the first query. A hard stop
can leave jobs marked running until a worker reclaims them.

To hold a queue for investigation, add its name to `QUACKBACK_DISABLED_JOBS`
on all processes that run jobs before the upgrade. This also pauses
processing of new work in that queue. Keep existing paused queues in the
list. Verify the pause in the startup log (`job paused`).

Check related queues before choosing which ones to pause.

- `event-dispatch` can queue more work on `events`. Pausing `events`
  holds email and webhook deliveries as well as the workflow triggers
  that pass through this queue.
- Pausing `workflow-dispatch` also pauses `workflow-sla-warning` and
  `workflow-assistant-turn`.
- Pausing `workflow-wait` holds timers and also pauses `workflow-rating`.

These pauses do not recall a request already sent.

Pausing retains the jobs. Removing the name and restarting makes them
eligible again. If a send is no longer appropriate or its outcome is
unknown, keep the queue paused while you reconcile that job with the
source record and receiver. There is no general operator command to
discard a single delivery. Deleting queue rows can remove the retry
record or cause a missing timer to be scheduled again. Once all pending
work is safe to release, resume the queue and check for failures.

### Docker Compose

For the first upgrade from upstream MinIO to Silo, complete the [storage migration steps](#migrating-the-bundled-minio-to-silo) before pulling new source or restarting the stack.

```bash
# 1. Back up your database first
docker compose -f docker-compose.prod.yml exec postgres \
  pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB" > backup-$(date +%Y%m%d).dump

# 2. Pull the latest source + image (bump QUACKBACK_TAG in .env to pin a version)
git pull
docker compose -f docker-compose.prod.yml pull

# 3. Restart: migrations run automatically on startup
docker compose -f docker-compose.prod.yml up -d
```

**There is no downgrade.** Migrations are not reversible, so the way back is the dump from step 1: keep it until the upgrade work below is done and you have checked the new version (an upgrade that changes existing data logs a summary line; read it first), and restore it to go back. Never start an older image on an upgraded database: it starts without an error and reads data the new version has already changed.

**Workflow timers.** After a stopped-worker upgrade, [check older inactivity reminders](#check-older-inactivity-reminders) as timers fall due.

**Workflow ratings.** Stop all old workers before starting the new version.
New workers can finish pending ratings on the original timer queue. A rating
saved while its workflow is entering a wait now uses `workflow-rating`.
Older workers leave this queue pending, but can still consume jobs already on
the original queue. An upgrade cannot recover follow-ups that an older worker
never saved or already acknowledged.

**What happens on the first start.** Migrations run before the server listens. A migration waits at most 30 seconds for a table lock; if a long query or an open transaction holds one, the start stops with a lock timeout error and changes nothing, so stop that query and start again. Once the server listens, data changes on large tables and indexes nothing needs at boot run in the background, and some pages can be slower until they finish. The worker logs one `upgrade work done` line when they have.

**Sizing.** Before upgrading a large install, make sure PostgreSQL has free disk of at least the size of your largest table: a background index is built next to the table, and a background data change writes new row versions before old ones are cleaned up.

#### Upgrading from 0.13

There is no rolling upgrade and no downgrade: new migrations are not reversible, so rollback means restoring your backup. Nothing below starts the new stack until step 5, so finish steps 1 to 4 first.

1. **Stop the old stack and back up.** With your existing 0.13 files still in place, stop the app so nothing writes. Do not use `-v`; the volumes must stay:

   ```bash
   docker compose -f docker-compose.prod.yml stop app
   ```

   Then take a Postgres dump and an offline snapshot of object storage by following [Migrating the bundled MinIO to Silo](#migrating-the-bundled-minio-to-silo) (it also covers the MinIO to Silo change). When both are saved, run `docker compose -f docker-compose.prod.yml down` (still without `-v`). Never run the old and new versions against the same database.

2. **Update the files.** Pull the new source with `git pull` (or download the new `docker-compose.prod.yml`, `.env.prod.example` and the `docker/postgres/` directory), set `QUACKBACK_TAG` in `.env`, and make these `.env` changes. Do this whole step before step 5: some of these settings are checked only after the migrations have run.
   - If your `.env` has a `REDIS_URL` line, delete it. Redis and Dragonfly are no longer used. The 0.13 compose file set it for you, so most installs have none.
   - If you set `MINIO_IMAGE_TAG` or `MC_IMAGE_TAG`, remove them.
   - Set `SECRET_KEY` to the value your 0.13 instance used. The compose file refuses to start without it.
   - Set `TRUSTED_PROXY_HOPS`. Behind nginx, Caddy, Traefik or a Cloudflare tunnel, set it to `1` (`2` for a CDN plus a proxy). Left at `0` behind a proxy, every client shares the proxy's IP and one rate-limit bucket, and the app logs a warning. Keep `0` if clients connect directly. If your proxy sets a single client-IP header such as `X-Real-IP`, you can set `TRUSTED_CLIENT_IP_HEADER` instead. See [Reverse Proxy](#reverse-proxy).
   - Keep exactly one email sending provider: `EMAIL_SMTP_HOST`, the `EMAIL_SES_*` keys or `EMAIL_RESEND_API_KEY`. With more than one set, the app will not start; it stops after the migrations have run, so check this now. If a Resend key is there only to receive inbound mail while SMTP or SES sends, add `EMAIL_INBOUND_PROVIDER=resend`.

3. **Check your database.** `DATABASE_URL` must be a direct or session-mode connection, not a transaction pooler (for example a pooler on port 6543), because realtime uses `LISTEN`/`NOTIFY`. Use PostgreSQL 14 or newer with pgvector 0.5 or newer and the `pg_trgm` extension.

4. **Pull the new image.**

   ```bash
   docker compose -f docker-compose.prod.yml pull
   ```

5. **Start once.** The first start runs many migrations and can take several minutes. Do not interrupt it; wait for the app healthcheck to pass.

   ```bash
   docker compose -f docker-compose.prod.yml up -d --remove-orphans
   ```

6. **Remove the unused Dragonfly volume** once the app is healthy:

   ```bash
   docker volume ls | grep dragonfly   # the project name defaults to the directory name
   docker volume rm <project>_dragonfly_data
   ```

#### Migrating the bundled MinIO to Silo

The bundled storage server is now PGSTY Silo. The `minio` service name, `minio_data` volume, `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD`, and S3 endpoint stay the same. Existing `MINIO_IMAGE_TAG` and `MC_IMAGE_TAG` values are ignored because upstream MinIO tags do not identify Silo releases. After taking the snapshot below, remove those settings from `.env`. Leave `SILO_IMAGE` and `SILO_CLIENT_IMAGE` unset to use the digest-pinned defaults, or set them to complete Silo server/client image references, including your private registry if needed. An upstream MinIO server image requires its original healthcheck and Compose configuration.

Before pulling the new source, pause application writes and take a database backup and complete, offline storage snapshot. These commands apply to the bundled single-host stack and save all of `/data`, including `.minio.sys` and IAM state. The backup directory is outside the repository:

```bash
umask 077
SILO_MIGRATION_BACKUP="../silo-migration-backup-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir "$SILO_MIGRATION_BACKUP"
cp .env "$SILO_MIGRATION_BACKUP/environment.env"
cp docker-compose.prod.yml "$SILO_MIGRATION_BACKUP/compose-before.yml"
docker inspect quackback-minio --format '{{.Image}}' > "$SILO_MIGRATION_BACKUP/image-id.txt"
docker image inspect "$(cat "$SILO_MIGRATION_BACKUP/image-id.txt")" \
  --format '{{json .RepoDigests}}' > "$SILO_MIGRATION_BACKUP/image-digests.json"
docker image save "$(cat "$SILO_MIGRATION_BACKUP/image-id.txt")" \
  > "$SILO_MIGRATION_BACKUP/server-image.tar"

# Keep PostgreSQL running; stop writers before backing up both datastores
# (stopping an already-stopped service is harmless).
docker compose -f docker-compose.prod.yml stop app minio
docker compose -f docker-compose.prod.yml exec -T postgres \
  sh -c 'exec pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB"' \
  > "$SILO_MIGRATION_BACKUP/database.dump"
docker cp quackback-minio:/data/. - > "$SILO_MIGRATION_BACKUP/data.tar"
tar -tf "$SILO_MIGRATION_BACKUP/data.tar" > /dev/null
```

Keep this backup private: it includes credentials and IAM state. Rehearse restoring the archive into a fresh volume with the recorded old image and saved configuration before proceeding. Preserve file ownership and any external encryption keys. Object-format compatibility does not guarantee that old software understands new IAM or bucket metadata; see [Silo migration and recovery guidance](https://silo.pgsty.com/compatibility/migration/#rollback).

After the backup and restore check, continue with the remaining steps of [Upgrading from 0.13](#upgrading-from-013), or the usual pull/start steps above if you are not coming from 0.13. Confirm the `minio` service is healthy and `minio-init` exits successfully, then download an existing attachment and exercise a new upload through Quackback. The production bucket should still deny anonymous direct downloads. Keep the backup and previous image until these checks pass.

If recovery is needed, stop application writes and restore the pre-upgrade snapshot into a fresh volume using the saved configuration and old image. Account for uploads and credential changes made after the snapshot. Avoid an in-place image downgrade or running old and new servers against the same volume. This sequence restores both the database and storage from the backup above; it deletes the current volumes, so only run it when you mean to roll back:

```bash
docker compose -f docker-compose.prod.yml down
docker volume rm <project>_postgres_data <project>_minio_data
cp "$SILO_MIGRATION_BACKUP/compose-before.yml" docker-compose.prod.yml
cp "$SILO_MIGRATION_BACKUP/environment.env" .env
# Pin the release you are returning to. A restored QUACKBACK_TAG=latest would
# start the newer image you already pulled and migrate the database forward again.
sed -i 's/^QUACKBACK_TAG=.*/QUACKBACK_TAG=0.13.2/' .env
docker image load < "$SILO_MIGRATION_BACKUP/server-image.tar"
docker compose -f docker-compose.prod.yml create
docker compose -f docker-compose.prod.yml up -d --wait postgres
# "already exists" errors for the vector and pg_cron extensions are harmless.
docker compose -f docker-compose.prod.yml exec -T postgres \
  sh -c 'pg_restore --no-owner -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  < "$SILO_MIGRATION_BACKUP/database.dump"
docker cp - quackback-minio:/data < "$SILO_MIGRATION_BACKUP/data.tar"
docker compose -f docker-compose.prod.yml up -d
```

### Docker Run

```bash
# Stop and remove old container
docker stop quackback
docker rm quackback

# Pull new image
docker pull ghcr.io/quackbackio/quackback:latest

# Start new container (same run command as before)
docker run -d --name quackback ...
```

### From Source

```bash
# Pull latest changes
git pull origin main

# Install dependencies
bun install

# Run migrations
bun run db:migrate

# Rebuild
bun run build

# Restart
bun run --filter @quackback/web start
```

### Check older inactivity reminders

Stop the old web and worker processes together and back up the database
before upgrading. Do not mix worker versions. Older workers can leave a
reminder waiting without a count of public replies. On expiry the new
worker holds these timers for review. This also protects an older wait
that lost the count during a repair. A timer with ambiguous trigger
history can appear here even if the workflow now has a different trigger.
It also checks an older worker's saved plan when its timer is retried
after a crash. A step with an unknown external outcome stays stopped.

Check for holds after upgrading and again as older timers fall due. From
the new checkout with dependencies installed and `DATABASE_URL` set for
one workspace, run

```sh
bun --no-env-file apps/web/scripts/review-workflow-reminders.ts list
```

With Docker Compose, build the command in a separate checkout using Bun
and the new dependencies. Copy `review-reminders.mjs` to the directory
with your Compose file and `.env`. The second command uses the internal
database network without starting the app or running migrations.

```sh
bun build apps/web/scripts/review-workflow-reminders.ts --target=bun --outfile review-reminders.mjs

# From the Compose directory
review_workflow_reminders() {
  docker compose -f docker-compose.prod.yml run --rm --no-deps -T \
    --entrypoint bun app --no-env-file run - "$@" < review-reminders.mjs
}
review_workflow_reminders list
```

The read-only report lists IDs, start and hold times, the **current** reply
count and latest public reply time. It omits message content. Resolve
holds promptly. A held customer-facing run can occupy its chat until a
reply interrupts it or you resolve it. A hold never releases automatically.

1. Check the original workflow and transcript. A later public reply ends
   the silence. If the chat changed or the original count is uncertain,
   choose **stop**. To release, use an independent record from the start
   of the wait, such as a contemporaneous transcript or audit snapshot.
   Today's total and timestamps cannot prove silence. A later commit can
   have an earlier timestamp.
2. For `claimed: true`, check the earlier worker's actions and the
   original permission too, before choosing whether to release.
   Release requeues the original job with its saved position and plan.
   If the job is missing or no longer eligible, release fails without
   changing the hold. Stop the run if you cannot recover the job. Review
   promptly because finished jobs normally expire after seven days
   (`JOB_RETENTION_MS`).
3. With writers stopped, run `list` again. For each remaining hold use the
   same command with `stop <hold>` to end the run without sending or closing,
   or `release <hold> <original-count>` **only** after verifying the chat
   has stayed quiet and the follow-up is still wanted. Count the visitor
   and human teammate replies at the original start, including deleted
   message placeholders. Exclude private notes and service messages.
   When `verifyTrigger` is true, you can instead run
   `release-ordinary <hold>` **only** if an independent record proves
   the original timer was unrelated to inactivity. The current workflow
   alone is insufficient. This bypasses the reply count check.
4. Restart and check run history. A parked timer is scheduled on the
   next sweep. A released plan can resume immediately. The worker checks
   for new replies before sending a reminder or closing.

Never run an older worker on a database with held reminders. It cannot
recognise a hold. Rollback requires restoring the backup from before
the upgrade. Restoring also discards decisions made since that backup.
Check the original waits and any intervening activity separately before
allowing timers to run again.

---

## Troubleshooting

### Container Won't Start

Check logs:

```bash
docker logs quackback
```

Common issues:

- Missing required environment variables
- Database connection failed
- Database preflight failed: the log names the unmet requirement (PostgreSQL version, pgvector, `pg_trgm`, or a missing privilege). See [Database Setup](#database-setup)
- More than one email sending provider configured (see [Email Not Sending](#email-not-sending))
- Port 3000 already in use

### Database Connection Failed

Verify connection string:

```bash
# Test connection
psql $DATABASE_URL -c "SELECT 1"
```

For Docker, ensure the database is accessible:

- Use `host.docker.internal` for host machine database on Mac/Windows
- Use container name or network IP for Docker networks

### Migrations Failed

Check database permissions:

```sql
-- User needs CREATE, ALTER, DROP permissions (including TEMPORARY)
GRANT ALL PRIVILEGES ON DATABASE quackback TO your_user;
```

If the user cannot create extensions, have a superuser create `vector` and `pg_trgm` in the database (see [Database Setup](#database-setup)).

### Email Not Sending

Check the startup log. With no provider configured, emails are logged instead of sent. With more than one configured (SMTP, Amazon SES and Resend), the app exits at startup with an error naming the variables in conflict: remove all but one.

For Resend, test the API key directly:

```bash
# Test API key
curl -X POST 'https://api.resend.com/emails' \
  -H 'Authorization: Bearer re_xxxxx' \
  -H 'Content-Type: application/json' \
  -d '{"from":"test@yourdomain.com","to":"you@example.com","subject":"Test","text":"Test"}'
```

### Performance Issues

- Use a session-mode connection pooler if you need one (transaction-mode pooling breaks realtime features)
- Increase container memory limits
- Check for slow database queries

---

## One-Click Deployments

### Railway

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/deploy/quackback)

Deploys Quackback + PostgreSQL (with pgvector) + S3-compatible storage bucket to Railway. After deploying:

1. **Find your OTP code**: If email is not configured, login codes appear in Railway's deployment logs
2. **Configure email** (recommended): Add SMTP, Amazon SES or Resend credentials (one of them) in the service's environment variables
3. **Custom domain**: Add a custom domain in Railway, then update the `BASE_URL` environment variable to match

File uploads (logos, avatars, changelog images) work out of the box via the included Railway storage bucket.

See [Railway pricing](https://railway.com/pricing) for costs.

---

## Support

- **Documentation**: https://feedback.quackback.io/hc
- **GitHub Discussions**: https://github.com/quackbackio/quackback/discussions
- **GitHub Issues**: https://github.com/quackbackio/quackback/issues
