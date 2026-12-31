# Quackback Helm Chart

Deploy Quackback on Kubernetes with a single, self-contained chart: the app plus
bundled PostgreSQL and Silo (S3-compatible object storage, the maintained MinIO
fork) — the same stack `docker-compose.prod.yml`
bundles for single-host self-hosting, adapted for a cluster.

## Table of Contents

- [Quick Start](#quick-start)
- [Migrations](#migrations)
- [Configuration](#configuration)
- [Bundled vs. External Datastores](#bundled-vs-external-datastores)
- [Ingress](#ingress)
- [Background Jobs](#background-jobs)
- [Upgrading](#upgrading)
- [Uninstalling](#uninstalling)

## Quick Start

```bash
helm install quackback ./deploy/kubernetes/quackback \
  --namespace quackback --create-namespace \
  --set secretKey="$(openssl rand -base64 32)" \
  --set baseUrl=https://feedback.example.com \
  --set ingress.host=feedback.example.com \
  --set ingress.tls.secretName=feedback-tls
```

This brings up the app plus in-cluster Postgres and Silo —
enough to try Quackback end to end. `ingress.tls.secretName` must name a
TLS secret that already exists in the namespace (e.g. one managed by
cert-manager); the chart doesn't create certificates itself.

Prefer a values file for anything beyond a quick trial — see
[`values.yaml`](values.yaml) for every field, each documented inline.

```bash
helm install quackback ./deploy/kubernetes/quackback \
  --namespace quackback --create-namespace \
  -f my-values.yaml
```

## Migrations

- **First install:** the app runs migrations when it starts, before it serves
  traffic. Helm runs install hooks before it creates the chart's Secret and
  PostgreSQL, so a hook Job could not reach the database yet. With several
  replicas a database lock lets one migrate while the others wait.
- **Upgrades:** `templates/migration-job.yaml` runs `bun /app/migrate.mjs` as a
  `pre-upgrade` hook, the pattern `apps/web/Dockerfile` documents. It must
  succeed before the new version is rolled out, and the app gets
  `SKIP_MIGRATIONS=true`.

Set `migrations.enabled: false` to have the app always migrate at startup. Do
that for an upgrade that also moves to a different database: the hook runs
before the new connection settings are applied, so it would use the old ones.

Tools that render the chart with `helm template` (Argo CD, for example) always
get the first-install behavior.

## Configuration

Every environment variable the app reads is listed in the
[configuration reference](../../../docs/configuration.md). Commonly-set fields:

| Value                                                                         | Purpose                                                                                                                                    |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `secretKey`                                                                   | Required. Session signing/encryption key, 32+ chars. Permanent: never change it, and back it up with the database.                         |
| `baseUrl`                                                                     | Required. Public URL — drives auth, emails, OAuth callbacks.                                                                               |
| `trustedProxyHops`                                                            | Reverse proxies in front of the app. Defaults to 1 with the Ingress enabled and 0 without; set 2 behind a CDN plus the ingress controller. |
| `email.smtp.*` / `email.resendApiKey`                                         | Outbound email. Configure exactly one provider. Leave unset to log emails to the pod's console.                                            |
| `ai.openaiApiKey` / `ai.openaiBaseUrl` / `ai.chatModel` / `ai.embeddingModel` | AI features (summaries, duplicate detection, extraction). Needs the key, the base URL and at least one model.                              |
| `app.extraEnv` / `app.extraEnvFrom`                                           | Escape hatch for any other variable (Amazon SES, `EMAIL_INBOUND_*`, per-feature `AI_*_MODEL` overrides).                                   |

Sign-in providers (GitHub, Google, Microsoft, OIDC) and integrations (Slack,
Linear, Jira, ...) are set up in the admin UI under Settings, not through
environment variables.

Values not set fall back to the same defaults the app itself uses (see
`docker-entrypoint.sh` and the app's env validation) — nothing in this chart
invents new defaults beyond what self-hosting already documents.

## Bundled vs. External Datastores

Each datastore defaults to **enabled** (bundled, in-cluster) so the chart is
usable standalone. For production, point at managed services instead:

| Datastore  | Disable with             | Then set                                |
| ---------- | ------------------------ | --------------------------------------- |
| PostgreSQL | `postgres.enabled=false` | `externalDatabaseUrl`                   |
| Silo       | `minio.enabled=false`    | your own `S3_*` vars via `app.extraEnv` |

An external database needs PostgreSQL 14+ with `pgvector` 0.5+ and `pg_trgm`,
reached over a direct or session-mode connection (not a transaction-mode
pooler). See [Database Setup](../../self-hosted/README.md#database-setup).

Generated passwords (bundled Postgres/Silo, when left blank) are stable
across `helm upgrade` — the chart reads back the existing Secret instead of
re-rolling a new one, so upgrades never desync from data already written to
the PVC.

## Ingress

`ingress.className: nginx` (the default) also adds a few
`nginx.ingress.kubernetes.io/*` annotations (body size, redirect, timeouts)
tuned for Quackback's upload endpoints. Any other `ingress.className`
(`traefik`, `caddy`, ...) — both mentioned as supported reverse proxies in
the [self-hosting guide](../../self-hosted/README.md#reverse-proxy) — skips
those and applies only `ingress.annotations` verbatim, so you can add
controller-specific annotations (e.g. `cert-manager.io/cluster-issuer`)
without fighting nginx-specific ones.

Set `ingress.enabled: false` to skip the Ingress entirely and expose the
`ClusterIP` Service through your own means (a Gateway API `HTTPRoute`, a
different ingress mechanism, `kubectl port-forward`, ...).

## Background Jobs

Background work (email, workflow timers, SLA reminders, analytics, uptime
checks) runs inside the app pods on a PostgreSQL-backed queue. There is nothing
to schedule: no Redis, `pg_cron` or CronJob. With more than one replica the pods
share the queue.

## Upgrading

Back up the database and `secretKey` first. Migrations are not reversible, so a
rollback means restoring that backup. This chart doesn't automate backups: see
[Database Backups](../../self-hosted/README.md#database-backups) for the
`pg_dump`/`pg_restore` commands, and run them via `kubectl exec` into the
`*-postgres-0` pod if you use the bundled PostgreSQL.

Old and new versions must not run at the same time (see
[Update order](../../self-hosted/README.md#update-order)), and the migration
hook runs while the old pods are still up. Stop them first:

```bash
kubectl -n quackback scale deployment/quackback --replicas=0
helm upgrade quackback ./deploy/kubernetes/quackback \
  --namespace quackback -f my-values.yaml --timeout 30m
```

The `pre-upgrade` migration hook must succeed before the Deployment is touched.
The upgrade then restores `app.replicaCount`. With `app.autoscaling.enabled` the
chart doesn't set a replica count, so scale the Deployment back up yourself
afterwards. The long `--timeout` leaves room for upgrades with many migrations.

## Uninstalling

```bash
helm uninstall quackback -n quackback
```

PersistentVolumeClaims (Postgres data, object storage data) are not
deleted automatically — remove them explicitly if you want a clean slate:

```bash
kubectl -n quackback delete pvc -l app.kubernetes.io/instance=quackback
```
