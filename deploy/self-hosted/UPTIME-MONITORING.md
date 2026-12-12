# Uptime monitoring

Status page monitors check your URLs on a schedule (HTTP(S) and Keyword monitors), wait for pings from your jobs (Heartbeat monitors), or take alerts from another monitoring tool (Inbound alert monitors). This guide covers what a self-hosted install needs for them. The roles and lease behaviour are also summarised in [Uptime checks](README.md#uptime-checks).

## Which process checks

Checks run in the **prober**. One process at a time holds the prober's lease in the database; the others wait and take over if it stops.

| Setting                 | Runs the prober                                  |
| ----------------------- | ------------------------------------------------ |
| `QUACKBACK_ROLE=all`    | Yes (the default, single container)              |
| `QUACKBACK_ROLE=prober` | Yes, and nothing else (no job loops or sweepers) |
| `QUACKBACK_ROLE=worker` | Only with `QUACKBACK_PROBER=on`                  |
| `QUACKBACK_ROLE=web`    | Never                                            |

`QUACKBACK_PROBER` is `auto` (the default: follow the role), `on` (also run it on a `worker`) or `off` (never run it in this process, whatever the role).

With web and worker replicas and no `prober`, set `QUACKBACK_PROBER=on` on a worker, or nothing checks your monitors. A worker on `auto` logs a warning about every hour while monitors are checked from this location (`builtin`) and no process holds its lease.

A process starts checking, and a worker starts its background work, on its first request. Give every `worker` and `prober` a health check on `/api/health/ready`, or it never starts. See [Scaling Out](README.md#scaling-out).

A `prober` process sends no alerts itself. Keep a `worker` (or `all`) process running: it delivers alerts, runs the escalation sweep that posts incidents nobody acted on, and checks for missed heartbeats.

## Environment variables

| Variable                                                                           | Default                                            | What it does                                                                                         |
| ---------------------------------------------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `QUACKBACK_PROBER_SOURCE`                                                          | `builtin`                                          | The source (location) this prober checks for. Leave it unset with one prober.                        |
| `QUACKBACK_PROBER_API_URL`                                                         | none                                               | On a prober in another location: the app's URL. See [Adding a location](#adding-a-location).         |
| `QUACKBACK_PROBER_KEY`                                                             | none                                               | That prober's key.                                                                                   |
| `QUACKBACK_PROBER_TLS_CERT`, `QUACKBACK_PROBER_TLS_KEY`, `QUACKBACK_PROBER_TLS_CA` | none                                               | A client certificate (file paths), for an app endpoint behind mutual TLS.                            |
| `QUACKBACK_MONITOR_EGRESS_IPS`                                                     | none                                               | Comma-separated addresses or CIDRs checks leave from, published at `GET /api/v1/status/monitor-ips`. |
| `QUACKBACK_MONITOR_PRIVATE_CIDRS`                                                  | `10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7` | Private ranges checks may reach. Set it empty (or `none`) to allow none.                             |
| `QUACKBACK_MONITOR_CANARY_URLS`                                                    | none (off)                                         | Three or more URLs for the circuit breaker's canaries, separated by commas or spaces.                |
| `QUACKBACK_MONITOR_CANARY_INTERVAL`                                                | `30`                                               | Seconds between canary rounds, at least 10.                                                          |
| `QUACKBACK_MONITOR_ABUSE_CONTACT`                                                  | `BASE_URL`                                         | The contact named in the checks' User-Agent.                                                         |
| `QUACKBACK_MONITOR_MAX_IN_FLIGHT`                                                  | `100`                                              | Checks running at once in one process.                                                               |
| `QUACKBACK_MONITOR_MAX_PER_TARGET`                                                 | `2`                                                | Checks running at once against one host or address.                                                  |
| `QUACKBACK_MONITOR_MAX_LOOKUPS`                                                    | `2`                                                | Host name lookups running at once in one process. A check that waits past its deadline is not Down.  |
| `QUACKBACK_MONITOR_FLUSH_MINUTES`                                                  | `15`                                               | How often check counts are saved (10 to 60). State changes are saved at once.                        |

### Private targets

Whatever `QUACKBACK_MONITOR_PRIVATE_CIDRS` says, checks never reach loopback, unspecified, link-local (which holds the instance metadata address `169.254.169.254`) or other instance metadata addresses, multicast and reserved space, IPv6 forms that tunnel an IPv4 address, or the addresses of the server's own network interfaces. Every resolved address and every redirect hop is checked. In pooled mode the default list is empty.

By default a self-hosted install lets checks reach the RFC 1918 ranges and `fc00::/7`, so you can monitor internal services. That also means anyone who holds `status_page.manage` can point a check (and Test now) at any host on those networks and read its status code, timing and a short excerpt of its answer. If the people who manage your status page should not reach your internal network, set `QUACKBACK_MONITOR_PRIVATE_CIDRS=none`, or list only the ranges they may check, such as `10.20.0.0/16`.

## Egress addresses

Checks leave from the prober process, so a target sees the prober's outbound address. Give the prober a stable outbound address, list it in `QUACKBACK_MONITOR_EGRESS_IPS`, and allow it through the firewalls of the sites you monitor. A firewall that blocks the prober is the most common false Down.

The fresh check that guards an unattended post (below) also runs on the prober, from the same address, never from the web or worker process.

## Posting without a person

A monitor on Confirm first posts its incident at its posting time if nobody acted; one on Post automatically posts as soon as Down is confirmed. Before either, the escalation sweep (on a `worker` or `all` process) runs the unattended post guard, which includes one fresh check of the target:

- When the sweep runs in the process that holds the prober's lease, it checks at once.
- Otherwise it writes a request on the monitor's source row in the database. The prober reads open requests every 3 seconds, runs the check and writes the answer.
- With no answer in time (the check, its retries at the monitor's timeout and a little slack: about 45 seconds at the default 10 second timeout), nothing is posted, the team gets "Could not verify, not posted", and the sweep tries again the next minute. This also happens when the prober is stopped or cannot reach the database.

If the fresh check passes, nothing is posted. Maintenance running on the monitor also holds the post until it ends.

Post and Post as past incident from the REST API (an API key) or an AI assistant (MCP) are unattended posts too: they go through the same guard, and a post it holds back is refused with code `BLOCKED` and the reason (such as `never_up` or `check_passed`). The request still stands: unless the reason holds until a person acts, the sweep tries it again each minute and it posts by itself once the guard passes. Only a person posting from the admin skips the guard. Post as past incident with no person takes only a measured recovery: a downtime that ended because the monitor came back Up, on the check it still has, of a monitor that had been Up before it went down.

## The circuit breaker and canaries

When many sites fail at once, the likelier cause is the prober's own network. The breaker then stops marking monitors Down (recoveries are still recorded) and checks each held monitor again once it closes. It opens when:

- more than 30% of the distinct hosts checked in the last minute newly failed, with at least 20 hosts checked; or
- a majority of the canaries failed their latest check.

A small install never reaches 20 hosts, so set `QUACKBACK_MONITOR_CANARY_URLS` to at least three URLs on unrelated providers that should always be up. With fewer than three usable URLs, canaries stay off and the process logs an error. Leave it unset if the server has no outbound internet access. The breaker's state is stored on the source row, so every prober process sees it.

## Adding a location

Checks run from one location by default (the `builtin` source). To check from more places, run a prober in each one. It reaches the app over HTTPS and needs no access to the database and none of the app's secrets.

1. Choose an id for the location (lowercase letters, digits, `-` and `_`, such as `us-east`) and make a key:

   ```sh
   KEY=$(openssl rand -hex 32)
   printf %s "$KEY" | sha256sum | cut -d' ' -f1   # the key's SHA-256, for the next step
   ```

2. Add the location to the database, with the key's SHA-256 (never the key) and the name the team sees:

   ```sql
   INSERT INTO status_monitor_sources (id, kind, label, key_hash)
   VALUES ('us-east', 'probe', 'US East', '<sha-256 from step 1>');
   ```

3. Run the same image there as a prober:

   | Variable                   | Value                                                                         |
   | -------------------------- | ----------------------------------------------------------------------------- |
   | `QUACKBACK_ROLE`           | `prober`                                                                      |
   | `QUACKBACK_PROBER_SOURCE`  | the id from step 1                                                            |
   | `QUACKBACK_PROBER_API_URL` | the app's URL, such as `https://feedback.example.com`                         |
   | `QUACKBACK_PROBER_KEY`     | the key from step 1                                                           |
   | `BASE_URL`                 | the same URL                                                                  |
   | `SECRET_KEY`               | any 32 or more random characters; never the app's own, which it does not need |

   Leave `DATABASE_URL` unset: with `QUACKBACK_PROBER_API_URL` set, the image skips its startup migration, so `SKIP_MIGRATIONS` is not needed. Give it a health check on `/api/health/live` or `/api/health/ready` (which needs no database there): the process starts checking on its first request. The prober logs `prober started against the app over HTTP` once the app accepts its key, and an error every minute while it does not.

4. Add the new location's outbound address to `QUACKBACK_MONITOR_EGRESS_IPS` and to the firewalls of the sites you monitor.

With more than one location, New monitor and Edit show **Checked from** (every location by default) and **Down when X of Y locations fail** (a majority by default: 2 of 2, 2 of 3, 3 of 4), and the monitor page shows a row per location and a location filter on the response time chart. Each location needs its own failed checks in a row before it says Down. A location that is not available (its prober stopped, or its circuit breaker is open) does not count towards X, and a location dropping out during an outage never marks the monitor Up: it recovers only when even the missing locations could not keep it Down.

To retire a location, set `enabled = false` on its row. To change its key, write the new SHA-256 to `key_hash` and restart its prober with the new key; the old key stops working within 30 seconds.

### What a location's key can do

The prober calls `POST /api/internal/prober/<method>` with its id in `X-Quackback-Prober-Source` and its key as a Bearer token. The key acts for its own location only:

- It receives only the monitors checked from that location, with their check settings, including secret headers. Treat the key like those secrets.
- It receives them only while it holds that location's lease, and every write is checked against the lease the app stored, so it cannot write for another location or fence one out.
- A source without `key_hash`, a disabled source and a heartbeat or inbound source are refused.

The app reads the locations' key hashes together and keeps them for 30 seconds, and reads them again at most every 5 seconds when a key does not match: a new or changed key works within seconds, a disabled location is refused within 30 seconds, and wrong keys cost no database reads beyond that. Requests with the right key are never refused because of anyone else's. Each location may make 1,000 calls at once, then 100 a second. Refusals, claims, releases and breaker openings are logged with the location and address (`component: prober-api`); keys and check settings never are.

For mutual TLS, put `/api/internal/prober/` behind a proxy that requires a client certificate and set `QUACKBACK_PROBER_TLS_CERT` and `QUACKBACK_PROBER_TLS_KEY` (and `QUACKBACK_PROBER_TLS_CA` for a private CA) on the prober. The key is still required. `QUACKBACK_PROBER_API_URL` must be `https`, except on a loopback host.

## Heartbeat monitors

Your job calls the monitor's ping URL (`BASE_URL/api/v1/status/heartbeat/<token>`), so the `web` (or `all`) service must be reachable from the job at the address in `BASE_URL`. While no `web` or `all` process is accepting pings, a missed heartbeat is not marked Down.

The URL takes `POST`, `HEAD` or `GET`. Prefer `POST` or `HEAD`: a chat app or email client that previews a pasted link fetches it with `GET`, and that fetch records a ping. A sender that guesses tokens is refused with `429` after a few unknown ones; a job pinging its own URL is never held back by that. A URL issued moments ago can also answer `429` for a few seconds, until every `web` process has read it; send the ping again after `Retry-After` seconds.

## Inbound alert monitors

An Inbound alert monitor takes its Up and Down from another monitoring tool. The tool sends a `POST` with a JSON body to the monitor's webhook URL (`BASE_URL/api/v1/status/inbound/<token>`), so, as for heartbeats, the `web` (or `all`) service must be reachable from it at the address in `BASE_URL`. The URL is shown once, when the monitor is created; New webhook URL on the monitor page issues another and retires the old one at once.

The monitor's field mapping says how to read an alert:

- **State field**: where the state is, as a dotted path (`status`, `data.state`, `checks.0.state`) or a JSON Pointer (`/data/state`).
- **Down when it is** and **Up when it is**: the values meaning Down and Up, compared without regard to case. JSON `true`, `false` and numbers match their text, so a boolean field maps with `false` and `true`. An alert whose state is in neither list is answered `202` and ignored.
- **Message field** (optional): its text becomes the incident's root cause, capped at 300 characters.
- **Alert id field** (optional): a delivery with the same alert id and state as the last one is a repeat. It refreshes when the alert was last seen and changes nothing else.

Three payload shapes are built in (`{"status": "down" | "up"}`, `{"state": "alerting" | "ok"}` and `{"is_up": false | true}`); pick one and edit the fields if your tool's payload differs.

**Signing** is optional, but without it anyone who has the webhook URL can send alerts, and the form says so. With **Require a signature** on, every alert must carry an HMAC-SHA256 of the raw request body under the shared secret, as hex (optionally prefixed `sha256=`), in the header you name; anything else is answered `401`. A signature shows who wrote an alert, not when. Without a timestamp, anyone who captured a signed alert can send it again at any time, and it is accepted as a new one. An old Down can open a new incident or bring back one that recovered or resolved minutes ago, and sent again and again it keeps an incident fresh enough to post by itself (below). An old Up can close a real outage. A sender's own late retry does the same. With **Require a signed timestamp** on as well, every alert also carries its send time in Unix seconds in the timestamp header you name, and the signature covers `<timestamp>.<body>`; an alert whose time is more than 5 minutes from now is answered `401`. This limits a replay to about 5 minutes after the alert was sent, but does not stop one within those 5 minutes. Turn it on whenever your tool can send a timestamp.

What the endpoint answers: `200` recorded (with `state` and `duplicate`), `202` ignored, `400` not JSON, `401` signature missing or wrong, `404` no monitor has this token, `413` body over 64 KiB, `429` too many alerts for this token, too many guessed tokens from this sender, or a URL issued moments ago that this `web` process has not read yet (send it again after `Retry-After` seconds), `503` could not be stored (send it again). Each token may send a burst of 10 alerts, then one every 3 seconds, counted in each `web` process. Only the mapped message and a redacted excerpt of the body (at most 1 KiB, values under keys such as `token`, `secret` or `password` removed) are stored with a Down; the token never appears in logs.

A Down opens a Not posted incident like any other monitor. Since there is nothing to check again, the unattended post guard (above) posts it only while the tool is still alerting: no Up has arrived since the Down, and the last Down alert is no older than the monitor's **Post only within** window (30 minutes by default, 5 minutes to a day). Tools that repeat an alert while it is open keep it fresh, and so does an old Down alert sent again (see Signing); past the window, nothing posts by itself, the team is told, and the sweep tries again each minute, so the next Down alert lets it post. Keep the monitor's escalation window shorter than that window: a tool that alerts only once would otherwise never post by itself under Confirm first. As for heartbeats, nothing posts while no `web` process is accepting alerts, and a monitor that has never been Up since it was set up waits for a person.

## Importing monitors

**Import** on the Monitors page (or `POST /api/v1/status/monitors/import`) takes a CSV or JSON file with these columns: `name` (required), `type` (`manual`, `http`, `keyword`, `port` or `dns`; empty is `http` with a URL and `manual` without), `url` (the URL, `host:port` for a port check, or the name for DNS), `interval` (seconds), `keyword`, `group` (created when missing), `public_name` and `visibility` (`everyone` or `hidden`). JSON is a list of objects, or `{"monitors": [...]}`. Download template gives a CSV with one row of each type.

Choosing a file checks every row as New monitor would and shows what is wrong by row, along with the plan's limits for the whole file. Nothing is created until every row is right. A name already in use is refused, so importing the same file twice creates nothing the second time. Heartbeat and Inbound alert monitors are made from New monitor, which shows their URL. At most 200 monitors go in one file.

## Pooled deployments

A pooled (multi-workspace) deployment keeps the prober's state in the registry database (`QUACKBACK_CONTROL_DATABASE_URL`) instead of each workspace's database:

- `cp_monitor_sources`: one row per source, with its shard count and the stored circuit breaker.
- `cp_monitor_prober_shards`: one lease per source and shard.
- `cp_monitor_fleet_prober_shards`: one lease per source, fleet and shard, used instead of the table above by a prober with `QUACKBACK_FLEET_ID` set. Such a prober does not start without it.
- `cp_monitor_fleet_breakers`: the circuit breaker per source and fleet, used instead of the stored breaker above by every process with `QUACKBACK_FLEET_ID` set, so one fleet's open breaker holds only its own Downs. Such a prober does not start without it.
- `cp_status_ingest_liveness`: when each process role taking heartbeat pings last stamped itself. With `QUACKBACK_FLEET_ID` set, `cp_status_fleet_ingest_liveness` is used instead, one row per fleet and role, so one fleet's web tier never vouches for another's.
- `cp_monitor_epochs`: one counter per source, so a new owner of a shard always has a higher epoch. Never reset it.
- `cp_workspace_monitoring`: one row per workspace that has monitors, which probers read every 15 seconds to find their workspaces and notice edits.

These tables are created by the registry database's own migrations, not by this app's. A location in another place is a row in `cp_monitor_sources` with its `key_hash`, as in [Adding a location](#adding-a-location); its prober points `QUACKBACK_PROBER_API_URL` at any web address of the fleet, and each request opens only the workspace it names. The plan's locations per monitor (`maxStatusMonitorLocations`) caps how many locations check each monitor. A pooled prober checks for them at start; while any is missing it checks nothing, logs an error every minute and starts once the migration has run. The readiness body shows `"prober": "refused"` meanwhile, without failing readiness. A process with `QUACKBACK_FLEET_ID` never falls back to the shared ingest liveness or breaker: while `cp_status_fleet_ingest_liveness` is missing, heartbeat misses are held, and while `cp_monitor_fleet_breakers` is missing, breakers read as open, so Downs from checks are held. Either way it logs an error every minute and the readiness body shows `"ingestLiveness": "refused"` or `"breakers": "refused"`, without failing readiness.

Fresh check requests and answers live on each workspace's own `status_monitor_source_state` rows, so they need nothing in the registry database.
